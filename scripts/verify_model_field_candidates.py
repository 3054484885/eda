"""Preserved synthetic receiver/index/restore evidence; no model accuracy claim."""
import argparse
import copy
from pathlib import Path

import evidence_base as eb
import kb
import model_field_candidates as mf
import structure_chunks as sc
from verify_field_semantics import create_case


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--quotes", action="store_true", help="Exercise exact quote response through the same receiver")
    args = parser.parse_args()
    run = args.run_dir.resolve()
    checkout = Path(__file__).resolve().parents[1]
    if not run.is_relative_to(checkout / ".runtime") or run.exists():
        parser.error("Use a new directory inside this checkout .runtime")
    if __import__("sys").platform == "win32" and run.drive.upper() != "D:":
        parser.error("Run directory must be on D:")
    run.mkdir(parents=True)
    root = run / "store"
    seed, doc, _ = create_case(root, run)
    table = doc["pages"][0]["tables"][0]
    text = sc.block_text(table)
    start = text.index("3.6")
    task = dict(kind="model-field-task", schema_version=1, structure_record_id=seed["structure_record_id"],
                source_sha256=seed["source_sha256"], fields=[
                    dict(id="maximum", field="supply_voltage_maximum", category="recommended", value_kind="decimal", unit="V", pin=None),
                    dict(id="missing", field="efficiency_typical", category="typical", value_kind="decimal", unit="%", pin=None)])
    response = dict(kind="model-field-response", schema_version=1, task_sha256=eb.identity(task), fields=[
        dict(id="maximum", state="known", value="3.6", reason="Synthetic literal candidate", evidence=dict(
            page=1, block_id=table["id"], start=0, end=len(text), value_start=start, value_end=start+3)),
        dict(id="missing", state="unknown", value=None, evidence=None, reason="Not extracted")])
    if args.quotes:
        response["kind"] = "model-field-quotes"
        response["fields"][0]["evidence"] = dict(page=1, block_id=table["id"], quote=sc.rows_text([table["rows"][1]]))
    (run / "task.json").write_bytes(eb.encode(task))
    (run / "response.json").write_bytes(eb.encode(response))
    failures = []
    for name, mutate in [
        ("missing-field", lambda r: r["fields"].pop()),
        ("duplicate-field", lambda r: r["fields"].append(copy.deepcopy(r["fields"][0]))),
        ("wrong-source", lambda r: r["fields"][0]["evidence"].update(quote="fabricated source") if args.quotes else r["fields"][0]["evidence"].update(value_start=0)),
        ("unknown-with-value", lambda r: r["fields"][1].update(value="0")),
    ]:
        wrong = copy.deepcopy(response); mutate(wrong)
        before = sorted((r["record_id"], r["sha256"]) for r in kb.read_records(root))
        try:
            mf.receive(root, task, wrong)
        except Exception as exc:
            failures.append(dict(case=name, rejected=True, error=type(exc).__name__, message=str(exc)))
        else:
            raise AssertionError("Invalid candidate accepted: " + name)
        assert before == sorted((r["record_id"], r["sha256"]) for r in kb.read_records(root))
    accepted = mf.receive(root, task, response)
    eb.build_index(root)
    rows = eb.fields(root, {"field": "supply_voltage_maximum"})["results"]
    assert len(rows) == 1 and rows[0]["field"]["assessment"] == "extracted"
    resolved = eb.resolve(root, rows[0]["chunk_id"])
    assert resolved["evidence"]["field"]["value"] == "3.6"
    assert eb.fields(root, {"field": "efficiency_typical"})["results"][0]["field"]["value_state"] == "unknown"
    assert not any(u["record_id"] == accepted["run_record_id"] for u in eb.evaluation_snapshot(root)["units"])
    eb.backup(root, run / "backup.zip")
    restored = run / "restored"
    eb.restore(run / "backup.zip", restored)
    for record in kb.read_records(root):
        old, old_obj = eb.load_record(root, record["record_id"])
        new, new_obj = eb.load_record(restored, record["record_id"])
        assert old == new and old_obj.read_bytes() == new_obj.read_bytes()
    eb.build_index(restored)
    assert eb.fields(restored, {"field": "supply_voltage_maximum"}) == eb.fields(root, {"field": "supply_voltage_maximum"})
    assert mf.prepare(root, task, response) == mf.prepare(restored, task, response)
    assert eb.doctor(root)["ok"] and eb.doctor(restored)["ok"]
    summary = dict(schema_version=1, scope="synthetic-receiver-integration-not-AI-accuracy", response_kind=response["kind"], accepted=accepted,
                   failures=failures, rejected_records_unchanged=True, restored_records=len(kb.read_records(restored)),
                   source_bytes_equal=True, replay_equal=True, fields_equal=True, diagnostic_search_excluded=True,
                   doctor_ok=True, engineering_verified=False)
    (run / "summary.json").write_bytes(eb.encode(summary))
    print(eb.encode(summary).decode("utf-8"))


if __name__ == "__main__":
    main()
