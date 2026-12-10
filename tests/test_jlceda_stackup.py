from copy import deepcopy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from jsonschema import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from verify_jlceda_stackup import ROOT, stackup_summary, validate_report
from test_jlceda_tree import fixture as tree_fixture


def payload():
    project = tree_fixture()["invocation"]["value"]["before"]
    pcb = deepcopy(project["data"][0]["pcb"])
    layers = [dict(id=i, name=str(i), type="PLANE" if i == 16 else "SIGNAL", layerStatus=2 if i == 15 else 1) for i in (1, 15, 16, 2)]
    layers.append(dict(id=17, name="unused", type="SIGNAL", layerStatus=0))
    physical = []
    for index, layer in enumerate(layers[:-1]):
        physical.append(dict(layerId=layer["id"], layerName=layer["name"], layerType=layer["type"], kind="copper", material="Cu",
                             thickness=0.035, permittivity=0, lossTangent=0, isKeepIsland=False, zIndex=index * 2))
        if index < 3:
            physical.append(dict(layerId=101+index, layerName="core", layerType="DIELECTRIC", kind="dielectric", material="FR4",
                                 thickness=0.45, permittivity=4.2, lossTangent=0.02, isKeepIsland=False, zIndex=index * 2 + 1))
    sample = dict(project=project, project_ready="ready", pcb=pcb, document_ready="ready", layers=layers,
                  stackup=dict(layers=physical, totalThickness=1.6, unit="mm"))
    return dict(schema_version=1, project_uuid="project-1", pcb_uuid="pcb-1", before=sample, after=deepcopy(sample))


def fixture():
    tree = tree_fixture()
    request = dict(tree["request"], pcb_uuid="pcb-1")
    template = json.loads((ROOT / "knowledge/config/jlceda-stackup-template-v1.json").read_text("utf-8"))
    def call(args, value):
        return dict(arguments=args, value=value, result=dict(transport="completed", exit_code=0, stdout=json.dumps(dict(ok=True, value=value)),
                                                           stderr="", error=None, duration_ms=1))
    docs = [call(args, {"returns": {"type": name}, "isAsync": True}) for args, name in zip(template["documentation"], template["returns"])]
    value = payload()
    return dict(schema_version=1, kind="jlceda-stackup-observation", request=request, tree_report=tree, documentation=docs,
                host_template_sha256=template["sha256"],
                invocation=call(["invoke", "--session", "17", "--code", template["source"], "--args",
                                 json.dumps({"project_uuid": "project-1", "pcb_uuid": "pcb-1"}), "--timeout", "1000"], value),
                binary_sha256_after_invoke="a" * 64, summary=stackup_summary(value, request), state="observed", error=None,
                limits=["Synthetic only; no engineering validation."])


class StackupTests(unittest.TestCase):
    def test_unit_whitespace_matches_ecmascript_without_normalizing_units(self):
        for text in ("\ufeff", " \u3000\u2028"):
            value = payload(); value["before"]["stackup"]["unit"] = text; value["after"] = deepcopy(value["before"])
            with self.assertRaises(ValueError): stackup_summary(value, fixture()["request"])
        value = payload(); value["before"]["stackup"]["unit"] = "\u0085"; value["after"] = deepcopy(value["before"])
        self.assertEqual(stackup_summary(value, fixture()["request"])["unit"], "\u0085")

    def test_nonfinite_material_numbers_cannot_become_known_measurements(self):
        for number in (float('nan'), float('inf'), float('-inf')):
            value = payload(); value["before"]["stackup"]["layers"][0]["thickness"] = number
            value["after"] = deepcopy(value["before"])
            with self.assertRaises((ValueError, ValidationError)): stackup_summary(value, fixture()["request"])

    def test_hidden_and_plane_copper_are_included_unused_excluded(self):
        report = fixture()
        summary = validate_report(report)["summary"]
        self.assertEqual(summary["active_copper_layer_ids"], [1, 15, 16, 2])
        self.assertEqual(summary["copper_layer_count"], 4)
        self.assertEqual(summary["material_properties"], "unverified")

    def test_missing_order_duplicate_type_and_identity_conflicts_rejected(self):
        mutations = [lambda s: s["layers"][0].update(layerStatus=0), lambda s: s["layers"][0].update(id=True),
                     lambda s: s["layers"].append(deepcopy(s["layers"][0])), lambda s: s["layers"][0].update(layerStatus=True),
                     lambda s: s["stackup"]["layers"][0].update(layerType="SILKSCREEN"),
                     lambda s: s["stackup"]["layers"][1].update(layerId=1),
                     lambda s: s["stackup"]["layers"][1].update(zIndex=0), lambda s: s["stackup"]["layers"].reverse(),
                     lambda s: s["stackup"]["layers"][0].update(thickness=-1), lambda s: s["stackup"].update(unit=" "),
                     lambda s: s["stackup"]["layers"][0].update(isKeepIsland=0), lambda s: s["project"].update(data=[]),
                     lambda s: s["pcb"].update(name="conflicting"), lambda s: s["pcb"].update(uuid="other")]
        request = fixture()["request"]
        for mutate in mutations:
            value = payload(); mutate(value["before"]); value["after"] = deepcopy(value["before"])
            with self.assertRaises((ValueError, ValidationError)): stackup_summary(value, request)

    def test_math_integer_schema_forms_accept_but_bool_and_fraction_refuse(self):
        request = fixture()["request"]
        for number in (1, 1.0):
            value = payload(); value["schema_version"] = number
            self.assertEqual(stackup_summary(value, request)["copper_layer_count"], 4)
        for number in (True, 1.5):
            value = payload(); value["schema_version"] = number
            with self.assertRaises((ValueError, ValidationError)): stackup_summary(value, request)

    def test_changed_stack_and_forged_summary_cannot_pass(self):
        report = fixture(); report["summary"]["copper_layer_count"] = 2
        with self.assertRaises(ValueError): validate_report(report)
        report = fixture(); report["invocation"]["value"]["after"]["stackup"]["totalThickness"] = 2
        report["invocation"]["result"]["stdout"] = json.dumps(dict(ok=True, value=report["invocation"]["value"]))
        with self.assertRaises(ValueError): validate_report(report)

    def test_identity_and_fixed_command_template_rejected_if_changed(self):
        for field in ("session", "project_uuid", "pcb_uuid", "cli_version"):
            report = fixture(); report["request"][field] += "\n"
            with self.assertRaises((ValueError, ValidationError)): validate_report(report)
        for index in (2, 4, 6, 8):
            report = fixture(); report["invocation"]["arguments"][index] = "forged"
            with self.assertRaises(ValueError): validate_report(report)
        report = fixture(); report["tree_report"]["request"]["session"] = "18"
        with self.assertRaises(ValueError): validate_report(report)

    def test_timeout_and_binary_change_require_null_parsed_value(self):
        for mutate in (lambda r: r["invocation"]["result"].update(transport="timeout", exit_code=None),
                       lambda r: r.update(binary_sha256_after_invoke="b" * 64)):
            report = fixture(); mutate(report); report.update(state="incomplete", summary=None, error="failed")
            with self.assertRaises(ValueError): validate_report(report)
            report["invocation"]["value"] = None
            self.assertEqual(validate_report(report)["state"], "incomplete")

    def test_docs_cannot_be_missing_swapped_forged_or_continued_after_failure(self):
        report = fixture(); report["documentation"].pop()
        with self.assertRaises(ValueError): validate_report(report)
        report = fixture(); report["documentation"].reverse()
        with self.assertRaises(ValueError): validate_report(report)
        report = fixture(); report["documentation"][0]["value"]["returns"]["type"] = "invented"
        with self.assertRaises(ValueError): validate_report(report)
        report = fixture(); report["documentation"][0]["result"].update(transport="timeout", exit_code=None)
        report["documentation"][0]["value"] = None
        with self.assertRaises(ValueError): validate_report(report)
        report["documentation"] = report["documentation"][:1]
        report.update(invocation=None, binary_sha256_after_invoke=None, state="incomplete", summary=None, error="docs failed")
        self.assertEqual(validate_report(report)["state"], "incomplete")

    def test_incomplete_report_cannot_hide_forged_parsed_value(self):
        report = fixture(); report["invocation"]["value"]["before"]["pcb"]["name"] = "fake"
        report.update(state="incomplete", summary=None, error="fake")
        with self.assertRaises(ValueError): validate_report(report)

    def test_stackup_archive_restore_and_existing_run_refusal(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as folder:
            run = Path(folder); source = run / "report.json"
            source.write_text(json.dumps(fixture()), encoding="utf-8")
            args = [sys.executable, "-O", str(ROOT / "scripts/verify_jlceda_stackup_roundtrip.py"), "--report", str(source), "--run-dir", str(run / "roundtrip")]
            result = subprocess.run(args, capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(result.returncode, 0,
                             f"exit={result.returncode}\nstdout={result.stdout}\nstderr={result.stderr}")
            summary = json.loads(result.stdout)
            self.assertEqual(summary["search_units"], 0)
            self.assertTrue(summary["source_bytes_equal"] and summary["state_preserved"] and summary["restored_doctor_ok"])
            self.assertNotEqual(subprocess.run(args, capture_output=True).returncode, 0)


if __name__ == "__main__":
    unittest.main()
