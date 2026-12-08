"""Archive a validated diagnostic run through the existing store and restore it.

The report can be synthetic or incomplete; archive/restore never upgrades its state.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

import evidence_base as eb
import kb
from verify_jlceda_tree import ROOT, strict_loads, validate_report
from verify_jlceda_probe import require


def archive_roundtrip(report_path, run_dir, validator, template_path, namespace):
    """Reuse immutable storage for fixed diagnostic contracts, never searchable facts."""
    run = run_dir.resolve()
    require(run.is_relative_to((ROOT / ".runtime").resolve()) and
            (sys.platform != "win32" or run.drive.upper() == "D:"), "Run directory must be under checkout .runtime on D:")
    require(not run.exists(), "Run directory already exists")
    content = report_path.read_bytes()
    before = validator(strict_loads(content.decode("utf-8")))
    run.mkdir(parents=True)
    archived_input = run / "input-report.json"
    archived_input.write_bytes(content)
    store = run / "store"
    template_id = kb.add(store, template_path, "template://jlceda/" + namespace + "/v1", kind="pipeline-run")
    report_id = kb.add(store, archived_input, "run://jlceda/" + namespace + "/" + kb.file_digest(archived_input),
                       kind="pipeline-run", derived_from=template_id)
    eb.build_index(store)
    before_units = eb.evaluation_snapshot(store)
    require(not before_units["units"], "Diagnostic report/template must not enter searchable evidence")
    backup = eb.backup(store, run / "backup.zip")
    restored = run / "restored"
    eb.restore(run / "backup.zip", restored)
    eb.build_index(restored)
    records = {r["record_id"]: r for r in kb.read_records(restored)}
    record = records[report_id]
    restored_bytes = (restored / "objects" / record["sha256"][:2] / record["sha256"]).read_bytes()
    require(restored_bytes == content, "Diagnostic bytes changed after restore")
    require(records[report_id]["derived_from"] == template_id, "Template provenance lost")
    after = validator(strict_loads(restored_bytes.decode("utf-8")))
    require(before == after, "Observation state changed after restore")
    require(not eb.evaluation_snapshot(restored)["units"], "Restored diagnostics entered evidence search")
    original_doctor, restored_doctor = eb.doctor(store), eb.doctor(restored)
    require(original_doctor["ok"] and restored_doctor["ok"], "Doctor failed")
    summary = {"scope": "Diagnostic JSON archive and restore; not host or engineering acceptance",
               "report_state": before["state"], "template_record_id": template_id, "report_record_id": report_id,
               "source_bytes_equal": True, "state_preserved": True, "search_units": 0,
               "backup_files": backup["files"], "original_doctor_ok": True, "restored_doctor_ok": True}
    (run / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--run-dir", required=True, type=Path)
    args = parser.parse_args()
    summary = archive_roundtrip(args.report, args.run_dir, validate_report,
                                ROOT / "knowledge/config/jlceda-project-tree-template-v1.json", "project-tree")
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
