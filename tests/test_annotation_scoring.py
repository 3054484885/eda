import importlib.util
import json
from pathlib import Path
import unittest
from jsonschema import Draft202012Validator

SPEC = importlib.util.spec_from_file_location(
    "score_annotation", Path(__file__).resolve().parents[1] / "scripts/score_annotation.py")
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class AnnotationScoringTests(unittest.TestCase):
    def setUp(self):
        self.gold = {
            "facts": [{"key": "supply", "value": "1.8 to 3.3", "unit": "V"},
                      {"key": "cap", "value": 100, "unit": "nF"}],
            "pins": [{"number": "1", "name": "VDD", "function": "Supply", "electrical_type": "power"},
                     {"number": "2", "name": "SCL", "function": "Clock"}],
            "pin_pad_mappings": [{"symbol_pin": "1", "footprint_pad": "1"},
                                 {"symbol_pin": "2", "footprint_pad": "2"}],
            "reference_circuits": [{"nets": [
                {"name": "VDD", "pins": [{"refdes": "U1", "pin": "1"}, {"refdes": "C1", "pin": "1"}]},
                {"name": "GND", "pins": [{"refdes": "U1", "pin": "2"}, {"refdes": "C1", "pin": "2"}]},
            ]}],
        }

    def test_perfect_prediction_scores_all_domains(self):
        result = module.score_records(self.gold, self.gold)
        self.assertEqual(result["facts"]["exact"]["f1"], 1.0)
        self.assertEqual(result["pins"]["exact"]["recall"], 1.0)
        self.assertEqual(result["pin_pad_mappings"]["exact_pairs"]["precision"], 1.0)
        self.assertEqual(result["reference_circuit_nets"]["exact_groups"]["f1"], 1.0)
        self.assertEqual(result["reference_circuit_nets"]["pin_connectivity_pairs"]["f1"], 1.0)

    def test_split_net_is_counted_as_missing_connectivity(self):
        prediction = {**self.gold, "reference_circuits": [{"nets": [
            {"name": "A", "pins": [{"refdes": "U1", "pin": "1"}]},
            {"name": "B", "pins": [{"refdes": "C1", "pin": "1"}]},
            self.gold["reference_circuits"][0]["nets"][1],
        ]}]}
        result = module.score_records(self.gold, prediction)
        self.assertEqual(result["reference_circuit_nets"]["pin_connectivity_pairs"]["recall"], 0.5)
        self.assertEqual(result["reference_circuit_nets"]["exact_groups"]["recall"], 0.5)

    def test_extra_fact_and_duplicate_pin_are_reported(self):
        prediction = {**self.gold,
                      "facts": self.gold["facts"] + [{"key": "unknown", "value": "x", "unit": "",
                                                        "evidence": {"page": 1}}],
                      "pins": self.gold["pins"] + [self.gold["pins"][0]]}
        result = module.score_records(self.gold, prediction)
        self.assertAlmostEqual(result["facts"]["exact"]["precision"], 2 / 3, places=4)
        self.assertTrue(any("duplicate predicted pin" in x for x in result["issues"]))
        self.assertEqual(result["facts"]["unexpected_keys"], ["unknown"])
        self.assertEqual(result["evidence_page_coverage"]["with_page"], 0)

    def test_prediction_contract_rejects_missing_domains(self):
        schema = json.loads((Path(__file__).resolve().parents[1] /
                             "knowledge/schemas/annotation-prediction.schema.json").read_text(encoding="utf-8"))
        errors = list(Draft202012Validator(schema).iter_errors({"facts": []}))
        self.assertTrue(any("pins" in error.message for error in errors))


if __name__ == "__main__":
    unittest.main()
