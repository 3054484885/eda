"""Synthetic native PDF -> pin proposals -> fields -> retrieval -> restore evidence."""
import argparse
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
import kb
import pin_candidates as pc


def create_case(root, directory):
    import pymupdf as fitz
    path = directory / "pin-table.pdf"
    with fitz.open() as pdf:
        page = pdf.new_page(width=600, height=800)
        page.insert_text((30, 50), "Synthetic QFN pin description; review package applicability")
        xs, ys = [30, 130, 250, 560], [100, 130, 160, 190, 220]
        for x in xs:
            page.draw_line((x, ys[0]), (x, ys[-1]))
        for y in ys:
            page.draw_line((xs[0], y), (xs[-1], y))
        rows = [["Pin number", "Pin name", "Description"], ["01", "VIN", "Input supply"],
                ["A1", "GND", "Ground"], ["3", "NC", "Reserved; read source before use"]]
        for i, row in enumerate(rows):
            for x, value in zip([36, 136, 256], row):
                page.insert_text((x, 120 + i * 30), value, fontsize=9)
        pdf.save(path)
    source = kb.add(root, path, "test://pin-table/synthetic", kind="datasheet", metadata={
        "manufacturer": "Synthetic", "mpn": "TEST-PIN", "package": "QFN-test", "revision": "A"})
    parsed = eb.parse_pdf(root, source)
    document, _ = eb.load_structure(root, parsed["structure_record_id"])
    return parsed["structure_record_id"], document, source


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    checkout, run = Path(__file__).resolve().parents[1], args.run_dir.resolve()
    if not run.is_relative_to(checkout / ".runtime") or (sys.platform == "win32" and run.drive.upper() != "D:"):
        parser.error("Run directory must be in project .runtime on D:")
    run.mkdir(parents=True, exist_ok=False)
    root = run / "store"
    sid, _, _ = create_case(root, run)
    steps = []
    def cli(store, *arguments):
        result = subprocess.run([sys.executable, str(checkout / "scripts/evidence_base.py"),
                                 "--root", str(store), *map(str, arguments)], capture_output=True, encoding="utf-8")
        (run / f"{len(steps):02}-{arguments[0]}.stdout.json").write_text(result.stdout, encoding="utf-8")
        (run / f"{len(steps):02}-{arguments[0]}.stderr.txt").write_text(result.stderr, encoding="utf-8")
        if result.returncode:
            raise RuntimeError(f"{arguments[0]} failed: {result.stdout} {result.stderr}")
        value = kb.read_json_from_bytes(result.stdout.encode("utf-8"))
        steps.append({"operation": arguments[0], "exit_code": result.returncode})
        return value
    output, report = run / "fields.json", run / "proposal-report.json"
    proposal = cli(root, "propose-pins", sid, "--output", output, "--report", report, "--requested-pin", "99")
    payload = eb.read_json(output)
    assert proposal["counts"] == {"known": 3, "unknown": 1, "tables": 1}
    assert [(f["entity"]["pin"], f["value"], f["value_state"]) for f in payload["fields"]] == [
        ("01", "VIN", "known"), ("A1", "GND", "known"), ("3", "NC", "known"), ("99", None, "unknown")]
    imported = cli(root, "import-assertions", output)
    cli(root, "index")
    before = cli(root, "fields", "--filter", "field=pin_name")
    assert len(before["results"]) == 4
    for row in before["results"]:
        cli(root, "resolve", row["chunk_id"])
    assert cli(root, "doctor")["ok"]
    assert all(r["semantic_check"]["state"] in {"requires-review", "unknown"} for r in imported["semantic_checks"])
    records = {p.name: p.read_bytes() for p in (root / "records").glob("*.json")}
    cli(root, "backup", run / "backup.zip")
    restored = run / "restored"
    cli(root, "restore", run / "backup.zip", restored)
    cli(restored, "index")
    after = cli(restored, "fields", "--filter", "field=pin_name")
    assert before == after
    assert records == {p.name: p.read_bytes() for p in (restored / "records").glob("*.json")}
    assert cli(restored, "doctor")["ok"]
    rerun, _ = pc.propose(restored, sid, ["99"])
    assert eb.encode(rerun) == eb.encode(payload)
    summary = {"schema_version": 1, "experiment": "EDA-R29 synthetic native pin table CLI and restore",
               "source_type": "synthetic PDF; not a real manufacturer datasheet or independent labels",
               "counts": proposal["counts"], "cli_steps": steps, "payload_sha256": eb.identity(payload),
               "restored_results_equal": before == after, "restored_record_bytes_equal": True,
               "restored_proposal_equal": True, "doctor_both_ok": True,
               "limits": pc.LIMITATIONS}
    (run / "summary.json").write_bytes(eb.encode(summary))
    print(eb.encode(summary).decode("utf-8"))


if __name__ == "__main__":
    main()
