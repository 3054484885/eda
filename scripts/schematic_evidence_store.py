"""Locked immutable evidence consumption for the existing TypeScript schematic generator.

No graph, geometry, EDA process or source instruction is executed by this module.
"""
from __future__ import annotations
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
from jsonschema.exceptions import ValidationError
from jsonschema import Draft202012Validator
from referencing import Registry, Resource
import queue
import secrets
import sys
import tempfile
import threading

import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes, resolve_candidate
from module_evidence import COMPOSITE_LICENSE, schema
from verify_jlceda_probe import require, strict_loads
import reference_circuit
import reference_circuit_hypotheses

SCHEMA = 'jlceda-evidence-schematic-v1.schema.json'
MAX_REQUEST = MAX_PLAN = 1024 * 1024
MAX_EXPANDED = 16 * 1024 * 1024
MAX_NATIVE = MAX_FINISH = MAX_FILE = 4 * 1024 * 1024
FIXED_FILES = ('GeneratedSchematic.eprj3', 'sch/Schematic1/Schematic1.ecfg', 'sch/Schematic1/P1.esch2')
DESCRIPTOR_KEYS = ('record_id', 'sha256', 'byte_length', 'license', 'source_uri', 'derived_from', 'kind', 'status')


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _json(raw, budget):
    require(type(raw) is bytes and len(raw) <= budget, 'Evidence message byte budget exceeded')
    text = raw.decode('utf-8')
    depth, quoted, escaped = 0, False, False
    for ch in text:
        if quoted:
            if escaped:
                escaped = False
            elif ch == '\\':
                escaped = True
            elif ch == '"':
                quoted = False
        elif ch == '"':
            quoted = True
        elif ch in '[{':
            depth += 1
            require(depth <= 64, 'Evidence JSON depth budget exceeded')
        elif ch in ']}':
            depth -= 1
    value = strict_loads(text)
    # Reject escaped lone surrogates as well as malformed UTF8, without normalization.
    eb.encode(value)
    return value


def _validate(value, kind):
    require(type(value) is dict and value.get('kind') == kind and type(value.get('schema_version')) is int,
            'Wrong schematic evidence message kind/version')
    try:
        contract = strict_loads((Path(__file__).resolve().parents[1] / 'contracts/reference-schematic-source-v1.schema.json').read_text('utf-8'))
        candidate = strict_loads(reference_circuit.SCHEMA.read_text('utf-8'))
        hypothesis_contract = strict_loads((Path(__file__).resolve().parents[1] / 'contracts/hypothesis-schematic-source-v1.schema.json').read_text('utf-8'))
        hypothesis = strict_loads(reference_circuit_hypotheses.SCHEMA.read_text('utf-8'))
        registry = Registry().with_resources([(item['$id'], Resource.from_contents(item)) for item in (contract, candidate, hypothesis_contract)])
        registry = registry.with_resource('urn:eda:reference-circuit-hypotheses-v1', Resource.from_contents(hypothesis))
        Draft202012Validator(schema(SCHEMA).schema, registry=registry).validate(value)
    except ValidationError as exc:
        # jsonschema's default exception includes the complete source/receipt.
        # Keep diagnostics bounded and never echo caller data into stderr.
        path = '/'.join(str(part)[:48] for part in list(exc.absolute_path)[:12])
        raise ValueError('Schematic evidence schema rejected; rule=' + str(exc.validator)[:48]
                         + '; path=' + (path or '<root>')) from None
    def versions(plan):
        require(type(plan.get('schema_version')) is int, 'Nested schematic version must be an integer, not boolean')
        if plan.get('kind') == 'jlceda-schematic-composition-plan':
            for module in plan['modules']:
                versions(module['source'])
        elif plan.get('kind') == 'jlceda-native-enet-schematic-plan':
            versions(plan['enet'])
    if kind in {'jlceda-evidence-schematic-request', 'jlceda-evidence-schematic-ready', 'jlceda-evidence-schematic-consumption'}:
        versions(value['plan'])


def _dependencies(root, direct, require_active):
    records = eb.verified_records(root)
    by_id = {r['record_id']: r for r in records}
    excluded = kb.evaluation_record_ids(records)
    active = {r['record_id'] for r in eb.active_records(records)}
    found, visiting = set(), set()

    def visit(rid):
        kb.checked_id(rid)
        require(rid not in visiting, 'Evidence dependency cycle')
        if rid in found:
            return
        require(rid in by_id and rid not in excluded, 'Missing or evaluation-excluded evidence dependency')
        require(not require_active or rid in active, 'Inactive/superseded evidence dependency')
        require(len(found) + len(visiting) < 512, 'Evidence dependency budget exceeded')
        visiting.add(rid)
        record = by_id[rid]
        if record.get('derived_from') is not None:
            visit(record['derived_from'])
        metadata = record.get('metadata', {})
        require(type(metadata) is dict, 'Invalid dependency metadata')
        extra = metadata.get('dependency_record_ids', [])
        require(type(extra) is list and len(extra) <= 512, 'Invalid explicit dependency list')
        for parent in extra:
            visit(parent)
        visiting.remove(rid)
        found.add(rid)

    for rid in direct:
        visit(rid)
    descriptors = [{k: deepcopy(by_id[rid].get(k)) for k in DESCRIPTOR_KEYS} for rid in sorted(found)]
    require(all(type(r['license']) is str for r in descriptors), 'License declaration must remain a string')
    return descriptors


def _resolve(root, request_bytes, require_active=True):
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    request = _json(request_bytes, MAX_REQUEST)
    _validate(request, 'jlceda-evidence-schematic-request')
    sources, direct = [], []

    def expand(source, instance_id):
        native_id, candidate_id = source['native_record_id'], source['candidate_record_id']
        direct.extend([native_id, candidate_id])
        _dependencies(root, [native_id, candidate_id], require_active)
        resolved = resolve_candidate(root, candidate_id, require_active=require_active)
        version = source['schema_version']
        require(version == resolved['candidate']['schema_version'], 'Schematic evidence version does not consume this ENET module version')
        selection = resolved['candidate']['selection']['component_ids']
        bound = [b['source_component'] for b in source['enet_components']]
        require(len(set(bound)) == len(bound) and set(bound) == set(selection), 'Candidate selection differs from ENET component bindings')
        record, path = eb.load_record(root, native_id)
        native = limited_bytes(path, MAX_NATIVE)
        native_text = native.decode('utf-8')
        require(native_text.encode('utf-8') == native and _sha(native) == record['sha256'], 'Native UTF8/hash mismatch')
        enet_id = resolved['provenance']['source_record_id']
        enet_record, enet_path = eb.load_record(root, enet_id)
        enet = limited_bytes(enet_path, MAX_PLAN if version == 1 else MAX_NATIVE)
        enet_text = enet.decode('utf-8')
        require(enet_text.encode('utf-8') == enet and _sha(enet) == enet_record['sha256'], 'ENET UTF8/hash mismatch')
        sources.append(dict(instance_id=instance_id, native_record_id=native_id, candidate_record_id=candidate_id,
                            report_record_id=resolved['provenance']['report_record_id'], enet_record_id=enet_id,
                            selected_component_ids=deepcopy(selection)))
        expanded = dict(schema_version=version, kind='jlceda-native-enet-schematic-plan', native_source_text=native_text,
                    native_source_sha256=record['sha256'], enet=dict(schema_version=version, kind='jlceda-enet-schematic-plan',
                    source_text=enet_text, source_sha256=enet_record['sha256'], drawing=deepcopy(source['drawing']),
                    components=deepcopy(source['enet_components'])), components=deepcopy(source['native_components']))
        if version == 2:
            expanded['boundary_ports'] = deepcopy(source['boundary_ports'])
        return expanded

    plan = request['plan']
    is_reference = plan['kind'] == 'jlceda-evidence-reference-source'
    is_hypothesis = plan['kind'] == 'jlceda-evidence-hypothesis-source'
    if is_hypothesis:
        candidate_id = plan['candidate_record_id']
        # Always require active recognition dependencies. Historical recognition
        # replay is not implemented; never disguise old geometry as current.
        resolved = reference_circuit_hypotheses.resolve(root, candidate_id)
        direct.append(candidate_id)
        require(any(i['id'] == plan['island_id'] for i in resolved['islands']), 'Selected hypothesis island missing')
        expanded = deepcopy(plan)
        expanded['kind'] = 'jlceda-hypothesis-schematic-plan'
        expanded['candidate'] = resolved
        sources.append(dict(instance_id=None, candidate_record_id=candidate_id,
            source_record_id=resolved['source_record_id'], graph_record_id=resolved['graph_record_id'],
            island_id=plan['island_id'], source_type=reference_circuit_hypotheses.ROLE,
            hypothesis_verification='not-established', design_use=resolved['design_use']))
    elif is_reference:
        candidate_id = plan['candidate_record_id']
        resolved = reference_circuit.resolve(root, candidate_id, require_active=require_active)
        direct.append(candidate_id)
        expanded = deepcopy(plan)
        expanded['kind'] = 'jlceda-reference-schematic-plan'
        expanded['candidate'] = resolved['candidate']
        sources.append(dict(instance_id=None, candidate_record_id=candidate_id,
                            source_record_id=resolved['candidate']['region']['source_record_id'],
                            source_type='reference-circuit-candidate-v1',
                            transcription_verification=resolved['transcription_verification'],
                            design_use=resolved['design_use']))
    elif plan['kind'] == 'jlceda-evidence-native-enet-source':
        expanded = expand(plan, None)
    else:
        expanded = deepcopy(plan)
        for module in expanded['modules']:
            module['source'] = expand(module['source'], module['instance_id'])
    encoded = eb.encode(expanded)
    source_plans = [expanded] if is_reference or is_hypothesis or plan['kind'] == 'jlceda-evidence-native-enet-source' else [m['source'] for m in expanded['modules']]
    budget = MAX_EXPANDED if is_hypothesis or any(p['schema_version'] == 2 for p in source_plans) else MAX_PLAN
    require(len(encoded) <= budget, 'Expanded schematic plan exceeds version byte budget')
    dependencies = _dependencies(root, direct, require_active)
    if request['license_policy'] == 'require-declared':
        require(all(r['license'].strip() and r['license'].strip().casefold() != 'unknown' for r in dependencies),
                'Unknown/empty dependency license requires explicit allow-unknown policy')
    provenance = dict(profile_id='jlceda-evidence-schematic-v1', request_sha256=_sha(request_bytes),
                      expanded_plan_sha256=_sha(encoded), license_policy=request['license_policy'],
                      license_assessment='declarations-only-not-legal-approval', cross_source_project_identity='not-authenticated',
                      dependency_record_ids=[r['record_id'] for r in dependencies], dependencies=dependencies, sources=sources)
    ready = dict(schema_version=1, kind='jlceda-evidence-schematic-ready', lease_id=secrets.token_hex(16), plan=expanded, provenance=provenance)
    _validate(ready, 'jlceda-evidence-schematic-ready')
    return ready


def resolve_request(root, request_bytes):
    """Read-only resolution; returned token holds no lock. Only run_worker leases a store."""
    root = d_path(root)
    with eb.verification_scope(root):
        return _resolve(root, request_bytes)


def _plain(path):
    require(not path.is_symlink() and not (hasattr(path, 'is_junction') and path.is_junction()), 'Symlink/junction output path rejected')


def _output_path(value):
    path = Path(value)
    require(path.is_absolute() and path.name == 'GeneratedSchematic', 'Fixed GeneratedSchematic output directory required')
    for member in (path, *path.parents):
        _plain(member)
    parent = d_path(path.parent)
    require(parent.is_dir(), 'Output parent must already exist')
    require(path.parent.resolve() == parent, 'Output parent must resolve exactly')
    return parent / 'GeneratedSchematic'


def _output_bytes(output, files):
    output = _output_path(output)
    require(output.is_dir(), 'Generated output directory missing')
    require(len({f['path'] for f in files}) == 3 and {f['path'] for f in files} == set(FIXED_FILES), 'Fixed three output paths required')
    allowed_dirs = {'sch', 'sch/Schematic1'}
    observed = set()
    for path in output.rglob('*'):
        _plain(path)
        relative = path.relative_to(output).as_posix()
        require(relative in (allowed_dirs if path.is_dir() else set(FIXED_FILES)), 'Unexpected output member')
        if path.is_file():
            observed.add(relative)
    require(observed == set(FIXED_FILES), 'Incomplete generated output files')
    result = {}
    for descriptor in files:
        path = output / descriptor['path']
        _plain(path)
        data = limited_bytes(path, MAX_FILE)
        _plain(path)
        require(len(data) == descriptor['byte_length'] and _sha(data) == descriptor['sha256'], 'Actual output file hash/length differs from finish')
        result[descriptor['path']] = data
    return result


class PartialArchiveError(RuntimeError):
    def __init__(self, completed, cause):
        self.completed_record_ids = list(completed)
        super().__init__('Partial immutable schematic archive; completed_record_ids=' + json.dumps(completed) + ': ' + str(cause))


def _commit(root, request_bytes, ready, finish, output):
    eb.require_write_scope(root)
    _validate(finish, 'jlceda-evidence-schematic-finish')
    require(finish['lease_id'] == ready['lease_id'], 'Schematic evidence lease mismatch')
    actual = _output_bytes(output, finish['files'])
    consumption = dict(schema_version=1, kind='jlceda-evidence-schematic-consumption', lease_id=ready['lease_id'],
                       request_text=request_bytes.decode('utf-8'), request_sha256=_sha(request_bytes), plan=ready['plan'],
                       provenance=ready['provenance'], receipt_sha256=_sha(eb.encode(finish['receipt'])), files=finish['files'],
                       host_verification='not-run', engineering_verification='not-run')
    _validate(consumption, 'jlceda-evidence-schematic-consumption')
    deps = ready['provenance']['dependency_record_ids']
    completed = []
    with tempfile.TemporaryDirectory(dir=root.parent, prefix='.schematic-archive-') as tmp:
        folder = Path(tmp)

        def add(name, content, role, parent, additional):
            path = folder / name
            path.write_bytes(content)
            rid = kb._add(root, path, 'jlceda-evidence://' + ready['lease_id'] + '/' + role, kind='pipeline-run',
                          derived_from=parent, license=COMPOSITE_LICENSE,
                          metadata={'role': role, 'dependency_record_ids': sorted(set(deps + additional))})
            completed.append(rid)
            return rid

        try:
            consumption_id = add('consumption.json', eb.encode(consumption), 'schematic-consumption-v1', deps[0], [])
            artifacts = [add(Path(name).name, actual[name], 'schematic-artifact-v1:' + name, consumption_id, [consumption_id]) for name in FIXED_FILES]
            receipt = dict(schema_version=1, kind='jlceda-evidence-schematic-receipt', consumption_record_id=consumption_id,
                           artifact_record_ids=artifacts, generator_receipt=finish['receipt'],
                           receipt_scope='caller-declared-generator-receipt-and-verified-artifact-bytes',
                           generator_verification='not-rerun-by-python',
                           host_verification='not-run', engineering_verification='not-run')
            _validate(receipt, 'jlceda-evidence-schematic-receipt')
            receipt_id = add('generator-receipt.json', eb.encode(receipt), 'schematic-receipt-v1', consumption_id, [consumption_id] + artifacts)
        except Exception as exc:
            raise PartialArchiveError(completed, exc) from exc
    committed = dict(schema_version=1, kind='jlceda-evidence-schematic-committed', lease_id=ready['lease_id'],
                     consumption_record_id=consumption_id, artifact_record_ids=artifacts, receipt_record_id=receipt_id)
    _validate(committed, 'jlceda-evidence-schematic-committed')
    return committed


def replay_consumption(root, record_id, require_active=True):
    root = d_path(root)
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    with eb.verification_scope(root):
        _dependencies(root, [record_id], require_active)
        record, path = eb.load_record(root, record_id)
        metadata = record.get('metadata')
        require(type(metadata) is dict, 'Invalid consumption metadata')
        require(record['kind'] == 'pipeline-run' and metadata.get('role') == 'schematic-consumption-v1'
                and record['license'] == COMPOSITE_LICENSE, 'Wrong schematic consumption record role/license')
        report = _json(limited_bytes(path, 2 * MAX_EXPANDED), 2 * MAX_EXPANDED)
        _validate(report, 'jlceda-evidence-schematic-consumption')
        require(record['source_uri'] == 'jlceda-evidence://' + report['lease_id'] + '/schematic-consumption-v1'
                and record['filename'] == 'consumption.json' and record['status'] == 'unverified'
                and record.get('supersedes', []) == [], 'Wrong consumption archive identity')
        request_bytes = report['request_text'].encode('utf-8')
        require(_sha(request_bytes) == report['request_sha256'], 'Archived exact request hash mismatch')
        ready = _resolve(root, request_bytes, require_active)
        require(eb.encode(ready['plan']) == eb.encode(report['plan']) and eb.encode(ready['provenance']) == eb.encode(report['provenance']), 'Schematic consumption replay mismatch')
        require(record.get('metadata', {}).get('dependency_record_ids') == ready['provenance']['dependency_record_ids'], 'Consumption dependency metadata mismatch')
        require(record.get('derived_from') == ready['provenance']['dependency_record_ids'][0], 'Consumption derivation parent mismatch')
        return dict(state='replayed-candidate', consumption_record_id=record_id, plan=ready['plan'], provenance=ready['provenance'],
                    historical_access=not require_active, host_verification='not-run', engineering_verification='not-run')


def replay_receipt(root, receipt_id, require_active=True):
    """Verify complete immutable receipt/artifact chain, not generator or host correctness."""
    root = d_path(root)
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    with eb.verification_scope(root):
        _dependencies(root, [receipt_id], require_active)
        record, path = eb.load_record(root, receipt_id)
        receipt = _json(limited_bytes(path, MAX_FINISH), MAX_FINISH)
        _validate(receipt, 'jlceda-evidence-schematic-receipt')
        consumption_id = receipt['consumption_record_id']
        replay = replay_consumption(root, consumption_id, require_active)
        consumption_record, consumption_path = eb.load_record(root, consumption_id)
        consumption = _json(limited_bytes(consumption_path, 2 * MAX_EXPANDED), 2 * MAX_EXPANDED)
        deps = replay['provenance']['dependency_record_ids']
        artifacts = receipt['artifact_record_ids']
        require(len(set(artifacts)) == 3, 'Duplicate schematic artifact record IDs')
        expected_meta = {'role': 'schematic-receipt-v1', 'dependency_record_ids': sorted(set(deps + [consumption_id] + artifacts))}
        require(record.get('metadata') == expected_meta and record['kind'] == 'pipeline-run' and record['license'] == COMPOSITE_LICENSE
                and record['derived_from'] == consumption_id and record['filename'] == 'generator-receipt.json'
                and record['status'] == 'unverified' and record.get('supersedes', []) == []
                and record['source_uri'] == 'jlceda-evidence://' + consumption['lease_id'] + '/schematic-receipt-v1',
                'Wrong final schematic receipt archive identity')
        require(_sha(eb.encode(receipt['generator_receipt'])) == consumption['receipt_sha256'], 'Generator receipt hash mismatch')
        declared = {f['path']: f for f in consumption['files']}
        require(set(declared) == set(FIXED_FILES), 'Wrong consumed output paths')
        for name, rid in zip(FIXED_FILES, artifacts):
            artifact, artifact_path = eb.load_record(root, rid)
            expected_meta = {'role': 'schematic-artifact-v1:' + name, 'dependency_record_ids': sorted(set(deps + [consumption_id]))}
            require(artifact.get('metadata') == expected_meta and artifact['kind'] == 'pipeline-run' and artifact['license'] == COMPOSITE_LICENSE
                    and artifact['derived_from'] == consumption_id and artifact['filename'] == Path(name).name
                    and artifact['status'] == 'unverified' and artifact.get('supersedes', []) == []
                    and artifact['source_uri'] == 'jlceda-evidence://' + consumption['lease_id'] + '/schematic-artifact-v1:' + name,
                    'Wrong schematic artifact archive identity')
            content = limited_bytes(artifact_path, MAX_FILE)
            require(len(content) == declared[name]['byte_length'] and _sha(content) == declared[name]['sha256'], 'Archived artifact hash/length differs from consumed output')
        return dict(state='replayed-archive-chain', receipt_record_id=receipt_id, consumption_record_id=consumption_id,
                    artifact_record_ids=artifacts, historical_access=not require_active,
                    receipt_scope='caller-declared-generator-receipt-and-verified-artifact-bytes', generator_verification='not-rerun-by-python',
                    host_verification='not-run', engineering_verification='not-run')


def _read_finish(stream, timeout):
    require(type(timeout) in (int, float) and 0 < timeout <= 120, 'Finish timeout must be within 120 seconds')
    received = queue.Queue(maxsize=1)

    def read():
        try:
            received.put(stream.readline(MAX_FINISH + 1))
        except Exception as exc:
            received.put(exc)
    threading.Thread(target=read, daemon=True).start()
    try:
        line = received.get(timeout=timeout)
    except queue.Empty as exc:
        raise TimeoutError('Schematic finish timeout; no automatic retry') from exc
    if isinstance(line, Exception):
        raise line
    require(type(line) is bytes and line.endswith(b'\n'), 'Missing/EOF schematic finish message')
    return _json(line, MAX_FINISH)


def run_worker(root, request_bytes, output_dir, stdin, stdout, *, timeout=120):
    root, output = d_path(root), _output_path(output_dir)
    require(not output.exists(), 'Generated output must not exist before ready')
    eb.require_write_scope(root)
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            ready = _resolve(root, request_bytes)
        stdout.write(eb.encode(ready) + b'\n')
        stdout.flush()
        finish = _read_finish(stdin, timeout)
        committed = _commit(root, request_bytes, ready, finish, output)
        stdout.write(eb.encode(committed) + b'\n')
        stdout.flush()
        return committed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, type=Path)
    parser.add_argument('--request', required=True, type=Path)
    parser.add_argument('--output-dir', required=True, type=Path)
    args = parser.parse_args()
    run_worker(args.root, limited_bytes(d_path(args.request), MAX_REQUEST), args.output_dir, sys.stdin.buffer, sys.stdout.buffer)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(type(exc).__name__ + ': ' + str(exc), file=sys.stderr)
        sys.exit(1)
