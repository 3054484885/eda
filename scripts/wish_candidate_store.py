"""Immutable raw wish runs and replayable typed inspections; never semantic approval.

The supplied model/runtime identities and process result are caller declarations.
No model, prompt, source path or archived executable path is executed here.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import tempfile

import evidence_base as eb
import kb
import wish_candidates as wc
from enet_module_store import d_path, limited_bytes
from module_evidence import COMPOSITE_LICENSE, policy, schema
from verify_jlceda_probe import ROOT, require, same_json, strict_loads

MAX_BUNDLE = 128 * 1024
MAX_ARTIFACT = 4 * 1024 * 1024
MAX_TOTAL = 5 * 1024 * 1024
MAX_HISTORY = 32
INPUT_LIMITS = {'source': 64 * 1024, 'prompt': 512 * 1024, 'stdout': 2 * 1024 * 1024,
                'stderr': 2 * 1024 * 1024, 'response_schema': 256 * 1024}
NAMES = {'source': 'source.txt', 'prompt': 'prompt.bin', 'stdout': 'stdout.bin',
         'stderr': 'stderr.bin', 'response_schema': 'response-schema.json',
         'response': 'response.json', 'run': 'run.json', 'plan': 'plan.json',
         'inspection': 'inspection.json'}
DESCRIPTOR_KEYS = ('record_id', 'sha256', 'byte_length', 'kind', 'source_uri', 'license',
                   'derived_from', 'metadata', 'status', 'filename', 'supersedes')


class PartialImportError(RuntimeError):
    """A multi-record import failed; completed immutable records remain usable."""
    def __init__(self, completed_record_ids, cause):
        self.completed_record_ids = deepcopy(completed_record_ids)
        super().__init__('Partial immutable import; completed_record_ids=' +
                         json.dumps(completed_record_ids, sort_keys=True) + ': ' + str(cause))


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _implementation():
    names = ['scripts/wish_candidate_store.py', 'scripts/wish_candidates.py',
             'scripts/range_constraints.py', 'scripts/component_screen.py',
             'knowledge/schemas/wish-run-bundle-v1.schema.json',
             'knowledge/schemas/wish-inspection-plan-v1.schema.json',
             'knowledge/schemas/' + wc.SCHEMA_NAME,
             'knowledge/schemas/range-request-v1.schema.json',
             'knowledge/schemas/range-result-v1.schema.json',
             'knowledge/schemas/product-requirements-v1.schema.json']
    return {name: kb.file_digest(ROOT/name) for name in names}


def _id(value):
    require(type(value) is str and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', value),
            'Invalid explicit wish/run/candidate identity')
    return value


def _uri(run_id, role):
    return 'wish-run://' + run_id + '/' + role


def _role(role, declaration_sha256=None):
    result = {'role': 'wish-' + role + '-v1'}
    if declaration_sha256 is not None:
        result['run_declaration_sha256'] = declaration_sha256
    return result


def _descriptor(record):
    return {key: deepcopy(record.get(key)) for key in DESCRIPTOR_KEYS}


def _records(root):
    records = eb.verified_records(root)
    return ({r['record_id']: r for r in records},
            {r['record_id'] for r in eb.active_records(records)}, kb.evaluation_record_ids(records))


def _dependencies(root, ids, require_active):
    by_id, active, excluded = _records(root)
    found = set()
    for rid in ids:
        trail = set()
        while rid is not None:
            require(rid in by_id and rid not in excluded, 'Missing or evaluation-excluded dependency')
            require(rid not in trail, 'Dependency cycle')
            require(not require_active or rid in active, 'Dependency inactive; explicit historical access required')
            found.add(rid)
            trail.add(rid)
            rid = by_id[rid].get('derived_from')
    return [_descriptor(by_id[rid]) for rid in sorted(found)]


def _checked_record(root, rid, role, uri, parent, *, raw=False, supersedes=None, declaration_sha256=None):
    record, path = eb.load_record(root, rid)
    require(record['kind'] == 'pipeline-run' and record.get('metadata') == _role(role, declaration_sha256), 'Wrong evidence role')
    require(record['source_uri'] == uri and record.get('derived_from') == parent, 'Wrong URI or derivation parent')
    require(record['license'] == ('unknown' if raw else COMPOSITE_LICENSE), 'Wrong evidence license')
    require(record['status'] == 'unverified' and record['filename'] == NAMES[role], 'Wrong status or canonical filename')
    require(record.get('supersedes', []) == ([] if supersedes is None else [supersedes]), 'Wrong supersession lineage')
    return record, path


def _normalization(stdout, mode, process, response_schema):
    if process['state'] != 'completed' or process['returncode'] != 0:
        return 'process-not-successful', None
    if response_schema != (ROOT/'knowledge/schemas'/wc.SCHEMA_NAME).read_bytes():
        return 'schema-not-current', None
    try:
        if mode == 'none':
            payload = stdout
        else:
            text = stdout.decode('utf-8').strip()
            marker = '[end of text]'
            if not text.endswith(marker):
                return 'normalization-marker-missing', None
            payload = text[:-len(marker)].strip().encode('utf-8')
        wc.parse_response(payload)
        return 'strict-candidate-json', payload
    except (ValueError, UnicodeError, TypeError, KeyError):
        return 'invalid-candidate-output', None
    except Exception as exc:
        # jsonschema errors are an expected invalid model output, not approval.
        from jsonschema import ValidationError
        if isinstance(exc, ValidationError):
            return 'invalid-candidate-output', None
        raise


def _bundle(value):
    schema('wish-run-bundle-v1.schema.json').validate(value)
    require(type(value['schema_version']) is int, 'Bundle version must be integer')
    code = value['process']['returncode']
    require(code is None or type(code) is int, 'Process returncode must be integer or null')
    elapsed = value['process']['elapsed_seconds']
    require(elapsed is None or type(elapsed) in (int, float), 'Elapsed time must be number or null')
    require(len(eb.encode(value)) <= MAX_BUNDLE, 'Bundle byte budget exceeded')


def _declaration(bundle):
    return {key: deepcopy(value) for key, value in bundle.items() if key not in INPUT_LIMITS}


def _manifest(declaration, descriptors, state, response_descriptor):
    return dict(schema_version=1, kind='wish-run-manifest', declaration=declaration,
                declaration_authentication='caller-declared-unverified', inputs=descriptors,
                response_state=state, response=response_descriptor, implementation=_implementation(),
                semantic_state='not-evaluated', engineering_authorized=False)


def _add(root, folder, role, content, uri, completed, parent=None, raw=False, supersedes=None, declaration_sha256=None):
    file = folder/NAMES[role]
    file.write_bytes(content)
    rid = kb._add(root, file, uri, kind='pipeline-run', derived_from=parent,
                  license='unknown' if raw else COMPOSITE_LICENSE,
                  metadata=_role(role, declaration_sha256), supersedes=[] if supersedes is None else [supersedes])
    completed[role] = rid
    return rid


def import_run(root, bundle_path):
    root, path = d_path(root), d_path(bundle_path)
    eb.require_write_scope(root)
    bundle = strict_loads(limited_bytes(path, MAX_BUNDLE).decode('utf-8'))
    _bundle(bundle)
    inputs = {role: limited_bytes(d_path(path.parent/bundle[role]), limit)
              for role, limit in INPUT_LIMITS.items()}
    require(sum(map(len, inputs.values())) <= MAX_TOTAL, 'Cumulative raw input budget exceeded')
    declaration = _declaration(bundle)
    declaration_sha256 = eb.identity(declaration)
    run_id = declaration['run_id']
    state, normalized = _normalization(inputs['stdout'], bundle['normalization'], bundle['process'], inputs['response_schema'])
    completed = {}
    with tempfile.TemporaryDirectory() as temporary:
        folder = d_path(temporary)
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                by_id, _, _ = _records(root)
                # The run URI and every raw role are single-assignment, including retries
                # after a partial import. Never silently replace an independent run.
                source_matches = [r for r in by_id.values() if r['source_uri'] == _uri(run_id, 'source')]
                require(len(source_matches) <= 1, 'Multiple raw source URI identities')
                existing_source = source_matches[0]['record_id'] if source_matches else None
                for role, raw in inputs.items():
                    matches = [r for r in by_id.values() if r['source_uri'] == _uri(run_id, role)]
                    require(len(matches) <= 1, 'Multiple raw URI identities')
                    if matches:
                        record = matches[0]
                        require(role == 'source' or existing_source is not None, 'Raw input has no canonical source')
                        _checked_record(root, record['record_id'], role, _uri(run_id, role),
                                        None if role == 'source' else existing_source, raw=True,
                                        declaration_sha256=declaration_sha256)
                        require(record['sha256'] == _sha(raw), 'run_id collision in raw input bytes')
                        _dependencies(root, [record['record_id']], True)
                response_matches = [r for r in by_id.values() if r['source_uri'] == _uri(run_id, 'response')]
                require(len(response_matches) <= 1, 'Multiple normalized response URI identities')
                if response_matches:
                    stdout_matches = [r for r in by_id.values() if r['source_uri'] == _uri(run_id, 'stdout')]
                    require(normalized is not None and len(stdout_matches) == 1,
                            'Response exists without compatible strict stdout')
                    response = response_matches[0]
                    _checked_record(root, response['record_id'], 'response', _uri(run_id, 'response'), stdout_matches[0]['record_id'])
                    require(response['sha256'] == _sha(normalized), 'run_id collision in normalized response')
                    _dependencies(root, [response['record_id']], True)
                existing = [r for r in by_id.values() if r['source_uri'] == _uri(run_id, 'run')]
                require(len(existing) <= 1, 'Conflicting immutable run identities')
                if existing:
                    resolved = resolve_run(root, existing[0]['record_id'])
                    manifest = resolved['run']
                    require(same_json(manifest['declaration'], declaration), 'run_id collision in declaration')
                    require(all(manifest['inputs'][role]['sha256'] == _sha(raw) for role, raw in inputs.items()),
                            'run_id collision in input bytes')
                    return _run_result(existing[0]['record_id'], manifest)
            try:
                source_id = _add(root, folder, 'source', inputs['source'], _uri(run_id, 'source'), completed,
                                 raw=True, declaration_sha256=declaration_sha256)
                for role in INPUT_LIMITS:
                    if role != 'source':
                        _add(root, folder, role, inputs[role], _uri(run_id, role), completed, source_id,
                             raw=True, declaration_sha256=declaration_sha256)
                if normalized is not None:
                    _add(root, folder, 'response', normalized, _uri(run_id, 'response'), completed, completed['stdout'])
                with eb.verification_scope(root, _locked=True):
                    descriptors = {role: _descriptor(eb.load_record(root, completed[role])[0]) for role in INPUT_LIMITS}
                    response = _descriptor(eb.load_record(root, completed['response'])[0]) if normalized is not None else None
                    manifest = _manifest(declaration, descriptors, state, response)
                    _dependencies(root, list(completed.values()), True)
                rid = _add(root, folder, 'run', eb.encode(manifest), _uri(run_id, 'run'), completed, source_id)
            except Exception as exc:
                if completed:
                    raise PartialImportError(completed, exc) from exc
                raise
    return _run_result(rid, manifest)


def _run_result(rid, manifest):
    return dict(run_record_id=rid, input_record_ids={role: ref['record_id'] for role, ref in manifest['inputs'].items()},
                response_record_id=manifest['response']['record_id'] if manifest['response'] is not None else None,
                response_state=manifest['response_state'], engineering_authorized=False, indexes='rebuild-required')


def resolve_run(root, record_id, *, require_active=True):
    root = policy(root, require_active)
    with eb.verification_scope(root):
        _dependencies(root, [record_id], require_active)
        _, path = eb.load_record(root, record_id)
        manifest_bytes = limited_bytes(path, MAX_ARTIFACT)
        manifest = strict_loads(manifest_bytes.decode('utf-8'))
        require(manifest_bytes == eb.encode(manifest), 'Run manifest must preserve canonical archived bytes')
        declaration = manifest['declaration']
        _bundle(dict(declaration, **{role: 'archived' for role in INPUT_LIMITS}))
        require(same_json(manifest['implementation'], _implementation()), 'Run implementation/schema identity mismatch')
        run_id = declaration['run_id']
        descriptors = manifest['inputs']
        require(set(descriptors) == set(INPUT_LIMITS), 'Run must reference every raw input')
        source_id = descriptors['source']['record_id']
        _checked_record(root, record_id, 'run', _uri(run_id, 'run'), source_id)
        inputs, refs = {}, []
        for role, limit in INPUT_LIMITS.items():
            ref = descriptors[role]
            record, raw_path = _checked_record(root, ref['record_id'], role, _uri(run_id, role),
                                              None if role == 'source' else source_id, raw=True,
                                              declaration_sha256=eb.identity(declaration))
            require(same_json(ref, _descriptor(record)), 'Raw dependency descriptor mismatch')
            inputs[role] = limited_bytes(raw_path, limit)
            refs.append(record['record_id'])
        require(sum(map(len, inputs.values())) <= MAX_TOTAL, 'Cumulative archived input budget exceeded')
        state, normalized = _normalization(inputs['stdout'], declaration['normalization'], declaration['process'], inputs['response_schema'])
        response_ref = manifest['response']
        require((normalized is None) == (response_ref is None), 'Response state/reference mismatch')
        if normalized is not None:
            response, response_path = _checked_record(root, response_ref['record_id'], 'response', _uri(run_id, 'response'),
                                                      descriptors['stdout']['record_id'])
            require(same_json(response_ref, _descriptor(response)), 'Response dependency descriptor mismatch')
            require(limited_bytes(response_path, wc.MAX_RESPONSE_BYTES) == normalized, 'Response differs from raw stdout reconstruction')
            refs.append(response['record_id'])
        require(same_json(manifest, _manifest(declaration, descriptors, state, response_ref)), 'Run differs from authoritative reconstruction')
        dependencies = _dependencies(root, [record_id] + refs, require_active)
        _, active, _ = _records(root)
        return deepcopy(dict(run=manifest, dependencies=dependencies,
                    provenance=dict(run_record_id=record_id, active=all(d['record_id'] in active for d in dependencies),
                                    historical_access=not require_active)))


def _plan(root, run_id, candidate_id, requirements_id, kernel, predecessor):
    resolved = resolve_run(root, run_id)
    require(resolved['run']['response_state'] == 'strict-candidate-json', 'Run has no successful strict candidate output')
    return dict(schema_version=1, kind='wish-inspection-plan', candidate_id=_id(candidate_id),
                requirements_id=_id(requirements_id), run_record_id=run_id, dependencies=resolved['dependencies'],
                implementation=_implementation(), kernel_sha256=kb.file_digest(d_path(kernel)), supersedes=predecessor)


def _inspect(root, plan, kernel, require_active):
    schema('wish-inspection-plan-v1.schema.json').validate(plan)
    require(type(plan['schema_version']) is int, 'Plan version must be integer')
    require(same_json(plan['implementation'], _implementation()), 'Inspection implementation/schema identity mismatch')
    kernel = d_path(kernel)
    require(kernel.is_file() and kb.file_digest(kernel) == plan['kernel_sha256'], 'Trusted kernel identity mismatch')
    resolved = resolve_run(root, plan['run_record_id'], require_active=require_active)
    require(same_json(plan['dependencies'], resolved['dependencies']), 'Inspection frozen dependencies mismatch')
    run = resolved['run']
    require(run['response_state'] == 'strict-candidate-json', 'Run cannot yield successful inspection')
    source = limited_bytes(eb.load_record(root, run['inputs']['source']['record_id'])[1], INPUT_LIMITS['source'])
    payload = limited_bytes(eb.load_record(root, run['response']['record_id'])[1], wc.MAX_RESPONSE_BYTES)
    result = wc.inspect_candidates(source.decode('utf-8'), payload, plan['requirements_id'], kernel)
    require(kb.file_digest(kernel) == plan['kernel_sha256'], 'Kernel changed during replay')
    result['source_file_sha256'] = _sha(source)
    report = dict(schema_version=1, kind='wish-stored-inspection', plan_sha256=eb.identity(plan),
                candidate_id=plan['candidate_id'], run_record_id=plan['run_record_id'], result=result,
                semantic_state='not-evaluated', engineering_authorized=False)
    require(len(eb.encode(plan)) <= MAX_ARTIFACT and len(eb.encode(report)) <= MAX_ARTIFACT,
            'Inspection plan/report byte budget exceeded')
    return report


def _inspection_uri(candidate_id, role):
    return 'wish-inspection://' + candidate_id + '/' + role


def import_inspection(root, run_record_id, candidate_id, requirements_id, kernel, supersedes=None):
    root, kernel = d_path(root), d_path(kernel)
    eb.require_write_scope(root)
    candidate_id = _id(candidate_id)
    completed = {}
    with tempfile.TemporaryDirectory() as temporary:
        folder = d_path(temporary)
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                predecessor = None
                if supersedes is not None:
                    old = resolve_inspection(root, supersedes, kernel, require_active=False)
                    require(old['provenance']['revision_depth'] < MAX_HISTORY, 'Inspection revision history budget exceeded')
                    require(old['plan']['candidate_id'] == candidate_id, 'Supersession must retain candidate identity')
                    old_plan_id = old['provenance']['plan_record_id']
                    predecessor = dict(plan_record_id=old_plan_id, inspection_record_id=supersedes,
                                       plan_sha256=eb.load_record(root, old_plan_id)[0]['sha256'],
                                       inspection_sha256=eb.load_record(root, supersedes)[0]['sha256'])
                plan = _plan(root, run_record_id, candidate_id, requirements_id, kernel, predecessor)
                report = _inspect(root, plan, kernel, True)
                by_id, active, _ = _records(root)
                versions = [r for r in by_id.values() if r['source_uri'] == _inspection_uri(candidate_id, 'inspection')]
                plans = [r for r in by_id.values() if r['source_uri'] == _inspection_uri(candidate_id, 'plan')]
                retries = [r for r in versions if r['sha256'] == eb.identity(report)]
                if retries:
                    require(len(retries) == 1 and retries[0]['record_id'] in active, 'Retry targets stale inspection')
                    current = resolve_inspection(root, retries[0]['record_id'], kernel)
                    require(same_json(current['plan'], plan), 'Identical report has conflicting plan')
                    return _inspection_result(current['provenance']['plan_record_id'], retries[0]['record_id'], report)
                pending = [r for r in plans if r['sha256'] == eb.identity(plan)]
                require(len(pending) <= 1, 'Conflicting pending plan identities')
                if pending:
                    pending_id = pending[0]['record_id']
                    _checked_record(root, pending_id, 'plan', _inspection_uri(candidate_id, 'plan'), run_record_id,
                                    supersedes=predecessor['plan_record_id'] if predecessor else None)
                    require(pending_id in active, 'Pending plan is inactive; stale branch')
                    require(not any(r.get('derived_from') == pending_id for r in versions),
                            'Pending plan already has a different inspection')
                    require(not any(r['record_id'] in active for r in versions),
                            'Pending plan conflicts with an active inspection')
                if supersedes is None:
                    require(not versions, 'Existing candidate requires explicit supersedes')
                    require(not plans or bool(pending), 'Different pending candidate plan exists')
                else:
                    if pending:
                        # A committed plan may have suppressed its old plan before an
                        # interrupted report write. Resume only that exact plan, never
                        # a different branch or an already completed supersession.
                        require(not any(supersedes in r.get('supersedes', []) for r in versions),
                                'Predecessor already has a completed successor')
                        require(not any(r['record_id'] != pending_id and
                                        predecessor['plan_record_id'] in r.get('supersedes', []) for r in plans),
                                'Predecessor has another pending or completed plan branch')
                    else:
                        require(supersedes in active and predecessor['plan_record_id'] in active, 'Stale supersession branch')
                        require({r['record_id'] for r in versions if r['record_id'] in active} == {supersedes},
                                'Conflicting active candidate branch')
            try:
                plan_id = _add(root, folder, 'plan', eb.encode(plan), _inspection_uri(candidate_id, 'plan'), completed,
                               run_record_id, supersedes=predecessor['plan_record_id'] if predecessor else None)
                report_id = _add(root, folder, 'inspection', eb.encode(report), _inspection_uri(candidate_id, 'inspection'), completed,
                                 plan_id, supersedes=supersedes)
            except Exception as exc:
                if completed:
                    raise PartialImportError(completed, exc) from exc
                raise
    return _inspection_result(plan_id, report_id, report)


def _inspection_result(plan_id, report_id, report):
    return dict(plan_record_id=plan_id, inspection_record_id=report_id,
                assessment=report['result']['assessment'], engineering_authorized=False, indexes='rebuild-required')


def resolve_inspection(root, record_id, kernel, *, require_active=True):
    root, kernel = policy(root, require_active), d_path(kernel)
    with eb.verification_scope(root):
        return _resolve_inspection(root, record_id, kernel, require_active, set())


def _resolve_inspection(root, record_id, kernel, require_active, trail):
    require(record_id not in trail and len(trail) < MAX_HISTORY, 'Inspection supersession cycle or depth budget exceeded')
    trail = trail | {record_id}
    _dependencies(root, [record_id], require_active)
    record, report_path = eb.load_record(root, record_id)
    plan_id = record.get('derived_from')
    require(plan_id is not None, 'Inspection plan missing')
    _, plan_path = eb.load_record(root, plan_id)
    plan_bytes = limited_bytes(plan_path, MAX_ARTIFACT)
    report_bytes = limited_bytes(report_path, MAX_ARTIFACT)
    plan = strict_loads(plan_bytes.decode('utf-8'))
    report = strict_loads(report_bytes.decode('utf-8'))
    require(plan_bytes == eb.encode(plan) and report_bytes == eb.encode(report),
            'Inspection plan/report must preserve canonical archived bytes')
    schema('wish-inspection-plan-v1.schema.json').validate(plan)
    predecessor = plan['supersedes']
    revision_depth = 1
    _checked_record(root, plan_id, 'plan', _inspection_uri(plan['candidate_id'], 'plan'), plan['run_record_id'],
                    supersedes=predecessor['plan_record_id'] if predecessor else None)
    _checked_record(root, record_id, 'inspection', _inspection_uri(plan['candidate_id'], 'inspection'), plan_id,
                    supersedes=predecessor['inspection_record_id'] if predecessor else None)
    if predecessor:
        previous = _resolve_inspection(root, predecessor['inspection_record_id'], kernel, False, trail)
        revision_depth = previous['provenance']['revision_depth'] + 1
        require(previous['provenance']['plan_record_id'] == predecessor['plan_record_id'],
                'Predecessor plan lineage mismatch')
        require(previous['plan']['candidate_id'] == plan['candidate_id'], 'Predecessor candidate identity mismatch')
        for role in ('plan', 'inspection'):
            require(eb.load_record(root, predecessor[role + '_record_id'])[0]['sha256'] == predecessor[role + '_sha256'],
                    'Frozen predecessor hash mismatch')
    dependencies = _dependencies(root, [record_id, plan_id], require_active)
    expected = _inspect(root, plan, kernel, require_active)
    require(report_bytes == eb.encode(expected), 'Inspection differs from authoritative reconstruction')
    _, active, _ = _records(root)
    return deepcopy(dict(plan=plan, inspection=report, provenance=dict(
                inspection_record_id=record_id, plan_record_id=plan_id,
                revision_depth=revision_depth,
                active=all(d['record_id'] in active for d in dependencies) and
                       all(d['record_id'] in active for d in plan['dependencies']),
                historical_access=not require_active)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    command = commands.add_parser('import-run')
    command.add_argument('--bundle', type=Path, required=True)
    command = commands.add_parser('resolve-run')
    command.add_argument('--record', required=True)
    command.add_argument('--historical', action='store_true')
    command = commands.add_parser('import-inspection')
    command.add_argument('--run', required=True)
    command.add_argument('--candidate-id', required=True)
    command.add_argument('--requirements-id', required=True)
    command.add_argument('--kernel', type=Path, required=True)
    command.add_argument('--supersedes')
    command = commands.add_parser('resolve-inspection')
    command.add_argument('--record', required=True)
    command.add_argument('--kernel', type=Path, required=True)
    command.add_argument('--historical', action='store_true')
    args = parser.parse_args()
    if args.command == 'import-run':
        result = import_run(args.root, args.bundle)
    elif args.command == 'resolve-run':
        result = resolve_run(args.root, args.record, require_active=not args.historical)
    elif args.command == 'import-inspection':
        result = import_inspection(args.root, args.run, args.candidate_id, args.requirements_id, args.kernel, args.supersedes)
    else:
        result = resolve_inspection(args.root, args.record, args.kernel, require_active=not args.historical)
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))


if __name__ == '__main__':
    main()
