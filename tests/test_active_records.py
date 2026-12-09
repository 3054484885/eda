"""Record visibility must stay exact when loop-invariant work is removed."""
import copy
from pathlib import Path
import random
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb


def record(ident, *, kind="document", parent=None, uri=None, supersedes=None, date="2026-12-09"):
    return {"record_id": ident, "source_uri": uri or "test://" + ident, "kind": kind,
            "derived_from": parent, "supersedes": supersedes or [], "ingested_at": date}


class ActiveRecordsTests(unittest.TestCase):
    def test_evaluation_closure_is_computed_once_for_nonempty_inventory(self):
        rows = [record(str(i)) for i in range(100)]
        with patch.object(kb, "evaluation_record_ids", wraps=kb.evaluation_record_ids) as closure:
            self.assertEqual(eb.active_records(rows), rows)
            self.assertEqual(closure.call_count, 1)

    def test_all_evaluation_kinds_and_deep_descendants_stay_hidden(self):
        for kind in ["retrieval-qrels", "retrieval-evaluation", "evaluation-report", "corpus-manifest"]:
            rows = [record("label", kind=kind), record("child", parent="label"),
                    record("grandchild", parent="child"), record("public")]
            for seed in range(10):
                random.Random(seed).shuffle(rows)
                with self.subTest(kind=kind, seed=seed):
                    self.assertEqual([r["record_id"] for r in eb.active_records(rows)], ["public"])

    def test_revision_and_explicit_supersession_hide_old_descendants(self):
        rows = [record("old", uri="test://same", date="2026-12-08"),
                record("new", uri="test://same"), record("stale", parent="old"),
                record("current", parent="new"), record("alias"),
                record("replacement", supersedes=["alias"]), record("alias-child", parent="alias")]
        for seed in range(10):
            random.Random(seed).shuffle(rows)
            self.assertEqual([r["record_id"] for r in eb.active_records(rows)],
                             [r["record_id"] for r in rows if r["record_id"] in {"new", "current", "replacement"}])

    def test_missing_parent_and_cycles_are_still_failures(self):
        for rows, message in [([record("a", parent="missing")], "Missing derivation parent"),
                              ([record("a", parent="b"), record("b", parent="a")], "Derivation cycle")]:
            with self.subTest(rows=rows), self.assertRaisesRegex(ValueError, message):
                eb.active_records(rows)

    def test_inputs_are_not_mutated_and_each_call_recomputes(self):
        rows = [record("a"), record("b", parent="a")]
        frozen = copy.deepcopy(rows)
        self.assertEqual(eb.active_records(rows), rows)
        self.assertEqual(rows, frozen)
        rows[0]["kind"] = "evaluation-report"
        self.assertEqual(eb.active_records(rows), [])
        rows[0]["kind"] = "document"
        self.assertEqual(eb.active_records(rows), rows)

    def test_empty_inventory_remains_empty(self):
        self.assertEqual(eb.active_records([]), [])


if __name__ == "__main__":
    unittest.main()
