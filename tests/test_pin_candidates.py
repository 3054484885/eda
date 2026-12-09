"""Native pin candidates must preserve identities and withhold ambiguous mappings."""
import copy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
import pin_candidates as pc
from verify_pin_candidates import create_case


class PinCandidateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "store"
        self.sid, self.doc, self.source = create_case(self.root, self.base)

    def tearDown(self):
        self.temp.cleanup()

    def changed(self, change):
        doc = copy.deepcopy(self.doc)
        change(doc["pages"][0]["tables"][0])
        return eb.save_artifact(self.root, doc, "test://pin-structure/" + eb.identity(doc),
                                "document-structure", self.source)

    def test_native_pdf_exact_pin_string_nc_literal_anchors_import_index_resolve(self):
        payload, report = pc.propose(self.root, self.sid, ["99"])
        self.assertEqual(report["counts"], {"known": 3, "unknown": 1, "tables": 1})
        self.assertEqual([f["entity"]["pin"] for f in payload["fields"]], ["01", "A1", "3", "99"])
        self.assertEqual(payload["fields"][2]["value"], "NC")
        self.assertEqual(payload["fields"][2]["value_state"], "known")
        self.assertEqual(payload["fields"][0]["conditions"], {"raw_column_2": "Input supply"})
        self.assertTrue(any(a["role"] == "header" for a in payload["fields"][0]["supporting_evidence"]))
        path = self.base / "fields.json"
        path.write_bytes(eb.encode(payload))
        imported = eb.import_assertions(self.root, path)
        self.assertTrue(all(r["semantic_check"]["state"] in {"requires-review", "unknown"} for r in imported["semantic_checks"]))
        eb.build_index(self.root)
        rows = eb.fields(self.root, {"pin": "01", "field": "pin_name"})["results"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(eb.resolve(self.root, rows[0]["chunk_id"])["evidence"]["field"]["value"], "VIN")
        self.assertTrue(eb.doctor(self.root)["ok"])

    def test_pin_ranges_lists_ep_booleans_numeric_and_whitespace_are_not_identifiers(self):
        for raw in ["1,2", "1-3", "EP", "1/2", "1*", " 01", "01 ", 1, True, None, "a1"]:
            sid = self.changed(lambda t: t["rows"][1].__setitem__(0, raw))
            payload, report = pc.propose(self.root, sid, ["01"])
            field = next(f for f in payload["fields"] if f["entity"]["pin"] == "01")
            self.assertEqual(field["value_state"], "unknown", repr(raw))
            self.assertIn("unsupported-pin-identifier", [d["code"] for d in report["diagnostics"]])

    def test_identical_or_conflicting_duplicate_pin_withholds_both(self):
        for name in ["VIN", "GND", None]:
            def change(t):
                t["rows"][2][0] = "01"
                t["rows"][2][1] = name
            payload, report = pc.propose(self.root, self.changed(change), ["01"])
            fields = [f for f in payload["fields"] if f["entity"]["pin"] == "01"]
            self.assertEqual(len(fields), 1)
            self.assertEqual(fields[0]["value_state"], "unknown")
            self.assertIn("duplicate-pin", [d["code"] for d in report["diagnostics"]])

    def test_list_or_range_overlap_withholds_whole_table_and_requested_single_pin(self):
        for raw, pin in [("1,2", "1"), ("1-3", "2")]:
            def change(t):
                t["rows"][1][0] = raw
                t["rows"][2][0] = pin
            payload, report = pc.propose(self.root, self.changed(change), [pin])
            self.assertEqual(report["counts"]["known"], 0)
            self.assertEqual(len(payload["fields"]), 1)
            self.assertEqual(payload["fields"][0]["value_state"], "unknown")
            self.assertIn("table-withheld-unsupported-pin", [d["code"] for d in report["diagnostics"]])

    def test_duplicates_across_tables_withhold_even_if_table_repeated(self):
        doc = copy.deepcopy(self.doc)
        second = copy.deepcopy(doc["pages"][0]["tables"][0])
        second["id"] += "-repeat"
        doc["pages"][0]["tables"].append(second)
        sid = eb.save_artifact(self.root, doc, "test://repeated-table", "document-structure", self.source)
        payload, report = pc.propose(self.root, sid)
        self.assertIsNone(payload)
        self.assertEqual(report["status"], "unsupported")
        self.assertEqual(sum(d["code"] == "duplicate-pin" for d in report["diagnostics"]), 6)

    def test_missing_external_unknown_or_multi_package_headers_withhold_table(self):
        changes = [lambda t: t.update(header=None), lambda t: t["header"].update(external=True),
                   lambda t: (t["rows"][0].__setitem__(2, "QFN pin"), t["header"]["names"].__setitem__(2, "QFN pin")),
                   lambda t: (t["rows"][0].__setitem__(2, "Pin number"), t["header"]["names"].__setitem__(2, "Pin number"))]
        for change in changes:
            payload, report = pc.propose(self.root, self.changed(change))
            self.assertIsNone(payload)
            self.assertEqual(report["status"], "unsupported")

    def test_missing_overlapping_shifted_or_vertical_merged_geometry_withholds_row(self):
        changes = [lambda t: t["row_cells"][1].__setitem__(0, None),
                   lambda t: t["row_cells"][1][0].__setitem__(2, t["row_cells"][1][1][2]),
                   lambda t: t["row_cells"][0][0].__setitem__(2, t["row_cells"][0][1][2]),
                   lambda t: t["row_cells"][1][0].__setitem__(0, t["row_cells"][1][0][0] + 2),
                   lambda t: t["row_cells"][1][0].__setitem__(3, t["row_cells"][2][0][3])]
        for change in changes:
            payload, report = pc.propose(self.root, self.changed(change), ["01"])
            self.assertEqual(next(f for f in payload["fields"] if f["entity"]["pin"] == "01")["value_state"], "unknown")
            self.assertIn("ambiguous-cell-geometry", [d["code"] for d in report["diagnostics"]])

    def sidecar(self, table):
        text = "Uninterpreted package drawing 1 2 3"
        table["bbox"][2] += 50
        table["rows"][0].append(text)
        table["header"]["names"].append(text)
        table["row_cells"][0].append([560, table["bbox"][1], 610, table["bbox"][3]])
        for row, boxes in zip(table["rows"][1:], table["row_cells"][1:]):
            row.append(None)
            boxes.append(None)

    def test_full_height_sidecar_preserved_as_context_without_diagram_claim(self):
        payload, report = pc.propose(self.root, self.changed(self.sidecar))
        self.assertEqual(report["counts"]["known"], 3)
        self.assertIn("uninterpreted-sidecar", [d["code"] for d in report["diagnostics"]])
        self.assertIn("Uninterpreted package drawing", payload["fields"][0]["supporting_evidence"][0]["quote"])

    def test_unknown_column_with_body_content_partial_height_or_overlap_is_not_sidecar(self):
        changes = [lambda t: t["rows"][1].__setitem__(3, "1"),
                   lambda t: t["row_cells"][0][3].__setitem__(3, t["bbox"][3] - 5),
                   lambda t: t["row_cells"][0][3].__setitem__(0, 540),
                   lambda t: t["row_cells"][1].__setitem__(3, [560, 130, 610, 160])]
        for change in changes:
            def edit(t):
                self.sidecar(t)
                change(t)
            payload, report = pc.propose(self.root, self.changed(edit))
            self.assertIsNone(payload)
            self.assertEqual(report["status"], "unsupported")

    def test_empty_or_multiline_names_never_forward_fill(self):
        for name in [None, "", " ", "VIN\nEN", True]:
            payload, report = pc.propose(self.root, self.changed(lambda t: t["rows"][1].__setitem__(1, name)), ["01"])
            self.assertEqual(next(f for f in payload["fields"] if f["entity"]["pin"] == "01")["value_state"], "unknown")

    def test_family_metadata_is_not_exact_device_package_or_revision(self):
        source_path = eb.load_record(self.root, self.source)[1]
        source = kb.add(self.root, source_path, "test://pin-family", kind="datasheet", metadata={"device_family": "TEST"})
        doc = copy.deepcopy(self.doc)
        doc["source_record_id"] = source
        sid = eb.save_artifact(self.root, doc, "test://pin-family-structure", "document-structure", source)
        payload, _ = pc.propose(self.root, sid)
        self.assertEqual(payload["fields"][0]["entity"], {"manufacturer": None, "mpn": None,
                         "package": None, "document_revision": None, "pin": "01"})

    def test_requested_pin_validation_and_stable_deterministic_payload(self):
        for requested in [["01", "01"], [1], ["EP"], [" 1"]]:
            with self.assertRaises(ValueError):
                pc.propose(self.root, self.sid, requested)
        before = eb.encode(self.doc)
        self.assertEqual(eb.encode(pc.propose(self.root, self.sid)[0]), eb.encode(pc.propose(self.root, self.sid)[0]))
        self.assertEqual(before, eb.encode(self.doc))

    def test_cli_export_non_overwrite_and_run_exclusion(self):
        output, report = self.base / "fields.json", self.base / "report.json"
        proc = subprocess.run([sys.executable, str(Path(eb.__file__)), "--root", str(self.root),
                              "propose-pins", self.sid, "--output", str(output), "--report", str(report)],
                              capture_output=True, encoding="utf-8")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        value = kb.read_json_from_bytes(proc.stdout.encode("utf-8"))
        record, obj = eb.load_record(self.root, value["run_record_id"])
        self.assertEqual(record["kind"], "pipeline-run")
        self.assertEqual(eb.read_json(obj), eb.read_json(report))
        before = output.read_bytes()
        for path, rpt in [(output, self.base / "other.json"), (report, report), (self.root / "new.json", self.base / "other.json")]:
            with self.assertRaises(ValueError):
                pc.export(self.root, self.sid, path, rpt)
        self.assertEqual(output.read_bytes(), before)
        eb.build_index(self.root)
        self.assertFalse(any(u["record_id"] == value["run_record_id"] for u in eb.evaluation_snapshot(self.root)["units"]))

    def test_export_creation_race_preserves_other_writer_file(self):
        output, report = self.base / "race.json", self.base / "race-report.json"
        original = pc.propose
        def race(*args):
            result = original(*args)
            output.write_text("sentinel", encoding="utf-8")
            return result
        with patch.object(pc, "propose", side_effect=race):
            with self.assertRaises(FileExistsError):
                pc.export(self.root, self.sid, output, report)
        self.assertEqual(output.read_text(), "sentinel")
        self.assertFalse(report.exists())

    def test_unsupported_export_creates_report_without_empty_assertions(self):
        sid = self.changed(lambda t: t.update(header=None))
        output, report = self.base / "unsupported.json", self.base / "unsupported-report.json"
        result = pc.export(self.root, sid, output, report)
        self.assertEqual(result["status"], "unsupported")
        self.assertIsNone(result["output"])
        self.assertFalse(output.exists())
        self.assertTrue(report.exists())


if __name__ == "__main__":
    unittest.main()
