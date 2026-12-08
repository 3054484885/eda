"""Native field v4 reconstruction, generic consumers and ancestry invalidation."""
import copy
import json
from pathlib import Path
import sqlite3
from contextlib import closing
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import evidence_base as eb
import kb
import native_fields as nf
import native_field_bindings as nfb
import native_stat_candidates as nc
from test_native_stat_candidates import create_pdf_case


class NativeFieldsV4Tests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "knowledge"
        self.source, self.structure = create_pdf_case(self.root, self.base)
        self.native = nc.propose(self.root, self.structure, self.base / "native.json")["run_record_id"]
        binding = {"field": "reference_voltage_minimum", "page": 1, "table_id": "p1-table0", "row_index": 1,
                   "statistic": "MIN", "parameter_column": 0, "category": "other", "category_evidence": None, "condition_evidence": []}
        unknown = {**binding, "field": "output_current_typical", "row_index": 2, "statistic": "TYP"}
        plan = {"schema_version": 1, "kind": "native-field-binding-plan", "plan_id": "v4-synthetic",
                "native_run_record_id": self.native, "bindings": [binding, unknown]}
        (self.base / "plan.json").write_bytes(eb.encode(plan))
        self.binding = nfb.propose(self.root, self.base / "plan.json", self.base / "binding.json", self.base / "v3.json")["run_record_id"]
        self.assertions = nf.build(self.root, self.binding)
        self.path = self.base / "v4.json"
        self.path.write_bytes(eb.encode(self.assertions))

    def tearDown(self):
        self.temp.cleanup()

    def import_fields(self):
        return eb.import_assertions(self.root, self.path)["record_id"]

    def supersede_native(self):
        record, path = eb.load_record(self.root, self.native)
        return kb.add(self.root, path, record["source_uri"], kind="pipeline-run", derived_from=self.structure,
                      supersedes=[self.native], metadata={"revision": "next"}, license=record["license"])

    def test_v4_contract_derives_v3_without_field_drift(self):
        v3 = json.loads((nf.SCHEMA.parent / "field-assertions-v3.schema.json").read_text())
        v4 = json.loads(nf.SCHEMA.read_text())
        for key in ("fields", "structure_record_id", "source_sha256"):
            self.assertEqual(v3["properties"][key], v4["properties"][key])
        self.assertEqual(v3["$defs"], v4["$defs"])
        report = nfb.show(self.root, self.binding)["report"]
        self.assertEqual(report["assertions"]["fields"], self.assertions["fields"])
        self.assertEqual(set(self.assertions["native_binding"]), set(nf.REF_KEYS))
        self.assertEqual(self.assertions["set_id"], "native-fields-v4:" + self.binding)
        self.assertTrue(eb.validate_assertions(self.root, self.assertions))

    def test_generic_import_fields_context_resolve_and_restore(self):
        fid = self.import_fields()
        self.assertEqual(eb.load_record(self.root, fid)[0]["derived_from"], self.binding)
        eb.build_index(self.root)
        self.assertTrue(eb.doctor(self.root)["ok"])
        units = eb.fields(self.root)["results"]
        self.assertEqual(len(units), 2)
        known = next(u for u in units if u["value_state"] == "known")
        unknown = next(u for u in units if u["value_state"] == "unknown")
        self.assertEqual(known["semantic_check"]["state"], "requires-review")
        self.assertEqual(unknown["semantic_check"]["state"], "unknown")
        self.assertEqual(known["assertion_schema_version"], 4)
        provenance = nf.provenance(self.root, self.assertions, known["field"])
        self.assertEqual(known["native_binding"], provenance)
        self.assertEqual(json.loads(known["text"])["native_binding"], provenance)
        self.assertEqual(provenance["binding"]["row_index"], 1)
        self.assertEqual(provenance["diagnostic"]["state"], "known")
        resolved = eb.resolve(self.root, known["chunk_id"])
        self.assertEqual(resolved["evidence"], known)
        pack = eb.context_pack(self.root, "reference voltage", budget=30000, filters={"field": "reference_voltage_minimum"})
        self.assertEqual(pack["evidence"][0]["native_binding"], provenance)
        self.assertIn(self.binding, pack["context"])
        archive = self.base / "backup.zip"; eb.backup(self.root, archive)
        restored = self.base / "restored"; eb.restore(archive, restored)
        eb.build_index(restored)
        self.assertEqual(eb.fields(restored)["results"], units)
        self.assertTrue(nf.validate(restored, self.assertions))

    def test_forged_refs_fields_review_unknown_deletion_fail_without_writes(self):
        mutations = [lambda a, key=key: a["native_binding"].update({key: "0" * 64}) for key in nf.REF_KEYS]
        mutations += [lambda a: a.update(set_id="native-fields-v4:" + "0" * 64),
                      lambda a: a["fields"][0].update(value="999"),
                      lambda a: a["fields"][0].update(conditions={"unconditional": True}),
                      lambda a: a["fields"][0].update(assessment="reviewed", review={"reviewer": "forged", "method": "forged", "reviewer_kind": "human", "reviewed_at": "2026-12-09T00:00:00Z"}),
                      lambda a: a["fields"].pop(), lambda a: a.update(schema_version=True)]
        before = len(kb.read_records(self.root))
        for mutate in mutations:
            value = copy.deepcopy(self.assertions); mutate(value); self.path.write_bytes(eb.encode(value))
            with self.subTest(value=value.get("set_id")), self.assertRaises((ValueError, OSError, nf.ValidationError)):
                eb.import_assertions(self.root, self.path)
        self.assertEqual(before, len(kb.read_records(self.root)))

    def test_producer_and_schema_hashes_are_persisted_and_current(self):
        binding = self.assertions["native_binding"]
        self.assertEqual(binding["native_fields_provider_sha256"], kb.file_digest(Path(nf.__file__)))
        self.assertEqual(binding["field_schema_v4_sha256"], kb.file_digest(nf.SCHEMA))
        for field in ("native_fields_provider_sha256", "field_schema_v4_sha256"):
            value = copy.deepcopy(self.assertions)
            value["native_binding"][field] = "0" * 64
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "identity is stale"):
                nf.validate(self.root, value)

    def test_wrong_record_parent_or_license_rejected_by_authoritative_units(self):
        for parent, license in ((self.structure, "unknown"), (self.binding, "CC0-1.0")):
            with self.subTest(parent=parent, license=license):
                rid = kb.add(self.root, self.path, "test://v4/forged/" + parent + license,
                             kind="field-assertions", derived_from=parent, license=license)
                with self.assertRaisesRegex(ValueError, "parent|license"):
                    eb.build_index(self.root)
                # Exclude this deliberately forged revision through an explicit
                # successor containing valid original payload, never edit records.
                kb.add(self.root, self.path, "test://v4/forged/" + parent + license,
                       kind="field-assertions", derived_from=self.binding, license="unknown", supersedes=[rid])

    def test_native_only_supersession_invalidates_index_and_default_import(self):
        self.import_fields(); eb.build_index(self.root)
        before = eb.fields(self.root)["count"]
        self.assertEqual(before, 2)
        self.supersede_native()
        self.assertTrue(nf.validate(self.root, self.assertions, allow_historical=True))
        with self.assertRaisesRegex(ValueError, "no longer active"):
            nf.build(self.root, self.binding)
        before_import = len(kb.read_records(self.root))
        with self.assertRaisesRegex(ValueError, "no longer active"):
            self.import_fields()
        self.assertEqual(before_import, len(kb.read_records(self.root)))
        with self.assertRaisesRegex(ValueError, "stale|inactive|excluded"):
            eb.fields(self.root)
        eb.build_index(self.root)
        self.assertEqual(eb.fields(self.root)["count"], 0)
        self.assertTrue(eb.doctor(self.root)["ok"])

    def test_cache_native_provenance_tampering_rejected_even_with_rehashed_core(self):
        self.import_fields(); eb.build_index(self.root)
        unit = eb.fields(self.root)["results"][0]
        with closing(sqlite3.connect(self.root / "index" / eb.INDEX)) as conn:
            forged = copy.deepcopy(unit); forged["native_binding"]["plan_sha256"] = "0" * 64
            conn.execute("UPDATE units SET payload=? WHERE chunk_id=?", (eb.encode(forged).decode(), unit["chunk_id"]))
            conn.commit()
        with self.assertRaisesRegex(ValueError, "immutable|Cache|Cached"):
            eb.fields(self.root)
        self.assertFalse(eb.doctor(self.root)["ok"])

    def test_export_new_external_only_and_cli_standard_consumers(self):
        export = self.base / "export.json"
        before = len(kb.read_records(self.root))
        result = nf.export_fields(self.root, self.binding, export)
        self.assertFalse(result["fields_imported"])
        self.assertEqual(before, len(kb.read_records(self.root)))
        for output in (export, self.root / "forbidden.json"):
            with self.assertRaisesRegex(ValueError, "new file outside"):
                nf.export_fields(self.root, self.binding, output)
        cli = [sys.executable, str(ROOT / "scripts/evidence_base.py"), "--root", str(self.root)]
        for args in (["import-assertions", str(export)], ["index"], ["fields"], ["doctor"], ["export-units", "--output", str(self.base / "units.json")]):
            run = subprocess.run(cli + args, capture_output=True, text=True, timeout=30)
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertIsNot(json.loads(run.stdout).get("ok"), False)
        exported = eb.read_json(self.base / "units.json")
        self.assertEqual(len([u for u in exported["units"] if u.get("native_binding")]), 2)

    def test_complete_payload_provenance_rejects_partial_or_unknown_field(self):
        field = copy.deepcopy(self.assertions["fields"][0]); field.pop("reason")
        with self.assertRaisesRegex(ValueError, "complete exact"):
            nf.provenance(self.root, self.assertions, field)

    def test_evaluation_ancestor_rejected_even_for_historical_replay(self):
        # Re-archive the complete chain below an evaluation record. Historical
        # nfb.show supports inactive content, while v4 always excludes eval data.
        source_record, source_path = eb.load_record(self.root, self.source)
        evaluation = kb.add(self.root, source_path, "test://v4/evaluation", kind="evaluation-report")
        source = kb.add(self.root, source_path, "test://v4/evaluation-source", kind="datasheet", derived_from=evaluation)
        sid = eb.parse_pdf(self.root, source, previews=False)["structure_record_id"]
        # Native reports for excluded data are constructed only through explicit
        # historical replay, then archived through the ordinary byte store.
        native_report = nc.build_report(self.root, sid, allow_historical=True)
        native = eb.save_artifact(self.root, native_report, "test://v4/eval-native", "pipeline-run", sid)
        plan = eb.read_json(self.base / "plan.json"); plan["native_run_record_id"] = native
        report = nfb.build(self.root, eb.encode(plan), allow_historical=True)
        binding = eb.save_artifact(self.root, report, "test://v4/eval-binding", "pipeline-run", native)
        for historical in (False, True):
            with self.subTest(historical=historical), self.assertRaisesRegex(ValueError, "Evaluation"):
                nf.build(self.root, binding, allow_historical=historical)


if __name__ == "__main__":
    unittest.main()
