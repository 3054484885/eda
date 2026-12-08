"""Candidate fields remain evidence, not eligible design bounds, across consumers."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import evidence_base as eb
import kb
import module_evidence as me
import native_stat_candidates as native
import range_constraints as ranges
from enet_module_store import import_candidate
from verify_jlceda_enet import normalize_source


class NativeBindingConsumerTests(unittest.TestCase):
    def test_source_bound_native_candidates_do_not_enter_design_arithmetic(self):
        import pymupdf as fitz
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            store = folder / "knowledge"
            path = folder / "synthetic.pdf"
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
                pdf.save(path)
            source = kb.add(store, path, "synthetic://r20/consumer/source", kind="datasheet",
                            metadata=dict(manufacturer="Synthetic", mpn="CANDIDATE", package="QFN-4", revision="A"))
            structure = eb.parse_pdf(store, source, previews=False)["structure_record_id"]
            native_id = native.propose(store, structure, folder / "native.json")["run_record_id"]
            document, _ = eb.load_structure(store, structure)
            page = document["pages"][0]
            heading = next(b for b in page["blocks"] if b["text"] == "Recommended Operating Conditions")
            condition = next(b for b in page["blocks"] if b["text"] == "temperature: 25 degC")
            table = page["tables"][0]
            anchor = lambda b: dict(page=1, block_id=b["id"], quote=b["text"])
            plan = dict(schema_version=1, kind="native-field-binding-plan", plan_id="synthetic-consumer",
                        native_run_record_id=native_id, bindings=[
                            dict(field="supply_voltage_" + role, page=1, table_id=table["id"], row_index=1,
                                 statistic=statistic, parameter_column=0, category="recommended",
                                 category_evidence=anchor(heading), condition_evidence=[anchor(condition)])
                            for role, statistic in [("minimum", "MIN"), ("maximum", "MAX")]])
            plan_path = folder / "plan.json"
            plan_path.write_bytes(eb.encode(plan))
            output, fields_path = folder / "report.json", folder / "assertions.json"
            command = [sys.executable, str(ROOT / "scripts/native_field_bindings.py"), "--root", str(store),
                       "propose", "--plan", str(plan_path), "--output", str(output), "--fields", str(fields_path)]
            process = subprocess.run(command, capture_output=True, cwd=ROOT, timeout=120)
            self.assertEqual(process.returncode, 0, process.stdout.decode("utf-8", errors="replace")
                             + process.stderr.decode("utf-8", errors="replace"))
            field_id = eb.import_assertions(store, fields_path)["record_id"]
            assertions = eb.read_json(fields_path)
            self.assertEqual([f["value_state"] for f in assertions["fields"]], ["known", "known"])
            # This is a declared synthetic module, not an EDA export or hardware result.
            enet = dict(version="2.0.0", components={"part": dict(
                props={"Unique ID": "part", "Designator": "U1", "Maker": "Synthetic",
                       "MPN": "CANDIDATE", "Package": "QFN-4"},
                pinInfoMap={"1": dict(name="VIN", number="1", net="VIN", props={}),
                            "2": dict(name="GND", number="2", net="GND", props={})})},
                designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
            enet_path = folder / "synthetic-enet.json"
            enet_path.write_bytes(eb.encode(normalize_source(json.dumps(enet))))
            candidate = import_candidate(store, enet_path, ["part"], "synthetic://r20/consumer/enet",
                                         "Synthetic consumer gate, not host output")["candidate_record_id"]
            module_plan = dict(schema_version=1, kind="module-evidence-plan", binding_id="r20-consumer",
                               candidate_record_id=candidate, links=[
                                   dict(component_id="part", pin_id=None, field_record_id=field_id, field_index=i,
                                        identity_properties=dict(manufacturer="Maker", mpn="MPN", package="Package"))
                                   for i in range(2)])
            module_plan_path = folder / "module-plan.json"
            module_plan_path.write_bytes(eb.encode(module_plan))
            packet_id = me.import_packet(store, module_plan_path)["packet_record_id"]
            bounds = dict(lower=dict(association_index=0, expected_field="supply_voltage_minimum"),
                          upper=dict(association_index=1, expected_field="supply_voltage_maximum"))
            result = ranges.qualify_evidence(store, packet_id, "part", bounds, assertions["fields"][0]["conditions"])
            self.assertEqual(result["available"], {"lower": None, "upper": None})
            for side in ("lower", "upper"):
                qualification = result["qualifications"][side]
                self.assertFalse(qualification["eligible"])
                self.assertEqual(qualification["reason_codes"], ["semantic-support-incomplete"])
                self.assertEqual(qualification["association"]["association_state"], "exact-identities")
            # Exact values, matching conditions and identities still cannot bypass missing semantic support.


if __name__ == "__main__":
    unittest.main()
