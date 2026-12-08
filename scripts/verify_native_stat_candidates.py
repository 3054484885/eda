"""Private CLI recovery protocol for optional native statistic proposals.

No licensed input or runtime output is automatically published. This verifies
provenance/reconstruction and isolation, not recognition accuracy.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
import kb
import native_stat_candidates as candidates


def require(condition, message):
    if not condition:
        raise ValueError(message)


def authority(root):
    return {str(p.relative_to(root)).replace("\\", "/"): kb.file_digest(p)
            for folder in ("objects", "records") for p in sorted((root / folder).rglob("*")) if p.is_file()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--structure-id", required=True)
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    source, run = candidates.project_path(args.source_root), candidates.project_path(args.run_dir)
    require(not run.exists() and not run.is_relative_to(source) and not source.is_relative_to(run),
            "New run directory outside source store required")
    run.mkdir(parents=True)
    checkout = Path(__file__).resolve().parents[1]
    commands = []
    before_source = authority(source)

    def cli(script, root, *arguments):
        command = [sys.executable, str(checkout / "scripts" / script), "--root", str(root), *map(str, arguments)]
        result = subprocess.run(command, cwd=checkout, capture_output=True)
        number = len(commands) + 1
        prefix = run / f"command-{number:02d}"
        prefix.with_suffix(".stdout").write_bytes(result.stdout)
        prefix.with_suffix(".stderr").write_bytes(result.stderr)
        item = {"number": number, "command": command, "returncode": result.returncode,
                "stdout_sha256": kb.digest(result.stdout), "stderr_sha256": kb.digest(result.stderr)}
        commands.append(item)
        (run / "commands.json").write_bytes(eb.encode(commands))
        require(result.returncode == 0, f"CLI failed: command {number}")
        value = json.loads(result.stdout)
        require(value.get("ok", True), f"CLI reported failure: command {number}")
        return value

    cli("evidence_base.py", source, "backup", run / "seed.zip")
    store, restored = run / "knowledge", run / "restored"
    cli("evidence_base.py", source, "restore", run / "seed.zip", store)
    cli("evidence_base.py", store, "index")
    cli("evidence_base.py", store, "evaluation-snapshot", "--output", run / "before.json")
    result = cli("native_stat_candidates.py", store, "propose", args.structure_id, "--output", run / "proposal.json")
    shown = cli("native_stat_candidates.py", store, "show", result["run_record_id"])
    require(shown["reconstructed"], "Report was not reconstructed")
    require(eb.encode(shown["report"]) == (run / "proposal.json").read_bytes(), "Export/reconstruction mismatch")
    cli("evidence_base.py", store, "index")
    cli("evidence_base.py", store, "evaluation-snapshot", "--output", run / "after.json")
    cli("evidence_base.py", store, "doctor")
    cli("evidence_base.py", store, "backup", run / "proposal-backup.zip")
    cli("evidence_base.py", store, "restore", run / "proposal-backup.zip", restored)
    cli("evidence_base.py", restored, "index")
    replayed = cli("native_stat_candidates.py", restored, "show", result["run_record_id"])
    require(replayed == shown, "Restored reconstruction differs")
    cli("evidence_base.py", restored, "evaluation-snapshot", "--output", run / "restored.json")
    cli("evidence_base.py", restored, "doctor")
    frozen = [eb.read_json(run / name) for name in ("before.json", "after.json", "restored.json")]
    require(frozen[0] == frozen[1] == frozen[2], "Proposal polluted retrieval content or configuration")
    target = next(((t, r) for t in shown["report"]["tables"] for r in t["geometry"]["rows"]
                   if any(label != "UNIT" and c["state"] == "candidate" for label, c in r["columns"].items())), None)
    require(target is not None, "Need a real candidate row to verify its original table locator")
    target_table, target_row = target
    unit = next((u for u in frozen[0]["units"] if u["record_id"] == args.structure_id and u["kind"] == "table"
                 and u["locator"]["page"] == target_table["page"]
                 and u["locator"]["block_id"] == target_table["geometry"]["table_id"]
                 and target_row["row_index"] in u["locator"].get("row_indices", [])), None)
    require(unit is not None, "Candidate row has no matching original searchable table unit")
    resolved = cli("evidence_base.py", restored, "resolve", unit["chunk_id"])
    require(resolved["evidence"] == unit, "Resolved original table evidence differs from frozen unit")
    (run / "resolved.json").write_bytes(eb.encode(resolved))
    expected, observed = authority(store), authority(restored)
    require(expected == observed, "Restored authority bytes differ")
    require(before_source == authority(source), "Original private source store was mutated")
    summary = {"schema_version": 1, "status": "passed", "cli_count": len(commands),
               "protocol_sha256": kb.file_digest(Path(__file__)),
               "counts": shown["report"]["counts"], "semantic_fields_created": 0,
               "source_authority_unchanged": True, "restored_authority_equal": True,
               "retrieval_unchanged": True, "retrieval_units": len(frozen[0]["units"]),
               "authority_files": len(expected), "records": len(list((store / "records").glob("*.json"))),
               "report_sha256": result["report_sha256"], "run_record_id": result["run_record_id"],
               "resolved_source_chunk_id": unit["chunk_id"], "resolved_page": target_table["page"],
               "resolved_table_id": target_table["geometry"]["table_id"], "resolved_row": target_row["row_index"],
               "source_record_id": shown["report"]["source_record_id"],
               "source_sha256": shown["report"]["source_sha256"],
               "structure_record_id": args.structure_id,
               "implementation": shown["report"]["implementation"],
               "scope": "Previously observed native PDF; no model/accuracy/engineering qualification"}
    (run / "summary.json").write_bytes(eb.encode(summary))
    print(json.dumps(summary, ensure_ascii=True))


if __name__ == "__main__":
    main()
