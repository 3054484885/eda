"""Real synthetic PDF -> native JSON -> module consumers; no host or accuracy claims."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import evidence_base as eb
import kb
import module_evidence as me
import native_field_bindings as bindings
import native_fields as native_fields
import native_stat_candidates as native
import range_constraints as ranges
from enet_module_store import import_candidate
from verify_jlceda_enet import normalize_source


def create_fixture(folder):
    import pymupdf as fitz
    store, pdf_path = folder / "knowledge", folder / "synthetic.pdf"
    with fitz.open() as pdf:
        page = pdf.new_page(width=600, height=400)
        page.insert_text((25, 50), "Recommended Operating Conditions", fontsize=10)
        page.insert_text((25, 75), "temperature: 25 degC", fontsize=9)
        for x in [20, 230, 310, 390, 480, 570]:
            page.draw_line((x, 100), (x, 160))
        for y in [100, 130, 160]:
            page.draw_line((20, y), (570, y))
        for y, row in [(120, ["PARAMETER", "MIN", "TYP", "MAX", "UNIT"]),
                       (150, ["Supply voltage", "1.2", "1.25", "1.3", "V"])]:
            for x, text in zip([25, 250, 330, 410, 500], row):
                page.insert_text((x, y), text, fontsize=9)
        pdf.save(pdf_path)
    source = kb.add(store, pdf_path, "synthetic://r21/consumer/source", kind="datasheet",
                    license="Synthetic-only", metadata=dict(
                        manufacturer="Synthetic", mpn="CANDIDATE", package="QFN-4", revision="A"))
    structure = eb.parse_pdf(store, source, previews=False)["structure_record_id"]
    native_id = native.propose(store, structure, folder / "native.json")["run_record_id"]
    document, _ = eb.load_structure(store, structure)
    page = document["pages"][0]
    heading = next(b for b in page["blocks"] if b["text"] == "Recommended Operating Conditions")
    condition = next(b for b in page["blocks"] if b["text"] == "temperature: 25 degC")
    ref = lambda b: dict(page=1, block_id=b["id"], quote=b["text"])
    plan = dict(schema_version=1, kind="native-field-binding-plan", plan_id="r21-synthetic-consumer",
                native_run_record_id=native_id, bindings=[
                    dict(field="supply_voltage_" + role, page=1, table_id=page["tables"][0]["id"],
                         row_index=1, statistic=statistic, parameter_column=0, category="recommended",
                         category_evidence=ref(heading), condition_evidence=[ref(condition)])
                    for role, statistic in [("minimum", "MIN"), ("maximum", "MAX")]])
    path = folder / "bindings-plan.json"
    path.write_bytes(eb.encode(plan))
    binding_id = bindings.propose(store, path, folder / "bindings.json", folder / "v3.json")["run_record_id"]
    assertions = native_fields.build(store, binding_id)
    field_path = folder / "v4.json"
    field_path.write_bytes(eb.encode(assertions))
    field_id = eb.import_assertions(store, field_path)["record_id"]
    enet = dict(version="2.0.0", components={"part": dict(
        props={"Unique ID": "part", "Designator": "U1", "Maker": "Synthetic",
               "MPN": "CANDIDATE", "Package": "QFN-4"},
        pinInfoMap={"1": dict(name="VIN", number="1", net="VIN", props={}),
                    "2": dict(name="GND", number="2", net="GND", props={})})},
        designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
    enet_path = folder / "synthetic-enet.json"
    enet_path.write_bytes(eb.encode(normalize_source(json.dumps(enet))))
    candidate = import_candidate(store, enet_path, ["part"], "synthetic://r21/consumer/enet",
                                 "Synthetic fixture; not host export")["candidate_record_id"]
    module_plan = dict(schema_version=1, kind="module-evidence-plan", binding_id="r21-consumer",
                       candidate_record_id=candidate, links=[
                           dict(component_id="part", pin_id=None, field_record_id=field_id, field_index=i,
                                identity_properties=dict(manufacturer="Maker", mpn="MPN", package="Package"))
                           for i in range(2)])
    module_path = folder / "module-plan.json"
    module_path.write_bytes(eb.encode(module_plan))
    packet_id = me.import_packet(store, module_path)["packet_record_id"]
    return dict(store=store, source=source, structure=structure, native_id=native_id,
                binding_id=binding_id, assertions=assertions, field_id=field_id, field_path=field_path,
                module_plan=module_plan, packet_id=packet_id)


def supersede_native(folder, f):
    old, path = eb.load_record(f["store"], f["native_id"])
    # New revision through ingestion; the original record/object remain immutable.
    return kb.add(f["store"], path, "synthetic://r21/new-native-revision", kind="pipeline-run",
                  derived_from=f["structure"], license=old["license"], supersedes=[f["native_id"]])


class NativeV4ConsumerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.f = create_fixture(self.folder)
        self.store = self.f["store"]

    def qualify(self, **kwargs):
        bounds = dict(lower=dict(association_index=0, expected_field="supply_voltage_minimum"),
                      upper=dict(association_index=1, expected_field="supply_voltage_maximum"))
        return ranges.qualify_evidence(self.store, self.f["packet_id"], "part", bounds,
                                       self.f["assertions"]["fields"][0]["conditions"], **kwargs)

    def test_native_chain_enters_packet_but_not_design_arithmetic(self):
        resolved = me.resolve_packet(self.store, self.f["packet_id"])
        packet = resolved["packet"]
        self.assertTrue(resolved["provenance"]["dependencies_active"])
        deps = {d["record_id"] for d in packet["dependencies"]}
        self.assertTrue({self.f[k] for k in ["source", "structure", "native_id", "binding_id", "field_id"]} <= deps)
        report = bindings.show(self.store, self.f["binding_id"])["report"]
        for i, association in enumerate(packet["associations"]):
            unit = association["field_unit"]
            self.assertEqual(unit["assertion_schema_version"], 4)
            self.assertEqual(unit["native_binding"]["binding"], report["plan"]["bindings"][i])
            self.assertEqual(unit["native_binding"]["diagnostic"], report["diagnostics"][i])
            self.assertEqual(unit["native_binding"]["binding_run_record_id"], self.f["binding_id"])
        qualified = self.qualify()
        self.assertEqual(qualified["available"], {"lower": None, "upper": None})
        for side in ("lower", "upper"):
            self.assertEqual(qualified["qualifications"][side]["reason_codes"], ["semantic-support-incomplete"])

    def test_native_only_revision_expires_all_default_consumers_and_keeps_explicit_history(self):
        original = me.resolve_packet(self.store, self.f["packet_id"])["packet"]
        eb.build_index(self.store)
        before = eb.fields(self.store)
        self.assertEqual(sum(u["record_id"] == self.f["field_id"] for u in before["results"]), 2)
        supersede_native(self.folder, self.f)
        active = {r["record_id"] for r in eb.active_records(eb.verified_records(self.store))}
        self.assertIn(self.f["structure"], active)
        self.assertFalse({self.f[k] for k in ("native_id", "binding_id", "field_id")} & active)
        self.assertTrue(eb.validate_assertions(self.store, self.f["assertions"]))  # Content, not active eligibility.
        with self.assertRaises(ValueError):
            eb.import_assertions(self.store, self.f["field_path"])
        for operation in (lambda: eb.fields(self.store),
                          lambda: me.resolve_packet(self.store, self.f["packet_id"]),
                          lambda: self.qualify()):
            with self.assertRaises(ValueError):
                operation()
        eb.build_index(self.store)
        self.assertFalse(any(u["record_id"] == self.f["field_id"] for u in eb.fields(self.store)["results"]))
        historical = me.resolve_packet(self.store, self.f["packet_id"], require_active=False)
        self.assertEqual(historical["packet"], original)
        self.assertFalse(historical["provenance"]["dependencies_active"])
        self.assertEqual(self.qualify(require_active=False)["available"], {"lower": None, "upper": None})

    def test_wrong_field_parent_or_license_cannot_enter_module(self):
        path = self.f["field_path"]
        for parent, license in [(self.f["structure"], "Synthetic-only"), (self.f["binding_id"], "wrong-license")]:
            forged = kb.add(self.store, path, "synthetic://r21/forged/" + parent + license,
                            kind="field-assertions", derived_from=parent, license=license)
            plan = copy.deepcopy(self.f["module_plan"])
            plan["links"][0]["field_record_id"] = forged
            with self.assertRaises(ValueError):
                me.build_packet(self.store, eb.encode(plan))

    def test_backup_restore_preserves_module_and_native_provenance(self):
        eb.build_index(self.store)
        original = me.resolve_packet(self.store, self.f["packet_id"])
        units = eb.fields(self.store)["results"]
        archive, restored = self.folder / "backup.zip", self.folder / "restored"
        eb.backup(self.store, archive)
        eb.restore(archive, restored)
        eb.build_index(restored)
        self.assertEqual(me.resolve_packet(restored, self.f["packet_id"]), original)
        self.assertEqual(eb.fields(restored)["results"], units)
        self.assertTrue(eb.doctor(restored)["ok"])


if __name__ == "__main__":
    unittest.main()
