"""Evaluation snapshot, label isolation and honest answerability failure tests."""
import copy
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
import retrieval_evaluation as reval
from jsonschema.exceptions import ValidationError


class RetrievalEvaluationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "store"
        kb.initialize(self.root)
        self.sources = []
        for name, text in [("power", "power voltage regulator supply"), ("sensor", "temperature sensor monitor")]:
            path = self.base / (name + ".md")
            path.write_text(text, encoding="utf-8")
            self.sources.append(kb.add(self.root, path, "test://t04/" + name, metadata={"mpn": name}))
        eb.build_index(self.root)
        self.frozen = eb.evaluation_snapshot(self.root)
        self.ids = {u["source_record_id"]: u["chunk_id"] for u in self.frozen["units"]}
        self.data = {"schema_version": 2, "dataset_id": "synthetic", "snapshot": self.frozen["snapshot"],
            "partition": {"plan_id": "test-plan", "families": [
                {"family_id": "power", "split": "development", "source_record_ids": [self.sources[0]]},
                {"family_id": "sensor", "split": "heldout", "source_record_ids": [self.sources[1]]}]},
            "split": "development", "tuned_on": True,
            "label_provenance": {"method": "developer", "procedure": "Synthetic developer fixture", "limitations": "Not blind",
                "revision_note": "initial", "parent_dataset_sha256": None},
            "queries": [{"query_id": "q1", "text": "power", "family_ids": ["power"], "filters": {},
                "answerability": {"state": "answerable", "rationale": "fixture has power text"},
                "qrels": {self.ids[self.sources[0]]: 2}}]}

    def tearDown(self):
        self.temp.cleanup()

    def reject(self, data):
        with patch.object(eb, "search", side_effect=AssertionError("must validate before retrieval")):
            with self.assertRaises((ValueError, ValidationError)):
                eb.evaluate(self.root, data)

    def test_all_snapshot_dimensions_reject_before_search_and_legacy_refused(self):
        for key in reval.SNAPSHOT_KEYS:
            data = copy.deepcopy(self.data)
            data["snapshot"][key] = "0" * 64
            self.reject(data)
        self.reject({"dataset_id": "old", "corpus_id": self.frozen["snapshot"]["corpus_id"], "queries": []})

    def test_invalid_labels_shapes_and_duplicate_json_keys(self):
        for grade in (True, -1, 4, 1.5, float("nan")):
            data = copy.deepcopy(self.data)
            data["queries"][0]["qrels"][self.ids[self.sources[0]]] = grade
            self.reject(data)
        path = self.base / "duplicates.json"
        path.write_text('{"schema_version":2,"schema_version":2}', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Duplicate JSON key"):
            reval.read_dataset(path)
        for value in (True, 2.0, 1):
            data = copy.deepcopy(self.data)
            data["schema_version"] = value
            self.reject(data)

    def test_partition_must_cover_sources_once_without_family_split_overlap(self):
        cases = []
        data = copy.deepcopy(self.data); data["partition"]["families"].pop(); cases.append(data)
        data = copy.deepcopy(self.data); data["partition"]["families"][1]["family_id"] = "power"; cases.append(data)
        data = copy.deepcopy(self.data); data["partition"]["families"][1]["source_record_ids"].append(self.sources[0]); cases.append(data)
        data = copy.deepcopy(self.data); data["partition"]["families"][1]["source_record_ids"] = ["0" * 64]; cases.append(data)
        data = copy.deepcopy(self.data); data["queries"][0]["family_ids"] = ["sensor"]; cases.append(data)
        for data in cases: self.reject(data)

    def test_cross_family_positive_refused_but_negative_pool_label_accepted(self):
        data = copy.deepcopy(self.data)
        data["queries"][0]["qrels"][self.ids[self.sources[1]]] = 1
        self.reject(data)
        data["queries"][0]["qrels"][self.ids[self.sources[1]]] = 0
        result = eb.evaluate(self.root, data)
        self.assertEqual(result["macro_recall_at_k"], 1)
        self.assertEqual(result["per_query"][0]["judged_labels"], 2)

    def test_filters_and_unknown_qrels_refused_before_search(self):
        data = copy.deepcopy(self.data); data["queries"][0]["filters"] = {"mpn": "sensor"}; self.reject(data)
        data = copy.deepcopy(self.data); data["queries"][0]["qrels"] = {"0" * 64: 2}; self.reject(data)

    def test_duplicate_queries_cannot_change_weighting(self):
        data = copy.deepcopy(self.data); data["queries"].append(copy.deepcopy(data["queries"][0])); self.reject(data)
        data["queries"][1]["query_id"] = "other"
        data["queries"][1]["text"] = " POWER "
        self.reject(data)

    def test_declared_no_answer_is_distinct_from_unjudged_and_not_abstention(self):
        data = copy.deepcopy(self.data)
        for qid, text, state in [("q2", "voltage", "unjudged"), ("q3", "regulator", "unanswerable")]:
            q = copy.deepcopy(data["queries"][0]); q.update(query_id=qid, text=text, qrels={})
            q["answerability"] = {"state": state, "rationale": "Synthetic declaration, not independent labeling"}
            data["queries"].append(q)
        result = eb.evaluate(self.root, data)
        self.assertEqual(result["relevant_queries"], 1)
        self.assertEqual(result["unjudged_queries"], 1)
        self.assertEqual(result["no_answer_queries"], 1)
        self.assertEqual(result["macro_recall_at_k"], 1)
        self.assertAlmostEqual(result["macro_holes_at_k"], 2 / 3)
        self.assertIsNone(result["per_query"][1]["returned_on_no_answer"])
        self.assertTrue(result["per_query"][2]["returned_on_no_answer"])
        self.assertFalse(result["blind_test_verified"])
        self.assertEqual(result["label_authentication"], "unverified")
        for state in ("unjudged", "unanswerable"):
            bad = copy.deepcopy(self.data); bad["queries"][0]["answerability"]["state"] = state; self.reject(bad)
        bad = copy.deepcopy(self.data); bad["queries"][0]["qrels"] = {}; self.reject(bad)

    def test_unjudged_only_has_no_fake_metric_denominators(self):
        data = copy.deepcopy(self.data)
        data["queries"][0]["qrels"] = {}
        data["queries"][0]["answerability"]["state"] = "unjudged"
        result = eb.evaluate(self.root, data)
        self.assertIsNone(result["macro_recall_at_k"])
        self.assertEqual(result["no_answer_queries"], 0)

    def test_heldout_tuned_rejected_and_declared_heldout_not_certified_blind(self):
        data = copy.deepcopy(self.data)
        data["split"] = "heldout"
        data["queries"][0].update(family_ids=["sensor"], text="temperature", qrels={self.ids[self.sources[1]]: 3})
        self.reject(data)
        data["tuned_on"] = False
        report = eb.evaluate(self.root, data)
        self.assertEqual(report["split"], "heldout")
        self.assertFalse(report["blind_test_verified"])

    def test_evaluation_holds_writer_lock_for_the_complete_query_run(self):
        original = eb.search
        def during_search(*args, **kwargs):
            with self.assertRaises(TimeoutError):
                with kb.store_lock(self.root, timeout=0.05):
                    pass
            return original(*args, **kwargs)
        with patch.object(eb, "search", side_effect=during_search):
            self.assertEqual(eb.evaluate(self.root, self.data)["macro_recall_at_k"], 1)
        with kb.store_lock(self.root, timeout=0.05):
            pass

    def test_index_rebuild_freeze_and_metrics_reproduce_except_timing(self):
        before = eb.evaluate(self.root, self.data)
        eb.build_index(self.root)
        self.assertEqual(self.frozen["snapshot"], eb.evaluation_snapshot(self.root)["snapshot"])
        after = eb.evaluate(self.root, self.data)
        for result in (before, after):
            for q in result["per_query"]: q.pop("elapsed_ms")
        self.assertEqual(before, after)
        other = eb.evaluate(self.root, self.data, k=1, mode="bm25")
        self.assertNotEqual(other["evaluation_config_id"], before["evaluation_config_id"])

    def test_label_report_manifest_archives_do_not_enter_either_index_or_snapshot(self):
        path = self.base / "labels.json"
        path.write_text('{"secretlabeltoken":"privategoldlabel"}', encoding="utf-8")
        for kind in ("retrieval-qrels", "retrieval-evaluation", "evaluation-report", "corpus-manifest"):
            kb.add(self.root, path, "test://archive/" + kind, kind=kind)
        eb.build_index(self.root); kb.rebuild(self.root)
        self.assertEqual(self.frozen["snapshot"], eb.evaluation_snapshot(self.root)["snapshot"])
        self.assertEqual(eb.search(self.root, "secretlabeltoken privategoldlabel")["results"], [])
        self.assertEqual(kb.search(self.root, "secretlabeltoken privategoldlabel"), [])
        self.assertEqual(eb.evaluate(self.root, self.data)["macro_recall_at_k"], 1)

    def test_label_descendants_and_supersession_cannot_contaminate_corpus(self):
        path = self.base / "leaked-labels.json"
        path.write_text('{"labelleaktoken":"goldleaktoken"}', encoding="utf-8")
        label = kb.add(self.root, path, "test://eval-labels", kind="retrieval-qrels", supersedes=[self.sources[0]])
        child = kb.add(self.root, path, "test://derived-labels", kind="document", derived_from=label)
        kb.add(self.root, path, "test://nested-labels", kind="document", derived_from=child)
        eb.build_index(self.root); kb.rebuild(self.root)
        self.assertEqual(eb.evaluation_snapshot(self.root)["snapshot"], self.frozen["snapshot"])
        self.assertEqual(eb.search(self.root, "labelleaktoken goldleaktoken")["results"], [])
        self.assertEqual(kb.search(self.root, "labelleaktoken goldleaktoken"), [])
        self.assertTrue(eb.search(self.root, "power")["results"])

    def test_label_descendant_injected_into_cache_is_rejected_by_search_and_freeze(self):
        path = self.base / "labels.md"; text = "injectedlabeltoken goldleaktoken"
        path.write_text(text, encoding="utf-8")
        label = kb.add(self.root, path, "test://label", kind="retrieval-qrels")
        descendant = kb.add(self.root, path, "test://label-child", derived_from=label)
        record, _ = eb.load_record(self.root, descendant)
        source, _ = eb.load_record(self.root, label)
        unit = eb.make_unit(record, source, "document", text,
                            {"line_start": 1, "line_end": 1, "char_start": 0, "char_end": len(text)}, heading="")
        with closing(sqlite3.connect(self.root / "index" / eb.INDEX)) as conn, conn:
            rowid = conn.execute("INSERT INTO units(chunk_id,payload) VALUES(?,?)", (unit["chunk_id"], eb.encode(unit).decode())).lastrowid
            title = kb.tokens(" " + source["filename"])
            conn.execute("INSERT INTO lexical(rowid,title,body) VALUES(?,?,?)", (rowid, title, kb.tokens(text)))
            conn.execute("INSERT INTO character(rowid,body) VALUES(?,?)", (rowid, eb.char_terms(text)))
            units = [json.loads(r[0]) for r in conn.execute("SELECT payload FROM units ORDER BY chunk_id")]
            for key, value in {"units": len(units), "units_id": eb.identity([u["chunk_id"] for u in units]),
                               "units_content_id": eb.identity(units)}.items():
                conn.execute("UPDATE metadata SET value=? WHERE key=?", (json.dumps(value), key))
        with self.assertRaisesRegex(ValueError, "excluded or inactive"):
            eb.search(self.root, "injectedlabeltoken")
        with self.assertRaisesRegex(ValueError, "excluded or inactive"):
            eb.evaluation_snapshot(self.root)

    def test_rehashed_truncated_cache_does_not_redefine_authoritative_corpus(self):
        with closing(sqlite3.connect(self.root / "index" / eb.INDEX)) as conn, conn:
            rowid = conn.execute("SELECT MIN(rowid) FROM units").fetchone()[0]
            for table in ("units", "lexical", "character"):
                conn.execute(f"DELETE FROM {table} WHERE rowid=?", (rowid,))
            units = [json.loads(r[0]) for r in conn.execute("SELECT payload FROM units ORDER BY chunk_id")]
            for key, value in {"units": len(units), "units_id": eb.identity([u["chunk_id"] for u in units]),
                               "units_content_id": eb.identity(units)}.items():
                conn.execute("UPDATE metadata SET value=? WHERE key=?", (json.dumps(value), key))
        with self.assertRaisesRegex(ValueError, "complete authoritative units"):
            eb.evaluation_snapshot(self.root)
        self.reject(self.data)
        self.assertFalse(eb.doctor(self.root)["ok"])

    def test_search_channel_tampering_is_not_a_frozen_evaluation(self):
        for statement in ("UPDATE lexical SET body='poisoned' WHERE rowid=1",
                          "UPDATE character SET body='poisoned' WHERE rowid=1",
                          "DELETE FROM lexical WHERE rowid=1"):
            with closing(sqlite3.connect(self.root / "index" / eb.INDEX)) as conn, conn:
                conn.execute(statement)
            with self.assertRaisesRegex(ValueError, "channel"):
                eb.evaluation_snapshot(self.root)
            eb.build_index(self.root)

    def test_cached_metadata_and_unit_set_tampering_refused(self):
        with closing(sqlite3.connect(self.root / "index" / eb.INDEX)) as conn, conn:
            payload = json.loads(conn.execute("SELECT payload FROM units LIMIT 1").fetchone()[0])
            payload["metadata"]["mpn"] = "forged"
            conn.execute("UPDATE units SET payload=? WHERE chunk_id=?", (json.dumps(payload), payload["chunk_id"]))
        with self.assertRaisesRegex(ValueError, "immutable source"):
            eb.evaluation_snapshot(self.root)
        eb.build_index(self.root)
        with closing(sqlite3.connect(self.root / "index" / eb.INDEX)) as conn, conn:
            conn.execute("DELETE FROM units WHERE rowid=(SELECT MIN(rowid) FROM units)")
        with self.assertRaisesRegex(ValueError, "snapshot mismatch|channel|complete authoritative units"):
            eb.evaluation_snapshot(self.root)

    def test_config_changes_and_new_corpus_require_rebuild_relabel(self):
        with patch.object(eb, "index_configuration", return_value={"changed": True}):
            with self.assertRaisesRegex(ValueError, "configuration is stale"):
                eb.evaluation_snapshot(self.root)
        path = self.base / "new.md"; path.write_text("power new source", encoding="utf-8")
        kb.add(self.root, path, "test://new")
        with self.assertRaisesRegex(ValueError, "stale"):
            eb.evaluate(self.root, self.data)
        eb.build_index(self.root)
        self.reject(self.data)


if __name__ == "__main__":
    unittest.main()
