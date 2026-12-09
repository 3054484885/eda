"""Archive and resolve selected netlist evidence through the existing immutable JSON store."""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import evidence_base as eb
import kb
from verify_jlceda_probe import ROOT, require, strict_loads
from enet_module import build_candidate, validate_candidate, lookup

MAX_REPORT_BYTES = 32 * 1024 * 1024
MAX_SELECTION_BYTES = 1024 * 1024

def d_path(value):
    path = Path(value).resolve()
    require(sys.platform != 'win32' or path.drive.upper() == 'D:', 'Project path must resolve on D:')
    return path

def limited_bytes(path, limit):
    with path.open('rb') as stream:
        data = stream.read(limit + 1)
    require(len(data) <= limit, 'Input exceeds byte budget')
    return data

def import_candidate(root, report_path, component_ids, source_uri, license='unknown', *, source_version=1):
    root, report_path = d_path(root), d_path(report_path)
    eb.require_write_scope(root)
    require(isinstance(source_uri, str) and bool(source_uri.strip()), 'Explicit nonempty source URI required')
    require(isinstance(license, str) and bool(license.strip()), 'License must be explicit or unknown')
    report_bytes = limited_bytes(report_path, MAX_REPORT_BYTES)
    candidate = build_candidate(report_bytes, component_ids, source_version=source_version)
    report = strict_loads(report_bytes.decode('utf-8'))
    source_bytes = report['source_text'].encode('utf-8')
    # Validate before any authority mutation. Partial I/O failure can leave valid
    # parent records; no success/candidate is promised until the full chain exists.
    with tempfile.TemporaryDirectory() as temp:
        folder = d_path(temp)
        source_file, report_file, candidate_file = folder/'source.enet', folder/'report.json', folder/'candidate.json'
        source_file.write_bytes(source_bytes)
        report_file.write_bytes(report_bytes)
        candidate_file.write_bytes(eb.encode(candidate))
        with kb.store_lock(root):
            source_id = kb._add(root, source_file, source_uri, kind='pipeline-run', license=license,
                                metadata={'role':f'enet-export-evidence-v{source_version}'})
            report_id = kb._add(root, report_file, 'enet-normalization://' + candidate['source_report_sha256'] + '/' + source_id,
                                kind='pipeline-run', derived_from=source_id, license=license,
                                metadata={'role':f'enet-normalization-evidence-v{source_version}'})
            candidate_id = kb._add(root, candidate_file, 'enet-module://' + eb.identity(candidate) + '/' + report_id,
                                   kind='pipeline-run', derived_from=report_id, license=license,
                                   metadata={'role':f'enet-module-candidate-v{source_version}'})
    return dict(source_record_id=source_id, report_record_id=report_id, candidate_record_id=candidate_id,
                assessment=candidate['assessment'], summary=candidate['summary'], indexes='rebuild-required')

def resolve_candidate(root, record_id, *, require_active=True):
    # Validate the public API path before verified_operation can create its lock.
    root = d_path(root)
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    return _resolve_candidate(root, record_id, require_active=require_active)

@eb.verified_operation
def _resolve_candidate(root, record_id, *, require_active=True):
    records = eb.verified_records(root)
    active_ids = {r['record_id'] for r in eb.active_records(records)}
    candidate_record, path = eb.load_record(root, record_id)
    content = limited_bytes(path, MAX_REPORT_BYTES)
    candidate = strict_loads(content.decode('utf-8'))
    require(type(candidate) is dict and type(candidate.get('schema_version')) is int and candidate['schema_version'] in (1, 2), 'Unsupported stored module version')
    version = candidate['schema_version']
    require(candidate_record['kind'] == 'pipeline-run' and candidate_record.get('metadata') == {'role':f'enet-module-candidate-v{version}'}, 'Wrong candidate record role')
    report_id = candidate_record.get('derived_from')
    require(report_id is not None, 'Candidate missing report parent')
    report_record, report_path = eb.load_record(root, report_id)
    require(report_record['kind'] == 'pipeline-run' and report_record.get('metadata') == {'role':f'enet-normalization-evidence-v{version}'}, 'Wrong normalization parent role')
    source_id = report_record.get('derived_from')
    require(source_id is not None, 'Report missing export parent')
    source_record, source_path = eb.load_record(root, source_id)
    require(source_record['kind'] == 'pipeline-run' and source_record.get('metadata') == {'role':f'enet-export-evidence-v{version}'} and
            source_record.get('derived_from') is None, 'Wrong raw export role')
    require(candidate_record['license'] == report_record['license'] == source_record['license'], 'License propagation mismatch')
    if require_active:
        require({record_id, report_id, source_id} <= active_ids, 'Candidate or source superseded; history requires explicit access')
    report_bytes = limited_bytes(report_path, MAX_REPORT_BYTES)
    validation = validate_candidate(candidate, report_bytes)
    report = strict_loads(report_bytes.decode('utf-8'))
    require(limited_bytes(source_path, MAX_REPORT_BYTES) == report['source_text'].encode('utf-8'), 'Stored source differs from normalization evidence')
    require(source_record['sha256'] == candidate['source_sha256'], 'Raw source hash mismatch')
    return dict(candidate=candidate, provenance=dict(candidate_record_id=record_id, report_record_id=report_id,
                source_record_id=source_id, source_uri=source_record['source_uri'], license=source_record['license'],
                source_report_sha256=hashlib.sha256(report_bytes).hexdigest(), source_sha256=source_record['sha256'],
                active=record_id in active_ids, historical_access=not require_active), validation=validation)

def query_candidate(root, record_id, component_id=None, pin_id=None, net_name=None, *, require_active=True):
    resolved = resolve_candidate(root, record_id, require_active=require_active)
    return dict(provenance=resolved['provenance'], validation=resolved['validation'], result=lookup(resolved['candidate'], component_id, pin_id, net_name))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    add = commands.add_parser('import')
    add.add_argument('--report', type=Path, required=True)
    add.add_argument('--selection', type=Path, required=True, help='JSON array of exact component IDs')
    add.add_argument('--source-uri', required=True)
    add.add_argument('--license', default='unknown')
    add.add_argument('--source-version', type=int, choices=(1, 2), default=1, help='Explicit observed ENET report version; default keeps v1 behavior')
    for name in ('resolve','query'):
        command = commands.add_parser(name)
        command.add_argument('--record', required=True)
        command.add_argument('--historical', action='store_true')
        if name == 'query':
            command.add_argument('--component-id')
            command.add_argument('--pin-id')
            command.add_argument('--net-name')
    args = parser.parse_args()
    root = d_path(args.root)
    if args.command == 'import':
        selection = strict_loads(limited_bytes(d_path(args.selection), MAX_SELECTION_BYTES).decode('utf-8'))
        result = import_candidate(root, args.report, selection, args.source_uri, args.license, source_version=args.source_version)
    elif args.command == 'resolve':
        result = resolve_candidate(root, args.record, require_active=not args.historical)
    else:
        result = query_candidate(root, args.record, args.component_id, args.pin_id, args.net_name, require_active=not args.historical)
    print(json.dumps(result, ensure_ascii=True))

if __name__ == '__main__':
    main()
