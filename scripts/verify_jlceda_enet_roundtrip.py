"""Preserve raw .enet, profile and normalized diagnostic JSON through immutable store restore."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import sys
import evidence_base as eb
import kb
from verify_jlceda_enet import PROFILE, ROOT, strict_loads, validate_report
from verify_jlceda_enet_v2 import PROFILE as PROFILE_V2, validate_report as validate_report_v2
from verify_jlceda_probe import require, same_json


def archive_roundtrip(report_path, run_dir):
    run = run_dir.resolve()
    require(run.is_relative_to((ROOT / '.runtime').resolve()) and
            (sys.platform != 'win32' or run.drive.upper() == 'D:'), 'Run must be fresh checkout .runtime on D:')
    require(not run.exists(), 'Run directory already exists')
    content = report_path.read_bytes()
    report = strict_loads(content.decode('utf-8'))
    is_v2 = report.get('schema_version') == 2
    verify = validate_report_v2 if is_v2 else validate_report
    profile_path = PROFILE_V2 if is_v2 else PROFILE
    before = verify(report)
    source_bytes, profile_bytes = report['source_text'].encode('utf-8'), profile_path.read_bytes()
    run.mkdir(parents=True)
    source_path, report_copy = run / 'input-netlist.enet', run / 'input-report.json'
    source_path.write_bytes(source_bytes)
    report_copy.write_bytes(content)
    store = run / 'store'
    source_id = kb.add(store, source_path, 'export://jlceda/enet/' + report['source_sha256'], kind='pipeline-run')
    profile_id = kb.add(store, profile_path, 'profile://jlceda/enet/' + ('v2' if is_v2 else 'v1'), kind='pipeline-run')
    report_id = kb.add(store, report_copy, 'run://jlceda/enet/' + kb.file_digest(report_copy),
                       kind='pipeline-run', derived_from=source_id,
                       metadata={'profile_record_id': profile_id, 'profile_id': report['profile_id']})
    eb.build_index(store)
    require(not eb.evaluation_snapshot(store)['units'], 'Diagnostics entered search')
    backup = eb.backup(store, run / 'backup.zip')
    restored = run / 'restored'
    eb.restore(run / 'backup.zip', restored)
    eb.build_index(restored)
    records = {r['record_id']: r for r in kb.read_records(restored)}
    def restored_bytes(rid):
        digest = records[rid]['sha256']
        return (restored / 'objects' / digest[:2] / digest).read_bytes()
    require(restored_bytes(source_id) == source_bytes, 'Source bytes changed')
    require(restored_bytes(profile_id) == profile_bytes, 'Profile bytes changed')
    require(restored_bytes(report_id) == content, 'Report bytes changed')
    record = records[report_id]
    require(record['derived_from'] == source_id and record['metadata']['profile_record_id'] == profile_id and
            record['metadata']['profile_id'] == report['profile_id'], 'Derivation or profile reference lost')
    require(same_json(before, verify(strict_loads(restored_bytes(report_id).decode('utf-8')))), 'State changed')
    require(not eb.evaluation_snapshot(restored)['units'], 'Restored diagnostics entered search')
    require(eb.doctor(store)['ok'] and eb.doctor(restored)['ok'], 'Doctor failed')
    summary = dict(scope='Raw export and normalization diagnostics archive only; not EDA project restore',
                   report_state=before['state'], source_record_id=source_id, profile_record_id=profile_id,
                   report_record_id=report_id, source_bytes_equal=True, profile_bytes_equal=True,
                   report_bytes_equal=True, derivation_preserved=True, state_preserved=True, search_units=0,
                   original_doctor_ok=True, restored_doctor_ok=True, backup_files=backup['files'])
    (run / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', required=True, type=Path)
    parser.add_argument('--run-dir', required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(archive_roundtrip(args.report, args.run_dir), ensure_ascii=False))

if __name__ == '__main__':
    main()
