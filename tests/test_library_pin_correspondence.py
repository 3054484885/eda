from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import subprocess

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

    def rehash(self, value):
        for key in ("device", "symbol", "footprint"):
            value["capture"]["response_sha256"][key] = lpc.canonical_hash(value[key])

    def test_shared_duplicate_is_ambiguous_even_when_multisets_match(self):
        value = self.make_input()
        value["datasheet_pins"].append({"number": "1", "state": "candidate"})
        value["symbol"]["pins"].append({"number": "1"})
        value["footprint"]["pads"].append({"number": "1"})
        self.rehash(value)
        report = lpc.build(value)
        self.assertTrue(all(c["multiset_equal"] for c in report["number_comparisons"].values()))
        self.assertEqual(report["state"], "duplicate-number-ambiguity")
        self.assertEqual(report["number_completeness"], "not-proven")
        self.assertNotIn("1", [p["number"] for p in report["number_equivalent_candidates"]])

    def test_unsupported_identifiers_stay_raw_and_unknown(self):
        for number in ("1-2", "1,2", " 1 ", "", None, "EP", "1\ud800"):
            with self.subTest(number=repr(number)):
                value = self.make_input()
                # Lone surrogates are not valid UTF-8 snapshot content. Use the
                # datasheet lane so the test need not encode an invalid asset.
                value["datasheet_pins"][0]["number"] = number
                if number == "1\ud800":
                    with self.assertRaises(UnicodeError):
                        lpc.build(value)
                    continue
                for key, rows_key in (("symbol", "pins"), ("footprint", "pads")):
                    value[key][rows_key][0]["number"] = number
                self.rehash(value)
                report = lpc.build(value)
                self.assertEqual(report["state"], "incomplete-or-unknown")
                self.assertEqual(report["number_completeness"], "not-proven")
                self.assertEqual(report["unresolved_rows"]["datasheet"][0]["raw"]["number"], number)
                self.assertEqual(report["unresolved_rows"]["datasheet"][0]["row_index"], 0)
                self.assertNotIn(number, [p["number"] for p in report["number_equivalent_candidates"]])

    def test_grid_identifiers_and_leading_zeros_are_exact(self):
        value = self.make_input()
        for number, index in (("01", 0), ("A1", 1)):
            value["datasheet_pins"][index]["number"] = number
            value["symbol"]["pins"][index]["number"] = number
            value["footprint"]["pads"][index]["number"] = number
        self.rehash(value)
        self.assertEqual(lpc.build(value)["state"], "number-sets-equal-candidate")
        value["footprint"]["pads"][0]["number"] = "1"
        self.rehash(value)
        self.assertEqual(lpc.build(value)["state"], "number-set-mismatch")

    def test_binding_conflict_suppresses_correspondence_candidates(self):
        value = self.make_input()
        value["device"]["symbol_ref"]["uuid"] = "OTHER"
        self.rehash(value)
        report = lpc.build(value)
        self.assertEqual(report["number_equivalent_candidates"], [])
        self.assertEqual(report["number_completeness"], "not-proven")

    def test_report_and_input_are_mutably_isolated(self):
        value = self.make_input()
        frozen = deepcopy(value)
        limitations = list(lpc.LIMITATIONS)
        report = lpc.build(value)
        value["capture"]["method"] = "official-read-only-cli"
        value["expected_identity"]["mpn"] = "WRONG"
        self.assertEqual(report["capture"], frozen["capture"])
        self.assertEqual(report["expected_identity"], frozen["expected_identity"])
        report["limitations"].clear()
        report["capture"]["response_sha256"].clear()
        self.assertEqual(lpc.LIMITATIONS, limitations)
        self.assertEqual(lpc.build(frozen)["capture"], frozen["capture"])

    def test_mismatched_hash_and_blank_identity_fail(self):
        value = self.make_input()
        value["symbol"]["pins"][0]["number"] = "2"
        with self.assertRaisesRegex(ValueError, "hash mismatch"):
            lpc.build(value)
        value = self.make_input()
        value["device"]["identity"]["uuid"] = " "
        self.rehash(value)
        with self.assertRaisesRegex(ValueError, "identities"):
            lpc.build(value)

    def test_external_export_refuses_store_and_overwrite_before_mutation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "input.json"
            source.write_text(json.dumps(self.make_input()), encoding="utf-8")
            for store in (root / "knowledge", root / "custom-store"):
                (store / "objects").mkdir(parents=True)
                (store / "records").mkdir()
                for tail in ("objects/ab/new-object", "records/new.json", "index/cache.json"):
                    output = store / tail
                    with self.assertRaisesRegex(ValueError, "outside knowledge"):
                        lpc.export(source, output)
                    self.assertFalse(output.exists())
                self.assertFalse((store / "objects/ab").exists())
                self.assertFalse((store / "index").exists())
            output = root / "exchange/report.json"
            lpc.export(source, output)
            before = output.read_bytes()
            with self.assertRaisesRegex(ValueError, "distinct new"):
                lpc.export(source, output)
            self.assertEqual(output.read_bytes(), before)

    def test_invalid_input_budget_and_cli_failure_have_no_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "input.json"
            output = root / "new/report.json"
            for text in ('{"schema_version":1,"schema_version":1}', '{"schema_version":NaN}', '{}'):
                source.write_text(text, encoding="utf-8")
                result = subprocess.run([sys.executable, str(lpc.ROOT / "scripts/library_pin_correspondence.py"),
                                         str(source), "--out", str(output)], capture_output=True, text=True)
                self.assertEqual(result.returncode, 1)
                self.assertIs(json.loads(result.stdout)["ok"], False)
                self.assertFalse(output.parent.exists())
            source.write_text(json.dumps(self.make_input()), encoding="utf-8")
            with patch.object(lpc, "MAX_INPUT_BYTES", 10):
                with self.assertRaisesRegex(ValueError, "byte budget"):
                    lpc.export(source, output)
            self.assertFalse(output.parent.exists())


if __name__ == "__main__":
    unittest.main()
