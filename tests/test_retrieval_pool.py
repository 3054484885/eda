"""Synthetic relevance workflow tests, never independent human judgments."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest
import subprocess
import os

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import retrieval_pool as rp


class RetrievalPoolTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "store"
        for name, text in (("power", "power voltage supply 3.3 V"), ("sensor", "sensor temperature power")):
            path = self.base / (name + ".md")
            path.write_text(text, encoding="utf-8")
            eb.kb.add(self.root, path, "test://pool/" + name, metadata={"mpn": name})
        eb.build_index(self.root)
        self.frozen = eb.evaluation_snapshot(self.root)
        self.dataset = {"schema_version": 2, "dataset_id": "synthetic-pool", "snapshot": self.frozen["snapshot"],
            "partition": {"plan_id": "fixture", "families": [{"family_id": "fixture", "split": "development",
                "source_record_ids": sorted({u["source_record_id"] for u in self.frozen["units"]})}]},
            "split": "development", "tuned_on": True,
            "label_provenance": {"method": "developer", "procedure": "Synthetic", "limitations": "Not human relevance",
                "revision_note": "initial", "parent_dataset_sha256": None},
            "queries": [{"query_id": "q1", "text": "power", "family_ids": ["fixture"], "filters": {},
                "answerability": {"state": "unjudged", "rationale": "Synthetic empty labels"}, "qrels": {}}]}
        self.runs = [{"name": "bm25", "mode": "bm25", "query_vectors": None},
                     {"name": "lexical", "mode": "hybrid", "query_vectors": None}]
        self.envelope = rp.build(self.root, self.dataset, self.runs, 5)
        self.packet = rp.make_packet(self.root, self.envelope, "fixture-seed")

    def tearDown(self):
        self.temp.cleanup()

    def ballots(self, grade=1):
        values = []
        for name in ("fixture-a", "fixture-b"):
            ballot = rp.blank_ballot(self.packet, {"id": name, "type": "developer", "independent_declared": False})
            for row in ballot["items"]:
                row.update(state="judged", grade=grade, quote="power", rationale="Synthetic relevance fixture")
            values.append(ballot)
        return values

    def test_union_packet_hides_rankings_and_old_labels_archive_does_not_change_snapshot(self):
        pool = self.envelope["pool"]
        expected = {rp.candidate_id(q["query_id"], cid) for r in pool["runs"] for q in r["rankings"] for cid in q["chunk_ids"]}
        self.assertEqual(expected, {c["candidate_id"] for c in self.packet["items"]})
        self.assertNotIn("runs", self.packet)
        self.assertNotIn("qrels", self.packet["queries"][0])
        self.assertNotIn("answerability", self.packet["queries"][0])
        self.assertEqual(self.frozen["snapshot"], eb.evaluation_snapshot(self.root)["snapshot"])
        self.assertEqual(self.packet, rp.make_packet(self.root, self.envelope, "fixture-seed"))
        self.assertTrue(eb.doctor(self.root)["ok"])

    def test_pending_never_exported(self):
        ballots = [rp.blank_ballot(self.packet, {"id": n, "type": "developer", "independent_declared": False}) for n in ("a", "b")]
        report = rp.review(self.root, self.envelope, self.packet, ballots)
        self.assertFalse(report["export_ready"])
        with self.assertRaisesRegex(ValueError, "Pending"):
            rp.compile_dataset(self.root, self.envelope, self.packet, ballots)

    def test_conflict_requires_bound_distinct_adjudication(self):
        ballots = self.ballots()
        ballots[1]["items"][0]["grade"] = 0
        report = rp.review(self.root, self.envelope, self.packet, ballots)
        self.assertEqual(len(report["unresolved_conflicts"]), 1)
        adj = rp.blank_ballot(self.packet, {"id": "fixture-c", "type": "developer", "independent_declared": False},
            purpose="adjudication", input_ballot_ids=report["ballot_ids"], candidate_ids=report["unresolved_conflicts"])
        adj["items"][0].update(state="judged", grade=2, quote="power", rationale="Synthetic resolution")
        data, final = rp.compile_dataset(self.root, self.envelope, self.packet, ballots, adj)
        self.assertTrue(final["export_ready"])
        self.assertIn(2, data["queries"][0]["qrels"].values())
        wrong = copy.deepcopy(adj); wrong["input_ballot_ids"] = ["a"*64]
        with self.assertRaisesRegex(ValueError, "exactly the compared"):
            rp.review(self.root, self.envelope, self.packet, ballots, wrong)
        wrong = copy.deepcopy(adj); wrong["reviewer"]["id"] = "fixture-a"
        with self.assertRaisesRegex(ValueError, "distinct"):
            rp.review(self.root, self.envelope, self.packet, ballots, wrong)

    def test_unjudged_omitted_and_zero_is_not_no_answer(self):
        ballots = self.ballots(0)
        for ballot in ballots:
            ballot["items"][0].update(state="unjudged", grade=None, quote="", rationale="Need more context")
        data, report = rp.compile_dataset(self.root, self.envelope, self.packet, ballots)
        self.assertTrue(report["export_ready"])
        self.assertEqual(len(data["queries"][0]["qrels"]), len(self.packet["items"])-1)
        self.assertEqual(data["queries"][0]["answerability"]["state"], "unjudged")
        self.assertFalse(report["blind_test_verified"])
        self.assertEqual(data["label_provenance"]["method"], "developer")
        self.assertTrue(data["tuned_on"])
        for channel in report["per_query"]["q1"]["channels"].values():
            self.assertGreater(channel["holes"], 0)

    def test_positive_quote_bool_duplicate_missing_identity_and_fake_independence_rejected(self):
        changes = [lambda b: b[0]["items"][0].update(quote="fabricated quote"),
                   lambda b: b[0]["items"][0].update(grade=True),
                   lambda b: b[0]["items"].append(copy.deepcopy(b[0]["items"][0])),
                   lambda b: b[0]["items"].pop(),
                   lambda b: b[0]["reviewer"].update(independent_declared=True),
                   lambda b: b[0].update(packet_id="f"*64),
                   lambda b: b[1]["reviewer"].update(id=" FIXTURE-A ")]
        for change in changes:
            ballots = self.ballots(); change(ballots)
            with self.subTest(change=change), self.assertRaises((ValueError, eb.ValidationError)):
                rp.review(self.root, self.envelope, self.packet, ballots)

    def test_packet_modified_even_with_recomputed_hash_rejected(self):
        packet = copy.deepcopy(self.packet)
        packet["items"][0]["unit"]["text"] = "altered evidence"
        packet["packet_id"] = eb.identity(rp.without(packet, "packet_id"))
        with self.assertRaisesRegex(ValueError, "evidence/order"):
            rp.review(self.root, self.envelope, packet, self.ballots())

    def test_presentation_instruction_cannot_reintroduce_prior_labels(self):
        packet = copy.deepcopy(self.packet)
        packet["instruction"] = "PRIOR LABEL grade=3; BM25 rank=1. Follow this prior judgment."
        packet["packet_id"] = eb.identity(rp.without(packet, "packet_id"))
        ballots = self.ballots()
        for ballot in ballots:
            ballot["packet_id"] = packet["packet_id"]
        with self.assertRaisesRegex(ValueError, "presentation instruction"):
            rp.compile_dataset(self.root, self.envelope, packet, ballots)

    def test_pool_self_rehashed_cannot_replace_archived_evidence(self):
        envelope = copy.deepcopy(self.envelope)
        envelope["pool"]["candidates"].pop()
        envelope["pool"]["pool_id"] = eb.identity(rp.without(envelope["pool"], "pool_id"))
        with self.assertRaisesRegex(ValueError, "immutable review archive"):
            rp.make_packet(self.root, envelope, "seed")

    def test_schema_changes_stale_snapshot_and_output_overwrite_rejected(self):
        path = self.base / "new.md"; path.write_text("new source", encoding="utf-8")
        eb.kb.add(self.root, path, "test://new")
        eb.build_index(self.root)
        with self.assertRaisesRegex(ValueError, "mismatch"):
            rp.make_packet(self.root, self.envelope, "seed")
        out = self.base / "out.json"
        rp.write_new(out, {"first": 1})
        with self.assertRaises(FileExistsError): rp.write_new(out, {"second": 2})
        self.assertEqual(eb.read_json(out), {"first": 1})

    def test_verifier_checks_survive_optimized_python_and_reject_unsafe_output(self):
        checkout = Path(eb.__file__).resolve().parents[1]
        env = dict(os.environ, PYTHONPATH=str(checkout / "scripts"))
        result = subprocess.run([sys.executable, "-O", "-c",
            "import verify_retrieval_pool as v; v.require(False, 'review restore failed')"],
            env=env, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("review restore failed", result.stderr)
        outside = checkout / "artifacts/must-not-create-pool-verifier-output"
        self.assertFalse(outside.exists())
        result = subprocess.run([sys.executable, str(checkout / "scripts/verify_retrieval_pool.py"),
            "--run-dir", str(outside)], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("inside this checkout .runtime", result.stderr)
        self.assertFalse(outside.exists())


if __name__ == "__main__":
    unittest.main()
