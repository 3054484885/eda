from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from jsonschema import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from verify_jlceda_schematic import ROOT, schematic_summary, validate_report
from test_jlceda_tree import fixture as tree_fixture


REQUEST = dict(session="17", project_uuid="project-1", page_uuid="page-1", cli_version="4.1.117.3627a1cf")


def payload():
    project = tree_fixture()["invocation"]["value"]["before"]
    schematic = project["data"][0]["schematic"]
    page = deepcopy(schematic["page"][0])
    schematic["page"].append(dict(page, uuid="page-2", name="Unopened"))
    component = dict(primitive_id="part-1", component_type="part", designator="U1", name=None, unique_id=None,
                     manufacturer_id="EXACT-MPN-1", sub_part="A", symbol=dict(libraryUuid="lib", uuid="sym"),
                     footprint=None, pins=[dict(primitive_id="pin-1", number="01", name="VIN", no_connected=None),
                                           dict(primitive_id="pin-2", number="", name="", no_connected=True)])
    sample = dict(project=project, project_ready="ready", page=page, document_ready="ready",
                  components=[component], netlist_text='{"components":[],"unparsed":true}')
    return dict(schema_version=1, project_uuid="project-1", page_uuid="page-1", before=sample, after=deepcopy(sample))


def fixture():
    tree = tree_fixture()
    template = json.loads((ROOT / "knowledge/config/jlceda-schematic-template-v1.json").read_text("utf-8"))
    def call(args, value):
        return dict(arguments=args, value=value, result=dict(transport="completed", exit_code=0,
                    stdout=json.dumps(dict(ok=True, value=value)), stderr="", error=None, duration_ms=1))
    docs = [call(args, {"returns": {"type": name}, "isAsync": async_value})
            for args, name, async_value in zip(template["documentation"], template["returns"], template["async"])]
    value = payload()
    return dict(schema_version=1, kind="jlceda-schematic-observation", request=REQUEST.copy(), tree_report=tree,
                documentation=docs, host_template_sha256=template["sha256"],
                invocation=call(["invoke", "--session", "17", "--code", template["source"], "--args",
                                 json.dumps(dict(project_uuid="project-1", page_uuid="page-1")), "--timeout", "1000"], value),
                binary_sha256_after_invoke="a" * 64, summary=schematic_summary(value, REQUEST),
                state="observed", error=None, limits=["Synthetic only; not engineering verification"])


class SchematicTests(unittest.TestCase):
    def test_partial_pages_and_unknown_are_preserved(self):
        result = validate_report(fixture())["summary"]
        self.assertEqual(result["expected_page_uuids"], ["page-1", "page-2"])
        self.assertEqual(result["unobserved_page_uuids"], ["page-2"])
        self.assertEqual(result["unknown_no_connected_count"], 1)
        self.assertEqual(result["empty_pin_number_count"], 1)
        self.assertEqual(result["physical_pin_coverage"], "not-established")
        self.assertEqual(result["network_verification"], "not-run")

    def test_multipart_designators_and_stacked_pin_numbers_are_not_merged(self):
        value = payload()
        part = value["before"]["components"][0]
        part["pins"][1]["number"] = "01"
        value["before"]["components"].append(dict(deepcopy(part), primitive_id="part-2", sub_part="B"))
        value["after"] = deepcopy(value["before"])
        summary = schematic_summary(value, REQUEST)
        self.assertEqual(summary["component_count"], 2)
        self.assertEqual(summary["pin_count"], 4)

    def test_empty_inventory_and_empty_netlist_do_not_prove_completeness(self):
        value = payload()
        value["before"]["components"] = []
        value["before"]["netlist_text"] = ""
        value["after"] = deepcopy(value["before"])
        summary = schematic_summary(value, REQUEST)
        self.assertEqual(summary["component_count"], 0)
        self.assertEqual(summary["netlist_state"], "unavailable")
        self.assertEqual(summary["whole_project_coverage"], "not-established")

    def test_scope_membership_focus_identity_and_duplicate_primitives_rejected(self):
        changes = [lambda s: s["page"].update(uuid="other"),
                   lambda s: s["page"].update(parentSchematicUuid="other"),
                   lambda s: s["page"].update(name="conflicting"),
                   lambda s: s["project"]["data"][0]["schematic"].update(page=[]),
                   lambda s: s["components"].append(deepcopy(s["components"][0])),
                   lambda s: s["components"][0]["pins"].append(deepcopy(s["components"][0]["pins"][0]))]
        for change in changes:
            value = payload(); change(value["before"]); value["after"] = deepcopy(value["before"])
            with self.assertRaises((ValueError, ValidationError)): schematic_summary(value, REQUEST)
        value = payload(); value["after"]["components"][0]["manufacturer_id"] = "different"
        with self.assertRaises(ValueError): schematic_summary(value, REQUEST)

    def test_observed_local_symbol_namespace_and_unassigned_footprint_preserved(self):
        value = payload(); component = value['before']['components'][0]
        component['symbol']['libraryUuid'] = ''; component['footprint'] = {'uuid': ''}
        value['after'] = deepcopy(value['before'])
        self.assertEqual(schematic_summary(value, REQUEST)['component_count'], len(value['before']['components']))
        for invalid in ({'uuid': 'other'}, {}, {'uuid': '', 'libraryUuid': ''}, {'uuid': '', 'extra': 1}):
            bad = deepcopy(value); bad['before']['components'][0]['footprint'] = invalid; bad['after'] = deepcopy(bad['before'])
            with self.assertRaises((ValueError, ValidationError)): schematic_summary(bad, REQUEST)

    def test_types_and_missing_fields_reject_false_unknown_conversions(self):
        changes = [lambda s: s.update(document_ready=False),
                   lambda s: s.update(netlist_text=None),
                   lambda s: s["components"][0].update(designator=12),
                   lambda s: s["components"][0].update(footprint={"uuid": "missing-library"}),
                   lambda s: s["components"][0]["pins"][0].update(no_connected=0),
                   lambda s: s["components"][0]["pins"][0].update(number=1),
                   lambda s: s["components"][0]["pins"][0].pop("no_connected"),
                   lambda s: s.update(nets=[])]
        for change in changes:
            value = payload(); change(value["before"]); value["after"] = deepcopy(value["before"])
            with self.assertRaises((ValueError, ValidationError)): schematic_summary(value, REQUEST)

    def test_summary_captured_response_and_parameter_tampering_rejected(self):
        changes = [lambda r: r["summary"].update(unobserved_page_uuids=[]),
                   lambda r: r["summary"].update(whole_project_coverage="complete"),
                   lambda r: r["invocation"]["value"]["before"].update(netlist_text="tampered"),
                   lambda r: r["invocation"]["arguments"].__setitem__(6, '{"project_uuid":"project-1","page_uuid":"wrong"}'),
                   lambda r: r["documentation"][0]["arguments"].append("--unknown"),
                   lambda r: r["documentation"][0]["value"].update(isAsync=False)]
        for change in changes:
            report = fixture(); change(report)
            with self.assertRaises((ValueError, ValidationError)): validate_report(report)

    def test_transport_failure_keeps_null_parsed_value_and_incomplete(self):
        report = fixture()
        report["invocation"]["result"].update(transport="timeout", exit_code=None)
        report.update(state="incomplete", summary=None, error="Timed out; no retry")
        with self.assertRaises(ValueError): validate_report(report)
        report["invocation"]["value"] = None
        self.assertEqual(validate_report(report)["state"], "incomplete")

    def test_documentation_failure_stops_calls_before_invoke(self):
        report = fixture()
        item = report["documentation"][0]
        item["result"].update(transport="spawn-error", exit_code=None)
        item["value"] = None
        report.update(documentation=[item], invocation=None, binary_sha256_after_invoke=None,
                      state="incomplete", summary=None, error="Documentation unavailable")
        self.assertEqual(validate_report(report)["state"], "incomplete")
        report["documentation"].append(deepcopy(item))
        with self.assertRaises(ValueError): validate_report(report)

    def test_number_forms_not_python_boolean_aliases(self):
        for version in (1.0,):
            value = payload(); value["schema_version"] = version
            self.assertEqual(schematic_summary(value, REQUEST)["pin_count"], 2)
        for version in (True, 1.2):
            value = payload(); value["schema_version"] = version
            with self.assertRaises((ValueError, ValidationError)): schematic_summary(value, REQUEST)

    def test_optimized_cli_checks_actual_serialized_fixture(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "report.json"
            path.write_text(json.dumps(fixture()), encoding="utf-8")
            result = subprocess.run([sys.executable, "-O", str(ROOT / "scripts/verify_jlceda_schematic.py"), "--report", str(path)],
                                    cwd=ROOT, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["state"], "observed")


if __name__ == "__main__":
    unittest.main()
