"""Archive and reconstruct numerical model experiments and explicit metric plans.

Reported execution is caller evidence, not authenticated solver execution.
All metric results remain numerical observations, never device qualification.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
from pathlib import Path
import tempfile

from jsonschema import Draft202012Validator, ValidationError

import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes
from module_evidence import COMPOSITE_LICENSE, policy
import spice_model_compile as compiler
import spice_model_evidence as me
import spice_model_inventory as mi
import spice_model_runner as mr
import spice_runner as sr
from verify_jlceda_probe import require, same_json, strict_loads

ROOT = Path(__file__).resolve().parents[1]
FILES = ('request.json', 'circuit.cir', 'waveform.raw', 'solver.log',
         'stdout.bin', 'stderr.bin', 'empty-scripts/spinit')
REQUIRED_FILES = set(FILES) - {'waveform.raw', 'solver.log'}
BUNDLE_ROLE = 'spice-model-run-bundle-v1'
ARTIFACT_ROLE = 'spice-model-run-artifact-v1'
PLAN_ROLE = 'spice-numerical-evaluation-plan-v1'
RESULT_ROLE = 'spice-numerical-evaluation-v1'
BUNDLE_SCHEMA = ROOT/'knowledge/schemas/spice-model-run-bundle-v1.schema.json'


def validate_bundle(value):
    schema = sr.strict_json(BUNDLE_SCHEMA.read_bytes())
    Draft202012Validator.check_schema(schema)
    Draft202012Validator(schema).validate(value)
    require(type(value['schema_version']) is int and all(type(e['bytes']) is int for e in value['files']),
            'Bundle version and lengths require integers')


def evaluation_active_ids(records):
    """Revision visibility for excluded reports, without making them searchable.

    The source API deliberately excludes every evaluation record. Extend its
    visibility only locally, following evaluation revisions and their parents.
    Evaluation records cannot change the active status of source evidence.
    """
    active = {r['record_id'] for r in eb.active_records(records)}
    excluded = kb.evaluation_record_ids(records)
    by_id = {r['record_id']: r for r in records if r['record_id'] in excluded}
    hidden = {old for r in by_id.values() for old in r.get('supersedes', []) if old in by_id}
    latest = {}
    for record in by_id.values():
        key = (record['source_uri'], record['kind'])
        prior = latest.get(key)
        if prior is None or (record['ingested_at'], record['record_id']) > (prior['ingested_at'], prior['record_id']):
            latest[key] = record
    hidden.update(rid for rid, record in by_id.items()
                  if latest[(record['source_uri'], record['kind'])]['record_id'] != rid)
    memo = {}
    def visible(rid, trail):
        if rid not in by_id:
            return rid in active
        require(rid not in trail, 'Evaluation derivation cycle')
        if rid not in memo:
            parent = by_id[rid].get('derived_from')
            memo[rid] = rid not in hidden and (parent is None or visible(parent, trail | {rid}))
        return memo[rid]
    return active | {rid for rid in by_id if visible(rid, set())}


def load_json(data, maximum=sr.MAX_FILE):
    require(type(data) is bytes and len(data) <= maximum, 'JSON byte budget exceeded')
    return strict_loads(data.decode('utf-8'))


def sha(data):
    return sr.digest(data)


def expected_implementation(bound, raw_model):
    # The original run observed active dependencies. Historical access preserves
    # that claimed observation while separately exposing current active status.
    original = deepcopy(bound)
    original['provenance'].update(active=True, dependencies_active=True, historical_access=False)
    base = sr.implementation_identity()
    base['ideal_schema'] = base.pop('schema')
    base.update(schema=sr.identity(mr.SCHEMA), model_runner=sr.identity(Path(mr.__file__).resolve()),
                model_compiler=sr.identity(Path(compiler.__file__).resolve()),
                model_evidence=sr.identity(Path(me.__file__).resolve()),
                model_inventory=sr.identity(Path(mi.__file__).resolve()),
                model_inventory_schema=sr.identity(mi.SCHEMA),
                model_plan_schema=sr.identity(ROOT/'knowledge/schemas/spice-model-evidence-plan-v1.schema.json'),
                binding=dict(packet_record_id=bound['provenance']['packet_record_id'],
                             reconstructed_sha256=sha(eb.encode(original)), source_sha256=sha(raw_model),
                             active=True, summary=bound['packet']['summary']))
    return base


def verify_run(root, files, *, require_active=True):
    """Recompile and reparse archived bytes; no solver process is started."""
    require(type(files) is dict and REQUIRED_FILES | {'report.json'} <= set(files) <= set(FILES) | {'report.json'},
            'Unexpected or missing run artifacts')
    require(all(type(v) is bytes and len(v) <= sr.MAX_FILE for v in files.values()), 'Artifact byte budget exceeded')
    require(sum(map(len, files.values())) <= sr.MAX_RUN_BYTES, 'Run byte budget exceeded')
    report = load_json(files['report.json'])
    require(report.get('kind') == 'spice-model-simulation-report' and type(report.get('schema_version')) is int
            and report['schema_version'] == 1, 'Model simulation report v1 required')
    request = sr.strict_json(files['request.json'])
    require(same_json(report['request'], request), 'Report/request mismatch')
    bound = me.resolve_packet(root, request['model']['packet_record_id'], require_active=require_active)
    _, model_path = eb.load_record(root, bound['packet']['model_record_id'])
    model = limited_bytes(model_path, me.MAX_MODEL)
    netlist, mapping, schema_sha = compiler.compile_circuit(request, bound['packet'], model)
    require(files['circuit.cir'] == netlist and report['generated_netlist'].encode('ascii') == netlist
            and report['generated_netlist_sha256'] == sha(netlist), 'Generated netlist differs from reconstruction')
    require(same_json(report['mapping'], mapping) and report['request_schema_sha256'] == schema_sha,
            'Report mapping/schema differs from reconstruction')
    require(set(report['files']) == set(FILES), 'Report artifact coverage differs')
    for name in FILES:
        item = report['files'][name]
        if name in files:
            require(item.get('sha256') == sha(files[name]) and type(item.get('bytes')) is int
                    and item['bytes'] == len(files[name]), 'Artifact hash/length mismatch: '+name)
        else:
            require(item.get('state') == 'unavailable' and type(item.get('reason')) is str and bool(item['reason']),
                    'Missing artifact must be explicitly unavailable: '+name)
    startup = b'* Explicit model experiment startup\n'
    if request['model']['compatibility'] == 'psa':
        startup += b'set ngbehavior=psa\n'
    require(files['empty-scripts/spinit'] == startup, 'Startup differs from explicit mode')
    before, after = report['before'], report['after']
    require(before['input']['sha256'] == sha(files['request.json']) and before['input']['bytes'] == len(files['request.json']),
            'Reported input identity mismatch')
    require(same_json(before['implementation'], expected_implementation(bound, model)),
            'Reported implementation/binding differs; original tool version required')
    summary = report['summary']
    require(summary['state'] in ('completed', 'incomplete') and summary['electrical_acceptance'] == 'not-run'
            and summary['host_verification'] == 'not-run' and summary['record'] == 'unverified',
            'Unsupported or promoted report state')
    require(type(report['diagnostics']) is list and all(type(x) is str for x in report['diagnostics']),
            'Explicit report diagnostics required')
    numerical = None
    if summary['state'] == 'completed':
        require(same_json(before, after) and not report['diagnostics'] and summary['numerical_solution'] == 'observed',
                'Completed report has changed identity or diagnostics')
        require(report['process']['transport'] == 'completed' and type(report['process']['exit_code']) is int
                and report['process']['exit_code'] == 0 and not files['stderr.bin'], 'Reported solver did not complete')
        require('waveform.raw' in files and 'solver.log' in files, 'Completed report lacks raw/log')
        import re
        require(not re.search(r'(?im)\b(?:warning|error|fatal|singular matrix|timestep too small|no convergence|analysis interrupted)\b',
                              files['solver.log'].decode('utf-8', 'replace')), 'Solver log diagnostic')
        numerical = sr.parse_raw(files['waveform.raw'], request, mapping)
        require(same_json(numerical, report['numerical_result']), 'Reported numerical values differ from raw reconstruction')
    else:
        require(summary['numerical_solution'] == 'unknown' and bool(report['diagnostics']),
                'Incomplete report must preserve unknown/diagnostic')
    for stream in ('stdout', 'stderr'):
        raw = files[stream+'.bin']
        require(report['process'][stream+'_sha256'] == sha(raw) and
                report['process'][stream] == raw.decode('utf-8', 'replace'), 'Reported stream mismatch')
    return dict(report=report, numerical=numerical, binding=bound,
                report_sha256=sha(files['report.json']),
                provenance=dict(execution_authentication='caller-supplied-unverified',
                                numerical_reconstruction='raw-reparsed' if numerical is not None else 'not-available',
                                engineering='unverified', historical_access=not require_active,
                                dependencies_active=bound['provenance']['active']))


def read_run(directory):
    folder = d_path(directory)
    require(folder.is_dir() and not folder.is_symlink(), 'Regular run directory required')
    actual = {p.relative_to(folder).as_posix() for p in folder.rglob('*') if p.is_file()}
    require(REQUIRED_FILES | {'report.json'} <= actual <= set(FILES) | {'report.json'}, 'Unexpected run files')
    require(all(not p.is_symlink() for p in folder.rglob('*')), 'Run symlink forbidden')
    result, total = {}, 0
    for name in sorted(actual):
        data = limited_bytes(folder/name, sr.MAX_FILE)
        total += len(data)
        require(total <= sr.MAX_RUN_BYTES, 'Cumulative run byte budget exceeded')
        result[name] = data
    return result


def result_payload(plan_bytes, verified, bundle_id):
    import spice_evaluation as evaluator
    plan = sr.strict_json(plan_bytes)
    require(plan['report_sha256'] == verified['report_sha256'], 'Plan must bind exact report bytes')
    result = evaluator.evaluate(plan, verified['report'], verified['numerical'])
    return dict(schema_version=1, kind=RESULT_ROLE, bundle_record_id=bundle_id,
                plan_sha256=sha(plan_bytes), report_sha256=verified['report_sha256'],
                evaluation=result, provenance=verified['provenance'],
                implementation={name: sha(path.read_bytes()) for name, path in
                                [('store', Path(__file__)), ('evaluator', Path(evaluator.__file__)),
                                 ('evaluation_schema', evaluator.SCHEMA), ('bundle_schema', BUNDLE_SCHEMA)]})


def import_evaluation(root, run_directory, plan_path):
    root, plan_path = d_path(root), d_path(plan_path)
    eb.require_write_scope(root)
    files = read_run(run_directory)
    plan_bytes = limited_bytes(plan_path, sr.MAX_INPUT)
    # All semantic validation precedes authority writes. I/O failure can leave
    # valid parents; only the final record establishes a complete evaluation.
    with tempfile.TemporaryDirectory() as temporary:
        folder = d_path(temporary)
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                verified = verify_run(root, files)
                result_payload(plan_bytes, verified, '0'*64)
            packet_id = verified['binding']['provenance']['packet_record_id']
            report_hash = verified['report_sha256']
            entries = []
            for index, (name, data) in enumerate(sorted(files.items())):
                file = folder/str(index)
                file.write_bytes(data)
                record_id = kb._add(root, file, 'spice-model-run-artifact://'+report_hash+'/'+name,
                                    kind='pipeline-run', derived_from=packet_id, license=COMPOSITE_LICENSE,
                                    metadata={'role': ARTIFACT_ROLE, 'name': name})
                entries.append(dict(name=name, record_id=record_id, sha256=sha(data), bytes=len(data)))
            manifest = dict(schema_version=1, kind=BUNDLE_ROLE, packet_record_id=packet_id,
                            report_sha256=report_hash, files=entries)
            validate_bundle(manifest)
            path = folder/'bundle.json'
            path.write_bytes(eb.encode(manifest))
            bundle_id = kb._add(root, path, 'spice-model-run-bundle://'+report_hash, kind='pipeline-run',
                                derived_from=packet_id, license=COMPOSITE_LICENSE, metadata={'role': BUNDLE_ROLE})
            plan = sr.strict_json(plan_bytes)
            path = folder/'plan.json'
            path.write_bytes(plan_bytes)
            plan_id = kb._add(root, path, 'spice-numerical-plan://'+report_hash+'/'+plan['evaluation_id'],
                              kind='evaluation-report', derived_from=bundle_id, license=COMPOSITE_LICENSE,
                              metadata={'role': PLAN_ROLE})
            payload = result_payload(plan_bytes, verified, bundle_id)
            path = folder/'evaluation.json'
            path.write_bytes(eb.encode(payload))
            result_id = kb._add(root, path, 'spice-numerical-result://'+plan_id, kind='evaluation-report',
                                derived_from=plan_id, license=COMPOSITE_LICENSE, metadata={'role': RESULT_ROLE})
    return dict(bundle_record_id=bundle_id, plan_record_id=plan_id, evaluation_record_id=result_id,
                evaluation=payload['evaluation'], indexes='rebuild-required')


def resolve_evaluation(root, record_id, *, require_active=True):
    root = policy(root, require_active)
    with eb.verification_scope(root):
        records = eb.verified_records(root)
        active = evaluation_active_ids(records)
        dependencies = set()
        def load(rid, kind, role, name=None):
            record, path = eb.load_record(root, rid)
            metadata = {'role': role} if name is None else {'role': role, 'name': name}
            require(record['kind'] == kind and record.get('metadata') == metadata and record['license'] == COMPOSITE_LICENSE,
                    'Wrong evaluation record role/license')
            require(not require_active or rid in active, 'Evaluation dependency superseded; explicit history required')
            dependencies.add(rid)
            return record, limited_bytes(path, sr.MAX_FILE)
        record, result_bytes = load(record_id, 'evaluation-report', RESULT_ROLE)
        plan_id = record.get('derived_from')
        plan_record, plan_bytes = load(plan_id, 'evaluation-report', PLAN_ROLE)
        bundle_id = plan_record.get('derived_from')
        bundle_record, bundle_bytes = load(bundle_id, 'pipeline-run', BUNDLE_ROLE)
        manifest = load_json(bundle_bytes, sr.MAX_INPUT)
        validate_bundle(manifest)
        require(set(manifest) == {'schema_version', 'kind', 'packet_record_id', 'report_sha256', 'files'} and
                type(manifest['schema_version']) is int and manifest['schema_version'] == 1 and manifest['kind'] == BUNDLE_ROLE,
                'Invalid bundle manifest')
        require(bundle_record.get('derived_from') == manifest['packet_record_id'], 'Bundle parent mismatch')
        require(type(manifest['files']) is list and len(manifest['files']) <= 8, 'Bundle file count budget')
        files, total = {}, 0
        for entry in manifest['files']:
            require(set(entry) == {'name', 'record_id', 'sha256', 'bytes'} and entry['name'] in set(FILES) | {'report.json'}
                    and entry['name'] not in files, 'Invalid or duplicate bundle file')
            artifact, data = load(entry['record_id'], 'pipeline-run', ARTIFACT_ROLE, entry['name'])
            require(artifact.get('derived_from') == manifest['packet_record_id'] and sha(data) == entry['sha256']
                    and type(entry['bytes']) is int and len(data) == entry['bytes'], 'Bundle file identity/parent mismatch')
            total += len(data)
            require(total <= sr.MAX_RUN_BYTES, 'Bundle cumulative byte budget exceeded')
            files[entry['name']] = data
        verified = verify_run(root, files, require_active=require_active)
        require(verified['binding']['provenance']['packet_record_id'] == manifest['packet_record_id'],
                'Bundle model parent differs from request binding')
        require(manifest['report_sha256'] == verified['report_sha256'], 'Bundle report hash mismatch')
        expected = result_payload(plan_bytes, verified, bundle_id)
        stored = load_json(result_bytes)
        # Current active/history observation is returned separately; the saved
        # result retains the original active read, not a retroactive promotion.
        original = deepcopy(expected)
        original['provenance'].update(historical_access=False, dependencies_active=True)
        require(same_json(stored, original), 'Stored evaluation differs from authoritative reconstruction')
        return dict(result=stored, provenance=dict(evaluation_record_id=record_id, plan_record_id=plan_id,
                    bundle_record_id=bundle_id, active=dependencies <= active and verified['binding']['provenance']['active'],
                    historical_access=not require_active), reconstructed=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--root', required=True)
    sub = parser.add_subparsers(dest='command', required=True)
    add = sub.add_parser('import')
    add.add_argument('--run-dir', required=True)
    add.add_argument('--plan', required=True)
    resolve = sub.add_parser('resolve')
    resolve.add_argument('--record', required=True)
    resolve.add_argument('--historical', action='store_true')
    args = parser.parse_args()
    try:
        result = import_evaluation(args.root, args.run_dir, args.plan) if args.command == 'import' else \
                 resolve_evaluation(args.root, args.record, require_active=not args.historical)
        print(json.dumps(result, ensure_ascii=True, allow_nan=False))
        return 0
    except (ValueError, OSError, ArithmeticError, ValidationError, KeyError, TypeError) as error:
        import sys
        print(json.dumps({'error': str(error)}, ensure_ascii=True), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
