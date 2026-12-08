"""T05 finite rules: ambiguity must not become a plausible numeric assertion."""
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import datasheet_candidates as dc
import evidence_base as eb
import kb
from verify_field_semantics import create_case


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "store"
        self.payload, self.doc, self.source_id = create_case(self.root, self.base)
        self.sid = self.payload["structure_record_id"]

    def tearDown(self):
        self.temp.cleanup()

    def changed(self, change):
        doc = copy.deepcopy(self.doc)
        change(doc["pages"][0]["tables"][0])
        return eb.save_artifact(self.root, doc, "test://structure/" + eb.identity(doc),
                                "document-structure", self.source_id)

    def test_real_parser_output_import_and_consumer_keep_status_and_context(self):
        payload, report = dc.propose(self.root, self.sid, ["ripple_voltage_maximum"])
        self.assertEqual(report["counts"]["known"], 6)
        self.assertEqual(report["counts"]["unknown"], 1)
        self.assertEqual(report["assertions_sha256"], eb.identity(payload))
        f = next(f for f in payload["fields"] if f["field"] == "supply_voltage_minimum")
        self.assertEqual(f["value"], "0")
        self.assertEqual(f["assessment"], "extracted")
        self.assertTrue(any(a["quote"] == "temperature: 25 degC" for a in f["supporting_evidence"]))
        self.assertEqual(eb.assertion_semantics(self.root, payload)[0]["semantic_check"]["state"], "requires-review")
        path = self.base / "assertions.json"
        path.write_bytes(eb.encode(payload))
        eb.import_assertions(self.root, path)
        eb.build_index(self.root)
        rows = eb.fields(self.root, {"field": "ripple_voltage_maximum"})["results"]
        self.assertEqual(rows[0]["field"]["value_state"], "unknown")
        self.assertIsNone(rows[0]["field"]["value"])
        self.assertEqual(eb.resolve(self.root, rows[0]["chunk_id"])["evidence"]["field"]["value_state"], "unknown")
        self.assertTrue(eb.doctor(self.root)["ok"])

    def test_ranges_merged_numbers_footnotes_boolean_nan_never_become_scalars(self):
        for raw in ("1.45 5.5", "-0.3 to 4", "3.6(1)", "−0.3", True, "NaN", None):
            sid = self.changed(lambda t: t["rows"][1].__setitem__(2, raw))
            payload, report = dc.propose(self.root, sid, ["supply_voltage_maximum"])
            f = next(f for f in payload["fields"] if f["field"] == "supply_voltage_maximum")
            self.assertEqual(f["value_state"], "unknown", repr(raw))
            self.assertTrue(any(d["code"] == "non-scalar-value" for d in report["diagnostics"]))

    def test_single_scalar_spanning_multiple_stat_columns_is_rejected(self):
        def merge(t):
            t["row_cells"][1][1][2] = t["row_cells"][1][2][2]
        payload, report = dc.propose(self.root, self.changed(merge), ["supply_voltage_minimum"])
        f = next(f for f in payload["fields"] if f["field"] == "supply_voltage_minimum")
        self.assertEqual(f["value_state"], "unknown")
        self.assertTrue(any(d["code"] == "ambiguous-cell-geometry" for d in report["diagnostics"]))

    def test_missing_parameter_or_unit_does_not_forward_fill(self):
        for col, raw in ((0, None), (3, None), (3, "µs\nt")):
            sid = self.changed(lambda t: t["rows"][1].__setitem__(col, raw))
            payload, _ = dc.propose(self.root, sid, ["supply_voltage_maximum"])
            self.assertEqual(next(f for f in payload["fields"] if f["field"] == "supply_voltage_maximum")["value_state"], "unknown")

    def test_ambiguous_header_and_missing_geometry_are_unsupported(self):
        changes = [lambda t: t.update(header=None), lambda t: t.update(row_cells=[[None] * len(r) for r in t["rows"]]),
                   lambda t: (t["rows"][0].__setitem__(2, "Min"), t["header"]["names"].__setitem__(2, "Min"))]
        for change in changes:
            payload, report = dc.propose(self.root, self.changed(change))
            self.assertIsNone(payload)
            self.assertEqual(report["status"], "unsupported")
            self.assertEqual(report["counts"]["known"], 0)

    def test_overlapping_header_and_data_boxes_cannot_self_confirm(self):
        def overlap(t):
            for row in (0, 1):
                t["row_cells"][row][1][2] = t["row_cells"][row][2][2]
        payload, report = dc.propose(self.root, self.changed(overlap), ["supply_voltage_minimum"])
        self.assertEqual(next(f for f in payload["fields"] if f["field"] == "supply_voltage_minimum")["value_state"], "unknown")
        self.assertTrue(any(d["code"] == "ambiguous-cell-geometry" for d in report["diagnostics"]))

    def test_auxiliary_columns_preserved_without_semantic_claim(self):
        def extra(t):
            for i, row in enumerate(t["rows"]):
                row.append("Conditions" if i == 0 else "Average; normal mode")
            t["header"]["names"].append("Conditions")
            for row in t["row_cells"]:
                row.append(None)
        payload, _ = dc.propose(self.root, self.changed(extra))
        self.assertEqual(payload["fields"][0]["conditions"], {"raw_column_4": "Average; normal mode"})
        self.assertEqual(eb.assertion_semantics(self.root, payload)[0]["semantic_check"]["state"], "requires-review")

    def test_source_family_does_not_become_exact_mpn_or_package(self):
        doc = copy.deepcopy(self.doc)
        source = eb.load_record(self.root, self.source_id)[1]
        sid = kb.add(self.root, source, "test://family-only", kind="datasheet", metadata={"device_family": "TEST"})
        doc["source_record_id"] = sid
        structure = eb.save_artifact(self.root, doc, "test://family-structure", "document-structure", sid)
        payload, _ = dc.propose(self.root, structure)
        self.assertTrue(all(v is None for v in payload["fields"][0]["entity"].values()))

    def test_requested_names_are_explicit_unique_and_canonical(self):
        for requested in (["supply_voltage_maximum"] * 2, ["Supply voltage_maximum"], ["pin"]):
            with self.assertRaises(ValueError):
                dc.propose(self.root, self.sid, requested)

    def test_export_is_non_overwriting_excludes_run_and_cli_consumes_same_contract(self):
        output, report = self.base / "proposal.json", self.base / "report.json"
        proc = subprocess.run([sys.executable, str(Path(eb.__file__)), "--root", str(self.root),
            "propose-fields", self.sid, "--output", str(output), "--report", str(report)],
            capture_output=True, encoding="utf-8")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        value = json.loads(proc.stdout)
        record, obj = eb.load_record(self.root, value["run_record_id"])
        self.assertEqual(record["kind"], "pipeline-run")
        self.assertEqual(record["derived_from"], self.sid)
        self.assertEqual(eb.read_json(obj), eb.read_json(report))
        self.assertEqual(eb.identity(eb.read_json(output)), value["assertions_sha256"])
        before = output.read_bytes()
        with self.assertRaises(ValueError):
            dc.export(self.root, self.sid, output, self.base / "new-report.json")
        self.assertEqual(output.read_bytes(), before)
        with self.assertRaises(ValueError):
            dc.export(self.root, self.sid, self.root / "objects" / "new", self.base / "new-report.json")
        eb.build_index(self.root)
        snap = eb.evaluation_snapshot(self.root)
        self.assertFalse(any(u["record_id"] == record["record_id"] for u in snap["units"]))

    def test_concurrent_output_creation_is_preserved_and_fails_explicitly(self):
        output, report = self.base / "race.json", self.base / "race-report.json"
        propose = dc.propose
        def interleave(*args, **kwargs):
            result = propose(*args, **kwargs)
            output.write_text("sentinel", encoding="utf-8")
            return result
        with patch.object(dc, "propose", side_effect=interleave):
            with self.assertRaises(FileExistsError):
                dc.export(self.root, self.sid, output, report)
        self.assertEqual(output.read_text(encoding="utf-8"), "sentinel")
        self.assertFalse(report.exists())

    def test_unsupported_run_does_not_export_empty_successful_assertions(self):
        sid = self.changed(lambda t: t.update(header=None))
        output, report = self.base / "none.json", self.base / "none-report.json"
        result = dc.export(self.root, sid, output, report)
        self.assertEqual(result["status"], "unsupported")
        self.assertIsNone(result["output"])
        self.assertFalse(output.exists())
        self.assertIsNone(eb.read_json(report)["assertions_sha256"])


if __name__ == "__main__":
    unittest.main()
