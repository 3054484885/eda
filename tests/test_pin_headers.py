"""Header interpretation must not rewrite geometry, erase rows or invent pins."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import pin_headers as ph
from verify_pin_candidates import create_case


def table_fixture():
    return {"id": "synthetic-header", "bbox": [0, 0, 400, 80],
            "header": {"external": False, "bbox": [0, 0, 400, 40], "names": ["PIN(1)", "", "I/O", "DESCRIPTION"]},
            "rows": [["PIN(1)", "", "I/O", "DESCRIPTION"], ["NAME", "NO.", None, None],
                     ["VIN", "01", "I", "Input"], ["Exposed pad", "", "", "Read note"]],
            "row_cells": [[[0, 0, 100, 20], [100, 0, 150, 20], [150, 0, 200, 40], [200, 0, 400, 40]],
                          [[0, 20, 100, 40], [100, 20, 150, 40], None, None],
                          [[0, 40, 100, 60], [100, 40, 150, 60], [150, 40, 200, 60], [200, 40, 400, 60]],
                          [[0, 60, 100, 80], [100, 60, 150, 80], [150, 60, 200, 80], [200, 60, 400, 80]]]}


class HeaderTests(unittest.TestCase):
    def test_non_text_header_values_are_not_blank(self):
        for value in (123, False, {"text": "QFN"}):
            for row, col in ((0, 1), (1, 2)):
                with self.subTest(value=value, row=row, col=col):
                    t = table_fixture()
                    t["rows"][row][col] = value
                    if row == 0:
                        t["header"]["names"][col] = value
                    before = eb.encode(t)
                    self.assertEqual(ph.interpret(t), (None, "unsupported-header"))
                    self.assertEqual(eb.encode(t), before)

    def test_split_group_preserves_raw_rows_and_exact_column_roles(self):
        t = table_fixture(); before = eb.encode(t)
        value, code = ph.interpret(t)
        self.assertEqual(code, "interpreted")
        self.assertEqual(value["body_start_row"], 2)
        self.assertEqual(value["columns"][:2], [{"column": 0, "role": "pin-name", "label_row": 1},
                                               {"column": 1, "role": "pin-number", "label_row": 1}])
        self.assertEqual(before, eb.encode(t))
        self.assertEqual(t["rows"][-1][1], "")

    def test_real_spanning_group_cell_and_reversed_leaves(self):
        t = table_fixture()
        t["row_cells"][0][0][2] = 150; t["row_cells"][0][1] = None
        t["rows"][1][:2] = ["NO.", "NAME"]
        result, code = ph.interpret(t)
        self.assertEqual(code, "interpreted")
        self.assertEqual(result["columns"][0]["role"], "pin-number")

    def test_missing_external_single_row_or_unknown_group_rejected(self):
        for change in [lambda t: t.update(header=None), lambda t: t["header"].update(external=True),
                       lambda t: t.update(row_cells=None), lambda t: t["rows"][1].__setitem__(1, "QFN NO."),
                       lambda t: (t["rows"][0].__setitem__(0, "PIN(QFN)"), t["header"]["names"].__setitem__(0, "PIN(QFN)"))]:
            t=table_fixture();change(t)
            self.assertIsNone(ph.interpret(t)[0])

    def test_multi_number_aux_leaf_and_unknown_body_column_rejected(self):
        for change in [lambda t: t["rows"][1].__setitem__(2, "NO."),
                       lambda t: t["rows"][1].__setitem__(2, "QFN"),
                       lambda t: (t["rows"][0].__setitem__(2, "PACKAGE"), t["header"]["names"].__setitem__(2, "PACKAGE"))]:
            t=table_fixture();change(t)
            self.assertIsNone(ph.interpret(t)[0])

    def test_header_gap_overlap_shift_spanning_body_and_aux_geometry_rejected(self):
        changes=[lambda t: t["row_cells"][1][0].__setitem__(2, 110),
                 lambda t: t["row_cells"][0][0].__setitem__(3, 25),
                 lambda t: t["row_cells"][0][1].__setitem__(0, 101),
                 lambda t: t["row_cells"][0][2].__setitem__(0, 140),
                 lambda t: t["row_cells"][0][2].__setitem__(3, 60),
                 lambda t: t["row_cells"][2][0].__setitem__(1, 30),
                 lambda t: t["row_cells"][1].__setitem__(2, [150,20,200,40])]
        for change in changes:
            t=table_fixture();change(t)
            self.assertIsNone(ph.interpret(t)[0])

    def test_library_derivation_anchor_exclusion_index_and_doctor(self):
        with tempfile.TemporaryDirectory() as directory:
            base=Path(directory);root=base/"store"
            _,doc,source=create_case(root,base)
            t=table_fixture();doc["pages"][0]["tables"]=[t]
            sid=eb.save_artifact(root,doc,"test://two-row-structure","document-structure",source)
            result=ph.derive(root,sid)
            self.assertEqual(result["candidate_tables"],1)
            record,path=eb.load_record(root,result["record_id"])
            report=eb.read_json(path)
            self.assertEqual(report["tables"][0]["header_evidence"]["quote"],"PIN(1) |  | I/O | DESCRIPTION\nNAME | NO. |  | ")
            self.assertEqual(report["assessment"],"extracted")
            self.assertEqual(record["derived_from"],sid)
            self.assertEqual(record["kind"],"pipeline-run")
            self.assertEqual(ph.derive(root,sid)["record_id"],result["record_id"])
            eb.build_index(root)
            self.assertFalse(any(u["record_id"]==record["record_id"] for u in eb.evaluation_snapshot(root)["units"]))
            self.assertTrue(eb.doctor(root)["ok"])


if __name__ == "__main__":
    unittest.main()
