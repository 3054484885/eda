import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import library_pin_correspondence as lpc


def asset(library, uuid):
    return {"library_uuid": library, "uuid": uuid}


class LibraryPinCorrespondenceTests(unittest.TestCase):
    def make_input(self):
        value = {
            "schema_version": 1,
            "capture": {"method": "synthetic-fixture", "host_version": "test", "captured_at": None,
                         "response_sha256": {"device": "0" * 64, "symbol": "0" * 64, "footprint": "0" * 64}},
            "expected_identity": {"manufacturer": "Synthetic", "mpn": "TEST-1", "package": "QFN-3"},
            "datasheet_pins": [{"number": "1", "state": "candidate"}, {"number": "2", "state": "candidate"}, {"number": "3", "state": "candidate"}],
            "device": {"identity": asset("L", "D"), "symbol_ref": asset("L", "S"), "footprint_ref": asset("L", "F")},
            "symbol": {"identity": asset("L", "S"), "pins": [{"number": "1"}, {"number": "2"}, {"number": "3"}]},
            "footprint": {"identity": asset("L", "F"), "pads": [{"number": "1"}, {"number": "2"}, {"number": "3"}]},
        }
        for key in ("device", "symbol", "footprint"):
            value["capture"]["response_sha256"][key] = lpc.canonical_hash(value[key])
        return value

    def test_equal_numbers_remain_candidate_only(self):
        report = lpc.build(self.make_input())
        self.assertEqual(report["state"], "number-sets-equal-candidate")
        self.assertEqual(report["number_completeness"], "candidate-only")
        self.assertEqual(len(report["number_equivalent_candidates"]), 3)
        self.assertEqual(report["design_use"], "not-authorized")

    def test_binding_conflict_and_duplicate_are_visible(self):
        value = self.make_input()
        value["device"]["footprint_ref"] = asset("L", "WRONG")
        value["footprint"]["pads"].append({"number": "1"})
        value["capture"]["response_sha256"]["device"] = lpc.canonical_hash(value["device"])
        value["capture"]["response_sha256"]["footprint"] = lpc.canonical_hash(value["footprint"])
        report = lpc.build(value)
        self.assertEqual(report["state"], "asset-binding-conflict")
        self.assertEqual(report["number_comparisons"]["symbol_footprint"]["right_duplicates"], [{"number": "1", "count": 2}])

    def test_withheld_row_prevents_completeness(self):
        value = self.make_input()
        value["datasheet_pins"][1] = {"number": None, "state": "withheld"}
        report = lpc.build(value)
        self.assertEqual(report["state"], "incomplete-or-unknown")
        self.assertEqual(report["unresolved_row_counts"]["datasheet"], 1)
        self.assertEqual(report["number_completeness"], "not-proven")


if __name__ == "__main__":
    unittest.main()
