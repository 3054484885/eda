"""Archive and restore static native observations with original bytes and normalization data."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

import evidence_base as eb
import kb
from verify_jlceda_probe import ROOT, require, same_json, strict_loads
from verify_jlceda_native_static_v2 import validate_report, UPPERCASE_PATH


def archive_roundtrip(report_path, run_dir):
    run = run_dir.resolve()
    require(run.is_relative_to((ROOT/'.runtime').resolve()) and
            (sys.platform != 'win32' or run.drive.upper() == 'D:'), 'Fresh checkout runtime on D: required')
    require(not run.exists(), 'Run directory already exists')
    report_bytes = report_path.read_bytes()
    report = strict_loads(report_bytes.decode('utf-8'))
    before = validate_report(report)
    source_bytes = report['source_text'].encode('utf-8')
    map_bytes = UPPERCASE_PATH.read_bytes()
    run.mkdir(parents=True)
    source = run/'source.epru'
    copied_report = run/'observation.json'
    source.write_bytes(source_bytes)
    copied_report.write_bytes(report_bytes)
    store = run/'store'
    source_id = kb.add(store, source, 'export://jlceda/native/'+report['source_sha256'], kind='pipeline-run')
    map_id = kb.add(store, UPPERCASE_PATH, 'profile://jlceda/native/uppercase-v17', kind='pipeline-run')
    report_id = kb.add(store, copied_report, 'run://jlceda/native-static-v2/'+kb.file_digest(copied_report),
                       kind='pipeline-run', derived_from=source_id,
                       metadata={'profile_id': report['profile_id'], 'uppercase_record_id': map_id})
    eb.build_index(store)
    require(not eb.evaluation_snapshot(store)['units'], 'Native diagnostics entered searchable corpus')
    backup = eb.backup(store, run/'backup.zip')
    restored = run/'restored'
    eb.restore(run/'backup.zip', restored)
    eb.build_index(restored)
    records = {r['record_id']: r for r in kb.read_records(restored)}

    def content(rid):
        digest = records[rid]['sha256']
        return (restored/'objects'/digest[:2]/digest).read_bytes()

    require(content(source_id) == source_bytes, 'Native source bytes changed')
    require(content(map_id) == map_bytes, 'Native uppercase mapping bytes changed')
    require(content(report_id) == report_bytes, 'Native report bytes changed')
    record = records[report_id]
    require(record['derived_from'] == source_id and record['metadata']['uppercase_record_id'] == map_id and
            record['metadata']['profile_id'] == report['profile_id'], 'Native derivation metadata lost')
    require(same_json(before, validate_report(strict_loads(content(report_id).decode('utf-8')))),
            'Restored native observation differs')
    require(not eb.evaluation_snapshot(restored)['units'], 'Restored native diagnostics entered search')
    require(eb.doctor(store)['ok'] and eb.doctor(restored)['ok'], 'Native store doctor failed')
    summary = dict(scope='Native source/observation archive restore; not executable EDA project restore',
                   source_record_id=source_id, uppercase_record_id=map_id, report_record_id=report_id,
                   source_bytes_equal=True, uppercase_bytes_equal=True, report_bytes_equal=True,
                   derivation_preserved=True, state_preserved=True, search_units=0,
                   original_doctor_ok=True, restored_doctor_ok=True, backup_files=backup['files'])
    (run/'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--run-dir', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(archive_roundtrip(args.report, args.run_dir), ensure_ascii=False))


if __name__ == '__main__':
    main()
