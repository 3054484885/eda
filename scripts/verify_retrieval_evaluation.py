"""T04 synthetic CLI verification; no real labels, models or EDA acceptance."""
import argparse
import copy
import json
from pathlib import Path
import platform
import subprocess
import sys

import evidence_base as eb
import kb


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def comparable(report):
    report = copy.deepcopy(report)
    for query in report["per_query"]:
        query.pop("elapsed_ms")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    run = args.run_dir.resolve()
    if not run.is_relative_to(checkout / ".runtime") or (sys.platform == "win32" and run.drive.upper() != "D:"):
        parser.error("Run directory must be in this checkout .runtime on D:")
    if run.exists():
        parser.error("Run directory must not exist")
    run.mkdir(parents=True)
    root = run / "store"
    steps = []
    def cli(store, *arguments, tool="evidence_base.py", expected=0):
        process = subprocess.run([sys.executable, str(checkout / "scripts" / tool), "--root", str(store),
                                  *map(str, arguments)], capture_output=True, encoding="utf-8")
        (run / (str(len(steps)) + "-stdout.json")).write_text(process.stdout, encoding="utf-8")
        (run / (str(len(steps)) + "-stderr.txt")).write_text(process.stderr, encoding="utf-8")
        require(process.returncode == expected, f"{arguments[0]} exit {process.returncode}: {process.stdout} {process.stderr}")
        steps.append({"tool": tool, "operation": str(arguments[0]), "exit_code": process.returncode, "expected_exit_code": expected})
        return json.loads(process.stdout)
    cli(root, "init", tool="kb.py")
    sources = []
    for name, text in [("power", "power voltage regulator supply"), ("sensor", "sensor temperature monitor")]:
        path = run / (name + ".md"); path.write_text(text, encoding="utf-8")
        sources.append(cli(root, "ingest", path, "--uri", "test://t04/" + name, tool="kb.py")["record_id"])
    cli(root, "index")
    cli(root, "evaluation-snapshot", "--output", run / "frozen.json")
    frozen = eb.read_json(run / "frozen.json")
    units = {unit["source_record_id"]: unit["chunk_id"] for unit in frozen["units"]}
    dataset = {"schema_version": 2, "dataset_id": "t04-synthetic", "snapshot": frozen["snapshot"],
        "partition": {"plan_id": "synthetic-families", "families": [
            {"family_id": "power", "split": "development", "source_record_ids": [sources[0]]},
            {"family_id": "sensor", "split": "heldout", "source_record_ids": [sources[1]]}]},
        "split": "development", "tuned_on": True,
        "label_provenance": {"method": "developer", "procedure": "Synthetic developer qrels only", "limitations": "Not blind or hardware accuracy",
            "revision_note": "Initial synthetic fixture", "parent_dataset_sha256": None},
        "queries": [
            {"query_id": "positive", "text": "power", "family_ids": ["power"], "filters": {},
             "answerability": {"state": "answerable", "rationale": "Literal fixture"}, "qrels": {units[sources[0]]: 2}},
            {"query_id": "unknown", "text": "voltage", "family_ids": ["power"], "filters": {},
             "answerability": {"state": "unjudged", "rationale": "No answerability judgment"}, "qrels": {}},
            {"query_id": "declared-no-answer", "text": "power regulator unknown requirement", "family_ids": ["power"], "filters": {},
             "answerability": {"state": "unanswerable", "rationale": "Synthetic negative declaration"}, "qrels": {}}]}
    path = run / "dataset-v2.json"; path.write_bytes(eb.encode(dataset))
    before = cli(root, "evaluate", path, "--output", run / "hybrid.json")
    cli(root, "evaluate", path, "--mode", "bm25", "--output", run / "bm25.json")
    require((before["relevant_queries"], before["no_answer_queries"], before["unjudged_queries"]) == (1, 1, 1), "Answerability collapsed")
    require(before["per_query"][1]["returned_on_no_answer"] is None and before["per_query"][2]["returned_on_no_answer"], "Candidate return mislabeled as abstention")
    failures = []
    for key in dataset["snapshot"]:
        wrong = copy.deepcopy(dataset); wrong["snapshot"][key] = "0" * 64; failures.append((key, wrong))
    wrong = copy.deepcopy(dataset); wrong["tuned_on"] = True; wrong["split"] = "heldout"; failures.append(("tuned-heldout", wrong))
    wrong = copy.deepcopy(dataset); wrong["queries"][0]["answerability"]["state"] = "unjudged"; failures.append(("positive-unjudged", wrong))
    wrong = copy.deepcopy(dataset); wrong["partition"]["families"][1]["source_record_ids"].append(sources[0]); failures.append(("family-overlap", wrong))
    failures.append(("legacy", {"dataset_id": "legacy", "corpus_id": dataset["snapshot"]["corpus_id"], "queries": []}))
    for name, wrong in failures:
        bad = run / (name + ".json"); bad.write_bytes(eb.encode(wrong))
        output = run / (name + "-report.json")
        cli(root, "evaluate", bad, "--output", output, expected=1)
        require(not output.exists(), "Failed evaluation wrote a success report")
    supplemented = copy.deepcopy(dataset)
    supplemented["queries"][0]["qrels"][units[sources[1]]] = 0
    supplemented["label_provenance"].update(revision_note="Added synthetic judged-negative pool result", parent_dataset_sha256=eb.identity(dataset))
    supplement_path = run / "dataset-v2-r2.json"; supplement_path.write_bytes(eb.encode(supplemented))
    extra = cli(root, "evaluate", supplement_path, "--output", run / "supplemented.json")
    require(extra["dataset_sha256"] != before["dataset_sha256"] and path.read_bytes() == eb.encode(dataset), "Supplement overwrote original labels")
    poison = run / "labels.json"; poison.write_text('{"labelsecrettoken":"goldsecrettoken"}', encoding="utf-8")
    label = cli(root, "ingest", poison, "--uri", "test://t04/qrels", "--kind", "retrieval-qrels", tool="kb.py")["record_id"]
    cli(root, "ingest", poison, "--uri", "test://t04/derived-labels", "--derived-from", label, tool="kb.py")
    cli(root, "ingest", run / "hybrid.json", "--uri", "test://t04/report", "--kind", "evaluation-report", tool="kb.py")
    cli(root, "index"); cli(root, "index", tool="kb.py")
    require(not cli(root, "search", "labelsecrettoken goldsecrettoken")["results"], "Evidence index leaked labels")
    require(not cli(root, "search", "labelsecrettoken goldsecrettoken", tool="kb.py"), "Legacy index leaked labels")
    cli(root, "evaluation-snapshot", "--output", run / "archived-frozen.json")
    require(eb.read_json(run / "archived-frozen.json")["snapshot"] == frozen["snapshot"], "Label archival changed corpus")
    after = cli(root, "evaluate", path, "--output", run / "rebuilt-report.json")
    require(comparable(before) == comparable(after), "Rebuild changed metrics or ranking")
    cli(root, "backup", run / "backup.zip")
    restored = run / "restored"
    cli(root, "restore", run / "backup.zip", restored); cli(restored, "index")
    cli(restored, "evaluation-snapshot", "--output", run / "restored-frozen.json")
    require(eb.read_json(run / "restored-frozen.json")["snapshot"] == frozen["snapshot"], "Restore changed snapshot")
    recovered = cli(restored, "evaluate", path, "--output", run / "restored-report.json")
    require(comparable(before) == comparable(recovered), "Restore changed evaluation")
    require(cli(root, "doctor")["ok"] and cli(restored, "doctor")["ok"], "Doctor failed")
    summary = {"schema_version": 1, "scope": "T04 synthetic CLI/labels/snapshot/recovery, not AI or EDA accuracy",
               "python": platform.python_version(), "evidence_version": eb.VERSION,
               "implementation_sha256": kb.file_digest(Path(eb.__file__)),
               "evaluation_sha256": kb.file_digest(checkout / "scripts/retrieval_evaluation.py"),
               "schema_sha256": kb.file_digest(checkout / "knowledge/schemas/evaluation-dataset-v2.schema.json"),
               "snapshot": frozen["snapshot"], "dataset_sha256": before["dataset_sha256"],
               "partition_sha256": before["partition_sha256"], "rejected_cases": [name for name, _ in failures],
               "label_and_descendant_isolation": True, "rebuild_and_restore_metrics_identical_except_timing": True,
               "snapshot_restore_identical": True, "both_doctors_ok": True, "steps": steps}
    (run / "summary.json").write_bytes(eb.encode(summary))
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
