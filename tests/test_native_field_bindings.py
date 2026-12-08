"""Explicit candidate bridge identity, geometry, reconstruction and import guards."""
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
import native_stat_candidates as nc
import native_field_bindings as nf
from test_native_stat_candidates import create_pdf_case


class BindingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "knowledge"
        self.source, self.structure = create_pdf_case(self.root, self.base)
        self.native = nc.propose(self.root, self.structure, self.base / "native.json")["run_record_id"]
        self.plan = {"schema_version": 1, "kind": "native-field-binding-plan", "plan_id": "synthetic",
                     "native_run_record_id": self.native, "bindings": [{"field": "reference_voltage_minimum",
                     "page": 1, "table_id": "p1-table0", "row_index": 1, "statistic": "MIN",
                     "parameter_column": 0, "category": "other", "category_evidence": None, "condition_evidence": []}]}

    def tearDown(self):
        self.temp.cleanup()

    def build(self, plan=None):
        return nf.build(self.root, eb.encode(plan or self.plan))

    def propose(self):
        plan = self.base / "plan.json"
        plan.write_bytes(eb.encode(self.plan))
        return nf.propose(self.root, plan, self.base / "report.json", self.base / "fields.json")

    def test_real_pdf_to_v3_import_retrieval_and_restore(self):
        result = self.propose()
        report = nf.show(self.root, result["run_record_id"])["report"]
        field = report["assertions"]["fields"][0]
        self.assertEqual((field["value"], field["unit"], field["assessment"], field["semantic_binding"]), ("1.2", "V", "extracted", None))
        self.assertEqual(report["counts"], {"known": 1, "unknown": 0})
        self.assertEqual(report["diagnostics"][0]["condition_coverage"], "not-evaluated")
        self.assertEqual(eb.fields(self.root) if (self.root / eb.INDEX).exists() else [], [])
        imported = eb.import_assertions(self.root, self.base / "fields.json")
        check = nf.verify_fields(self.root, result["run_record_id"], imported["record_id"])
        self.assertTrue(check["native_dependencies_checked"])
        self.assertEqual(check["semantic_checks"][0]["semantic_check"]["state"], "requires-review")
        eb.build_index(self.root)
        self.assertTrue(eb.doctor(self.root)["ok"])
        self.assertEqual(len(eb.fields(self.root)["results"]), 1)
        archive = self.base / "backup.zip"
        eb.backup(self.root, archive)
        restored = self.base / "restored"
        eb.restore(archive, restored)
        self.assertEqual(nf.show(restored, result["run_record_id"])["report"], report)
        self.assertTrue(nf.verify_fields(restored, result["run_record_id"], imported["record_id"])["ok"])

    def test_empty_statistic_is_unknown_never_zero(self):
        b = self.plan["bindings"][0]
        b.update(field="output_current_typical", row_index=2, statistic="TYP")
        report = self.build()
        f = report["assertions"]["fields"][0]
        self.assertEqual((f["value_state"], f["value"], f["unit"], f["evidence"]), ("unknown", None, None, None))
        self.assertEqual(eb.assertion_semantics(self.root, report["assertions"])[0]["semantic_check"]["state"], "unknown")

    def test_full_parameter_name_and_row_are_not_aliases(self):
        for mutation in ({"field": "vref_minimum"}, {"row_index": 2}, {"parameter_column": 1}, {"page": 2}, {"table_id": "other"}, {"row_index": 99}):
            p = copy.deepcopy(self.plan); p["bindings"][0].update(mutation)
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                self.build(p)

    def test_plan_strict_keys_numbers_depth_and_size(self):
        for data in (b'{"schema_version":1,"schema_version":1}', b'{"x":NaN}', b'{"x":Infinity}', b'[' * 20 + b'0' + b']' * 20):
            with self.assertRaises((ValueError, nf.ValidationError)):
                nf.strict_plan(data)
        for key in ("page", "row_index", "parameter_column"):
            p = copy.deepcopy(self.plan); p["bindings"][0][key] = True
            with self.assertRaises((ValueError, nf.ValidationError)):
                self.build(p)
        p = copy.deepcopy(self.plan); p["bindings"][0]["assessment"] = "validated"
        with self.assertRaises(nf.ValidationError):
            self.build(p)
        with patch.object(nf, "MAX_PLAN_BYTES", 2), self.assertRaisesRegex(ValueError, "budget"):
            self.build()

    def test_full_plan_identity_changes_set_id(self):
        first = self.build()["assertions"]["set_id"]
        self.plan["plan_id"] += "-revision"
        self.assertNotEqual(first, self.build()["assertions"]["set_id"])

    def test_duplicate_address_rejected_and_noncanonical_unknown_name_rejected(self):
        self.plan["bindings"].append(copy.deepcopy(self.plan["bindings"][0]))
        with self.assertRaisesRegex(ValueError, "Duplicate.*address"):
            self.build()
        self.plan["bindings"].pop()
        for name in ("Reference_Voltage_minimum", "reference__voltage_minimum", "reference voltage_minimum", "reference_voltage_maximum"):
            self.plan["bindings"][0]["field"] = name
            with self.assertRaisesRegex(ValueError, "canonical"):
                self.build()

    def test_same_parameter_statistic_across_rows_preserves_both_addresses(self):
        import pymupdf as fitz
        path = self.base / "repeated.pdf"
        with fitz.open(self.base / "native-table.pdf") as pdf:
            page = pdf[0]
            page.add_redact_annot((24, 166, 200, 185))
            page.apply_redactions()
            page.insert_text((25, 180), "Reference voltage", fontsize=9)
            pdf.save(path)
        source = kb.add(self.root, path, "test://repeated", kind="datasheet")
        sid = eb.parse_pdf(self.root, source, previews=False)["structure_record_id"]
        self.plan["native_run_record_id"] = nc.propose(self.root, sid, self.base / "repeated-native.json")["run_record_id"]
        second = copy.deepcopy(self.plan["bindings"][0]); second["row_index"] = 2
        self.plan["bindings"].append(second)
        fields = self.build()["assertions"]["fields"]
        self.assertEqual(len(fields), 2)
        self.assertEqual(fields[0]["field"], fields[1]["field"])
        self.assertNotEqual(fields[0]["reason"], fields[1]["reason"])

    def test_category_requires_nearest_full_original_block(self):
        b = self.plan["bindings"][0]
        b["category"] = "recommended"
        with self.assertRaisesRegex(ValueError, "requires explicit"):
            self.build()
        page = eb.load_structure(self.root, self.structure)[0]["pages"][0]
        block = page["blocks"][0]
        b["category_evidence"] = {"page": 1, "block_id": block["id"], "quote": block["text"]}
        with self.assertRaisesRegex(ValueError, "nearest"):
            self.build()
        b["category_evidence"]["page"] = 2
        with self.assertRaisesRegex(ValueError, "Cross-page"):
            self.build()

    def test_numbered_category_and_preceding_condition_bind_full_original_blocks(self):
        import pymupdf as fitz
        path = self.base / "categorized.pdf"
        with fitz.open(self.base / "native-table.pdf") as pdf:
            page = pdf[0]
            page.insert_text((25, 35), "6.3 Recommended Operating Conditions", fontsize=9)
            page.insert_text((25, 70), "TA = 25 degC", fontsize=9)
            pdf.save(path)
        source = kb.add(self.root, path, "test://categorized", kind="datasheet")
        sid = eb.parse_pdf(self.root, source, previews=False)["structure_record_id"]
        self.plan["native_run_record_id"] = nc.propose(self.root, sid, self.base / "categorized-native.json")["run_record_id"]
        page = eb.load_structure(self.root, sid)[0]["pages"][0]
        category = next(b for b in page["blocks"] if "6.3 Recommended" in b["text"])
        condition = next(b for b in page["blocks"] if "TA = 25" in b["text"])
        binding = self.plan["bindings"][0]
        binding.update(category="recommended", category_evidence={"page": 1, "block_id": category["id"], "quote": category["text"]},
                       condition_evidence=[{"page": 1, "block_id": condition["id"], "quote": condition["text"]}])
        report = self.build()
        self.assertEqual(report["counts"]["known"], 1)
        self.assertEqual(report["assertions"]["fields"][0]["conditions"]["raw_context_0"], condition["text"])
        binding["category"] = "absolute-maximum"
        with self.assertRaisesRegex(ValueError, "nearest"):
            self.build()

    def test_condition_full_context_and_no_unconditional_inference(self):
        doc = eb.load_structure(self.root, self.structure)[0]
        block = next(b for b in doc["pages"][0]["blocks"] if "Reference voltage" in b["text"])
        ref = {"page": 1, "block_id": block["id"], "quote": block["text"]}
        self.plan["bindings"][0]["condition_evidence"] = [ref]
        report = self.build()
        self.assertEqual(report["assertions"]["fields"][0]["conditions"], {"raw_context_0": block["text"]})
        ref["quote"] = "Reference voltage"
        with self.assertRaisesRegex(ValueError, "full original"):
            self.build()

    def test_condition_from_other_row_rejected(self):
        doc = eb.load_structure(self.root, self.structure)[0]
        block = next(b for b in doc["pages"][0]["blocks"] if "Output current" in b["text"])
        self.plan["bindings"][0]["condition_evidence"] = [{"page": 1, "block_id": block["id"], "quote": block["text"]}]
        with self.assertRaisesRegex(ValueError, "Condition outside"):
            self.build()

    def test_geometry_and_unit_failures_become_unknown(self):
        original = nc.show(self.root, self.native)
        for mutate in (
            lambda g: next(r for r in g["rows"] if r["row_index"] == 1)["original_row"].__setitem__(0, ""),
            lambda g: next(r for r in g["rows"] if r["row_index"] == 1)["original_row"].__setitem__(0, None),
            lambda g: next(r for r in g["rows"] if r["row_index"] == 1)["original_row_cells"].__setitem__(0, None),
            lambda g: next(r for r in g["rows"] if r["row_index"] == 1)["original_row_cells"][0].__setitem__(3, 190),
            lambda g: next(r for r in g["rows"] if r["row_index"] == 1)["columns"]["UNIT"].update(lexical_value="unrecognized"),
            lambda g: next(r for r in g["rows"] if r["row_index"] == 1)["columns"]["MIN"].update(state="unknown", lexical_value=None),
            lambda g: g.update(header_row_index=1),
        ):
            response = copy.deepcopy(original); mutate(response["report"]["tables"][0]["geometry"])
            with patch.object(nc, "show", return_value=response):
                f = self.build()["assertions"]["fields"][0]
                self.assertEqual((f["value_state"], f["value"], f["unit"]), ("unknown", None, None))

    def test_report_embedded_contracts_are_exact_local_schema_copies(self):
        report_schema = json.loads(nf.REPORT_SCHEMA.read_text())
        self.assertEqual(report_schema["properties"]["plan"], json.loads(nf.PLAN_SCHEMA.read_text()))
        fields = (nf.SCHEMAS / "field-assertions-v3.schema.json").read_text()
        expected = json.loads(fields.replace('"#/$defs/', '"#/properties/assertions/$defs/'))
        self.assertEqual(report_schema["properties"]["assertions"], expected)

    def test_report_validator_rejects_internal_hash_count_state_conflicts(self):
        report = self.build()
        for mutate in (
            lambda r: r["counts"].update(known=99),
            lambda r: r.update(plan_sha256="0" * 64),
            lambda r: r["diagnostics"][0].update(state="unknown"),
            lambda r: r["assertions"]["fields"][0].update(assessment="validated"),
            lambda r: r.update(assertions_sha256="0" * 64),
        ):
            value = copy.deepcopy(report); mutate(value)
            with self.assertRaises((ValueError, nf.ValidationError)):
                nf.validate_report(value)

    def test_split_parameter_and_numeric_blocks_remain_unknown(self):
        original = eb.load_structure(self.root, self.structure)
        changed = copy.deepcopy(original)
        block = next(b for b in changed[0]["pages"][0]["blocks"] if "Reference voltage" in b["text"])
        block["text"] = "1.2\n1.25\n1.3\nV"
        with patch.object(eb, "load_structure", return_value=changed):
            report = self.build()
        self.assertEqual(report["counts"]["unknown"], 1)

    def test_rehashed_forged_report_and_implementation_are_rejected(self):
        report = self.build()
        report["assertions"]["fields"][0]["value"] = "9"
        report["assertions_sha256"] = eb.identity(report["assertions"])
        rid = eb.save_artifact(self.root, report, "test://forged-binding", "pipeline-run", self.native)
        with self.assertRaisesRegex(ValueError, "reconstruction mismatch"):
            nf.show(self.root, rid)
        result = self.propose()
        actual = nf.implementation()
        with patch.object(nf, "implementation", return_value={**actual, "provider": "0" * 64}), self.assertRaisesRegex(ValueError, "reconstruction mismatch"):
            nf.show(self.root, result["run_record_id"])

    def test_field_guard_rejects_forged_candidate_and_license(self):
        result = self.propose()
        assertions = self.build()["assertions"]
        assertions["fields"][0]["value"] = "2"
        rid = eb.save_artifact(self.root, assertions, "test://forged-fields", "field-assertions", self.structure)
        with self.assertRaisesRegex(ValueError, "differ"):
            nf.verify_fields(self.root, result["run_record_id"], rid)
        rid = kb.add(self.root, self.base / "fields.json", "test://licensed-fields", kind="field-assertions", derived_from=self.structure, license="CC0-1.0")
        with self.assertRaisesRegex(ValueError, "license"):
            nf.verify_fields(self.root, result["run_record_id"], rid)

    def test_expired_native_dependency_requires_explicit_history(self):
        result = self.propose()
        imported = eb.import_assertions(self.root, self.base / "fields.json")
        native, path = eb.load_record(self.root, self.native)
        kb.add(self.root, path, native["source_uri"], kind="pipeline-run", derived_from=self.structure, supersedes=[self.native], metadata={"revision": "next"})
        with self.assertRaisesRegex(ValueError, "no longer active"):
            nf.verify_fields(self.root, result["run_record_id"], imported["record_id"])
        self.assertTrue(nf.verify_fields(self.root, result["run_record_id"], imported["record_id"], True)["historical"])

    def test_outputs_fail_before_archival_and_do_not_overwrite(self):
        plan = self.base / "plan.json"; plan.write_bytes(eb.encode(self.plan))
        old = self.base / "existing.json"; old.write_text("preserve")
        before = len(kb.read_records(self.root))
        for a, b in ((old, self.base / "new.json"), (self.root / "report.json", self.base / "new.json"), (self.base / "new.json", self.base / "new.json")):
            with self.assertRaisesRegex(ValueError, "distinct new"):
                nf.propose(self.root, plan, a, b)
        self.assertEqual(before, len(kb.read_records(self.root)))
        self.assertEqual(old.read_text(), "preserve")

    def test_report_budget_failure_precedes_archival(self):
        before = len(kb.read_records(self.root))
        with patch.object(nf, "MAX_REPORT_BYTES", 2), self.assertRaisesRegex(ValueError, "budget"):
            self.build()
        self.assertEqual(len(kb.read_records(self.root)), before)

    def test_external_write_failure_reports_valid_archived_run(self):
        plan = self.base / "plan.json"; plan.write_bytes(eb.encode(self.plan))
        blocked = self.base / "blocked"; blocked.write_text("file, not directory")
        before = {r["record_id"] for r in kb.read_records(self.root)}
        with self.assertRaisesRegex(OSError, "archived; external output write failed"):
            nf.propose(self.root, plan, self.base / "report.json", blocked / "fields.json")
        added = [r for r in kb.read_records(self.root) if r["record_id"] not in before]
        self.assertEqual(len(added), 1)
        self.assertTrue(nf.show(self.root, added[0]["record_id"])["reconstructed"])

    def test_cli_machine_readable_success_and_failure(self):
        result = self.propose()
        imported = eb.import_assertions(self.root, self.base / "fields.json")
        for command, tail in (("show", [result["run_record_id"]]), ("verify-fields", [result["run_record_id"], imported["record_id"]]), ("show", ["0" * 64])):
            run = subprocess.run([sys.executable, nf.__file__, "--root", str(self.root), command, *tail], capture_output=True, text=True)
            success = tail[0] != "0" * 64
            self.assertEqual(run.returncode, 0 if success else 1, run.stderr)
            self.assertEqual(json.loads(run.stdout)["ok"], success)


if __name__ == "__main__":
    unittest.main()
