from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import ocr_pin_pairing as pairing
import evidence_base as eb


def item(item_id, text, x, y, width=10, height=10):
    return {"id": item_id, "text": text, "bbox": [x, y, x + width, y + height]}


class OCRPinPairingTests(unittest.TestCase):
    def test_mutual_nearest_candidates_on_both_sides(self):
        items = [item("n1", "1", 100, 20, 6), item("vin", "VIN", 80, 20),
                 item("n2", "2", 200, 40, 6), item("sw", "SW", 216, 40),
                 item("table", "SUPPLY", 30, 80)]
        found = pairing.discover(items)
        self.assertEqual([r["state"] for r in found["rows"]],
                         ["mutual-nearest-candidate"] * 2)
        self.assertEqual([(r["number"], r["nearest_name"]) for r in found["rows"]],
                         [("1", "VIN"), ("2", "SW")])
        self.assertEqual(found["counts"]["candidate_edges"], 2)
        self.assertEqual(found["design_use"], "not-authorized")

    def test_translation_and_scale_do_not_change_pair_identity(self):
        original = [item("n", "7", 40, 30, 6, 8), item("sw", "SW", 51, 30, 12, 8)]
        baseline = pairing.discover(original)
        changed = [{**deepcopy(x), "bbox": [x["bbox"][0] * 2 + 200,
                     x["bbox"][1] * 2 + 300, x["bbox"][2] * 2 + 200,
                     x["bbox"][3] * 2 + 300]} for x in original]
        transformed = pairing.discover(changed)
        self.assertEqual(baseline["rows"][0]["state"], "mutual-nearest-candidate")
        self.assertEqual(transformed["rows"][0]["state"], baseline["rows"][0]["state"])
        self.assertEqual(transformed["rows"][0]["nearest_name"], "SW")
        self.assertEqual(transformed["rows"][0]["nearest_score"], baseline["rows"][0]["nearest_score"])

    def test_equally_near_names_remain_ambiguous(self):
        items = [item("n", "1", 100, 20, 6), item("left", "VIN", 80, 20),
                 item("right", "GND", 116, 20)]
        row = pairing.discover(items)["rows"][0]
        self.assertEqual(row["state"], "ambiguous-number-neighbor")
        self.assertIsNotNone(row["nearest_name_id"])
        self.assertEqual(row["nearby_name_count"], 2)

    def test_one_name_shared_by_two_numbers_is_not_assigned_twice(self):
        items = [item("n1", "1", 80, 20, 6), item("n2", "2", 118, 20, 6),
                 item("vin", "VIN", 97, 20, 10)]
        rows = pairing.discover(items)["rows"]
        self.assertEqual([r["state"] for r in rows],
                         ["ambiguous-name-neighbor", "ambiguous-name-neighbor"])

    def test_duplicate_numbers_and_case_are_preserved_as_unresolved_scope(self):
        items = [item("one-a", "1", 40, 20, 6), item("vin", "VIN", 24, 20),
                 item("one-b", "1", 140, 20, 6), item("gnd", "GND", 124, 20),
                 item("lower", "vos", 124, 80)]
        found = pairing.discover(items)
        self.assertEqual([r["nearest_name"] for r in found["rows"]], ["VIN", "GND"])
        self.assertEqual([r["number"] for r in found["rows"]], ["1", "1"])
        self.assertEqual(found["counts"]["number_tokens"], 2)
        self.assertEqual([r["number_occurrence_count"] for r in found["rows"]], [2, 2])
        self.assertIn("duplicate package drawings", " ".join(found["limitations"]))

    def test_bad_boxes_and_numeric_budget_fail_closed_without_mutation(self):
        bad = [item("n", "1", 10, 10)]
        bad[0]["bbox"][2] = bad[0]["bbox"][0]
        with self.assertRaisesRegex(ValueError, "bounding box"):
            pairing.discover(bad)
        too_many = [item(f"n{i}", str(i % 100), i * 20, 20, 6)
                    for i in range(pairing.MAX_NUMBERS + 1)]
        with self.assertRaisesRegex(ValueError, "numeric token budget"):
            pairing.discover(too_many)
        source = [item("n", "1", 10, 10, 6), item("vin", "VIN", 0, 10)]
        before = deepcopy(source)
        pairing.discover(source)
        self.assertEqual(source, before)

    def test_duplicate_ids_and_schema_state_forgery_rejected(self):
        with self.assertRaisesRegex(ValueError, "IDs must be unique"):
            pairing.discover([item("same", "1", 10, 10), item("same", "VIN", 0, 10)])
        value = pairing.discover([item("n", "1", 10, 10), item("vin", "VIN", 0, 10)])
        value["design_use"] = "authorized"
        with self.assertRaises(Exception):
            eb.configuration_validator(pairing.SCHEMA).validate(value)


if __name__ == "__main__":
    unittest.main()
