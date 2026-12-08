"""Public synthetic CLI review/restore evidence. No real people or relevance labels."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

import evidence_base as eb


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(directory):
    directory = Path(directory).resolve()
    allowed = Path(__file__).resolve().parents[1] / ".runtime"
    if not directory.is_relative_to(allowed) or (sys.platform == "win32" and directory.drive.upper() != "D:"):
        raise ValueError("Run directory must be inside this checkout .runtime on D:")
    directory.mkdir(parents=True, exist_ok=False)
    root = directory / "store"
    checkout = Path(__file__).resolve().parents[1]
    steps = []

    def cli(script, *args, expected=0):
        start = time.monotonic()
        command = [sys.executable, str(checkout / "scripts" / script), "--root", str(root), *map(str, args)]
        result = subprocess.run(command, capture_output=True, encoding="utf-8")
        row = {"script": script, "command": args[0], "expected": expected, "exit": result.returncode,
               "seconds": time.monotonic() - start, "stdout": result.stdout, "stderr": result.stderr}
        steps.append(row)
        (directory / f"step-{len(steps):03}.json").write_bytes(eb.encode(row))
        if result.returncode != expected:
            raise AssertionError(row)
        return json.loads(result.stdout)

    def save(name, value):
        path = directory / name
        with path.open("xb") as stream:
            stream.write(eb.encode(value))
        return path

    for name, text in (("power", "power voltage supply 3.3 V"), ("sensor", "power temperature sensor")):
        path = save(name + ".json", {"text": text})
        eb.kb.add(root, path, "test://pool-cli/" + name, metadata={"mpn": name})
    cli("evidence_base.py", "index")
    snapshot_path = directory / "snapshot.json"
    cli("evidence_base.py", "evaluation-snapshot", "--output", snapshot_path)
    frozen = eb.read_json(snapshot_path)
    dataset = {"schema_version": 2, "dataset_id": "synthetic-pool-cli", "snapshot": frozen["snapshot"],
        "partition": {"plan_id": "synthetic", "families": [{"family_id": "fixture", "split": "development",
            "source_record_ids": sorted({u["source_record_id"] for u in frozen["units"]})}]},
        "split": "development", "tuned_on": True,
        "label_provenance": {"method": "developer", "procedure": "Synthetic contract fixtures",
            "limitations": "No real relevance or human labels", "revision_note": "initial", "parent_dataset_sha256": None},
        "queries": [{"query_id": "q1", "text": "power", "family_ids": ["fixture"], "filters": {},
            "answerability": {"state": "unjudged", "rationale": "Synthetic pending task"}, "qrels": {}}]}
    ds = save("dataset.json", dataset)
    runs = save("runs.json", [{"name": "bm25", "mode": "bm25", "query_vectors": None},
                              {"name": "lexical", "mode": "hybrid", "query_vectors": None}])
    pool, packet = directory / "pool.json", directory / "packet.json"
    cli("retrieval_pool.py", "build", "--dataset", ds, "--runs", runs, "--output", pool)
    cli("retrieval_pool.py", "packet", "--pool", pool, "--seed", "public-fixture", "--output", packet)
    common = ["--pool", pool, "--packet", packet]
    templates, ballots = [], []
    for i, name in enumerate(("synthetic-a", "synthetic-b")):
        template = directory / f"ballot-{i}-template.json"
        cli("retrieval_pool.py", "ballot", *common, "--reviewer-id", name, "--reviewer-type", "developer", "--output", template)
        templates.append(template)
        value = eb.read_json(template)
        for j, item in enumerate(value["items"]):
            item.update(state="judged", grade=0 if i == 1 and j == 0 else 1, quote="power", rationale="Synthetic contract judgment")
        ballots.append(save(f"ballot-{i}-filled.json", value))
    pending_args = ["--review", templates[0], "--review", templates[1]]
    pending_report = directory / "pending-report.json"
    cli("retrieval_pool.py", "compare", *common, *pending_args, "--output", pending_report)
    cli("retrieval_pool.py", "compile", *common, *pending_args, "--output", directory / "must-not-exist-pending.json", expected=1)
    require(not (directory / "must-not-exist-pending.json").exists(), "Pending export created output")
    review_args = ["--review", ballots[0], "--review", ballots[1]]
    conflicts = directory / "conflicts.json"
    cli("retrieval_pool.py", "compare", *common, *review_args, "--output", conflicts)
    cli("retrieval_pool.py", "compile", *common, *review_args, "--output", directory / "must-not-exist-conflict.json", expected=1)
    require(not (directory / "must-not-exist-conflict.json").exists(), "Conflicting export created output")
    template = directory / "adjudication-template.json"
    cli("retrieval_pool.py", "ballot", *common, "--reviewer-id", "synthetic-c", "--reviewer-type", "developer",
        "--adjudicate", conflicts, "--output", template)
    value = eb.read_json(template)
    require(len(value["items"]) == 1, "Expected exactly one synthetic conflict")
    value["items"][0].update(state="unjudged", grade=None, quote="", rationale="Synthetic insufficient context")
    adjudication = save("adjudication-filled.json", value)
    reviewed = directory / "dataset-reviewed.json"
    compiled = cli("retrieval_pool.py", "compile", *common, *review_args, "--adjudication", adjudication, "--output", reviewed)
    reviewed_data = eb.read_json(reviewed)
    require(len(reviewed_data["queries"][0]["qrels"]) == len(eb.read_json(packet)["items"]) - 1, "Unjudged converted to label")
    before = cli("evidence_base.py", "evaluate", reviewed, "--mode", "bm25", "--output", directory / "evaluation-before.json")
    require(not before["blind_test_verified"], "Synthetic review marked blind")
    require(cli("evidence_base.py", "doctor")["ok"], "Original doctor failed")
    archive = directory / "backup.zip"
    cli("evidence_base.py", "backup", archive)
    restored = directory / "restored"
    cli("evidence_base.py", "restore", archive, restored)
    root = restored
    cli("evidence_base.py", "index")
    after_packet = directory / "restored-packet.json"
    cli("retrieval_pool.py", "packet", "--pool", pool, "--seed", "public-fixture", "--output", after_packet)
    require(eb.read_json(packet) == eb.read_json(after_packet), "Restored packet changed")
    require(reviewed_data == eb.read_json(eb.load_record(root, compiled["record_id"])[1]), "Restored qrels changed")
    restored_review = eb.read_json(eb.load_record(root, compiled["review_record_id"])[1])
    require(restored_review["packet"] == eb.read_json(packet), "Archived packet changed")
    require(restored_review["pool_record_id"] == eb.read_json(pool)["record_id"], "Archived pool reference changed")
    require(restored_review["ballots"] == [eb.read_json(p) for p in ballots], "Archived ballots changed")
    require(restored_review["adjudication"] == eb.read_json(adjudication), "Archived adjudication changed")
    after = cli("evidence_base.py", "evaluate", reviewed, "--mode", "bm25", "--output", directory / "evaluation-after.json")
    require(before["snapshot"] == after["snapshot"] == frozen["snapshot"], "Restored snapshot changed")
    for key in ("macro_recall_at_k", "macro_mrr_at_k", "macro_ndcg_at_k", "macro_holes_at_k", "evaluation_config_id"):
        require(before[key] == after[key], "Restored metric/config changed: " + key)
    require([r["retrieved"] for r in before["per_query"]] == [r["retrieved"] for r in after["per_query"]], "Restored rankings changed")
    require(cli("evidence_base.py", "doctor")["ok"], "Restored doctor failed")
    summary = {"schema_version": 1, "status": "completed", "steps": len(steps),
               "expected_failures": sum(r["expected"] != 0 for r in steps), "restored_packet_identical": True,
               "restored_qrels_identical": True, "restored_rankings_metrics_identical": True,
               "restored_review_inputs_identical": True,
               "pending_conflict_outputs_absent": True, "both_doctors_ok": True,
               "unjudged_adjudication_omitted": True, "blind_test_verified": False,
               "seconds": sum(r["seconds"] for r in steps), "scope": "Synthetic CLI contract/restore; no human labels or real relevance"}
    save("summary.json", summary)
    print(json.dumps(summary))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    run(parser.parse_args().run_dir)
