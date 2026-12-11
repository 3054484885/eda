from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
import subprocess
import tempfile
import unittest
from jsonschema import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from verify_jlceda_tree import ROOT, tree_summary, validate_report
from test_jlceda_probe import fixture as preflight_fixture


def payload():
    project = {"uuid": "project-1", "itemType": "Project", "name": "synthetic", "friendlyName": "Synthetic", "data": [
        {"itemType": "Board", "name": "B1", "parentProjectUuid": "project-1",
         "schematic": {"itemType": "Schematic", "uuid": "sch-1", "name": "SCH", "parentProjectUuid": "project-1", "page": [
             {"itemType": "Schematic Page", "uuid": "page-1", "name": "P1", "parentSchematicUuid": "sch-1"}]},
         "pcb": {"itemType": "PCB", "uuid": "pcb-1", "name": "PCB", "parentProjectUuid": "project-1"}},
        {"itemType": "Panel", "uuid": "panel-1", "name": "Panel", "parentProjectUuid": "project-1"}]}
    return {"schema_version": 1, "project_uuid": "project-1", "ready_before": "ready", "ready_after": "ready",
            "before": project, "after": deepcopy(project)}


def response(item, value):
    item["value"] = value
    item["stdout"] = json.dumps({"ok": True, "value": value})
    item["stdout_sha256"] = hashlib.sha256(item["stdout"].encode()).hexdigest()


def fixture():
    preflight = preflight_fixture()
    response(preflight["observations"][1], {"connected": True, "versionMatch": True})
    response(preflight["observations"][2], [{"sessionId": "17"}])
    response(preflight["observations"][3], {"callPath": "dmt_Project", "methods": [
        {"name": "getCurrentProjectInfo"}, {"name": "getReadyState"}]})
    preflight["summary"].update(connection="ready", session_inventory="observed")
    template = json.loads((ROOT / "knowledge/config/jlceda-project-tree-template-v1.json").read_text("utf-8"))
    value = payload()
    return {"schema_version": 1, "kind": "jlceda-project-tree-observation", "adapter_version": "0.1.0",
        "request": {"session": "17", "project_uuid": "project-1", "cli_version": "4.1.117.3627a1cf"},
        "host_template_sha256": template["sha256"], "preflight": preflight,
        "invocation": {"arguments": ["invoke", "--session", "17", "--code", template["source"],
            "--args", '{"project_uuid":"project-1"}', "--timeout", "1000"],
            "result": {"transport": "completed", "exit_code": 0, "stdout": json.dumps({"ok": True, "value": value}),
                       "stderr": "", "error": None, "duration_ms": 1}, "value": value},
        "summary": tree_summary(value, "project-1"), "binary_sha256_after_invoke": "a" * 64,
        "state": "observed", "error": None, "limits": ["Synthetic only."]}


class TreeObservationTests(unittest.TestCase):
    def test_valid_counts_and_empty_tree_do_not_assert_electrical_coverage(self):
        report = fixture()
        self.assertEqual(validate_report(report)["summary"]["counts"], dict(boards=1, schematics=1, pages=1, pcbs=1, panels=1))
        value = payload(); value["before"]["data"] = []; value["after"]["data"] = []
        self.assertEqual(tree_summary(value, "project-1")["electrical_content"], "unknown")

    def test_observed_null_pcb_is_distinct_from_missing_or_malformed(self):
        value = payload(); value['before']['data'][0]['pcb'] = None; value['after'] = deepcopy(value['before'])
        self.assertEqual(tree_summary(value, 'project-1')['counts']['pcbs'], 0)
        for invalid in ({}, False, [], {'itemType': 'PCB'}):
            bad = deepcopy(value); bad['before']['data'][0]['pcb'] = invalid; bad['after'] = deepcopy(bad['before'])
            with self.assertRaises(ValueError): tree_summary(bad, 'project-1')
        del value['before']['data'][0]['pcb']; value['after'] = deepcopy(value['before'])
        with self.assertRaises(ValueError): tree_summary(value, 'project-1')

    def test_schema_number_forms_match_javascript_but_bool_is_rejected(self):
        from verify_jlceda_probe import strict_loads
        for literal in ("1.0", "1e0"):
            report = fixture()
            text = report["invocation"]["result"]["stdout"].replace('"schema_version": 1', '"schema_version": ' + literal)
            report["invocation"]["result"]["stdout"] = text
            report["invocation"]["value"] = strict_loads(text)["value"]
            self.assertEqual(validate_report(report)["state"], "observed")
        for number in (True, 1.5):
            value = payload(); value["schema_version"] = number
            with self.assertRaises(ValueError): tree_summary(value, "project-1")

    def test_invoke_after_disconnection_or_missing_duplicate_unknown_session_rejected(self):
        for sessions in ([{"sessionId": "other"}], [{}], [{"sessionId": "17"}, {"sessionId": "17"}]):
            report = fixture(); response(report["preflight"]["observations"][2], sessions)
            with self.assertRaises(ValueError): validate_report(report)
        report = fixture(); response(report["preflight"]["observations"][1], {"connected": False, "versionMatch": None})
        report["preflight"]["summary"].update(connection="unavailable", session_inventory="unavailable")
        with self.assertRaises(ValueError): validate_report(report)

    def test_incomplete_no_invoke_is_valid_only_if_preflight_prevents_read(self):
        report = fixture(); report.update(invocation=None, summary=None, binary_sha256_after_invoke=None, state="incomplete", error="failed preflight")
        with self.assertRaises(ValueError): validate_report(report)
        response(report["preflight"]["observations"][2], [])
        self.assertEqual(validate_report(report)["coverage"], "not-run")

    def test_template_and_target_or_budget_changes_rejected(self):
        for index, text in ((2, "other"), (4, "return malicious();"), (6, '{"project_uuid":"other"}'), (8, "1")):
            report = fixture(); report["invocation"]["arguments"][index] = text
            with self.assertRaises(ValueError): validate_report(report)
        report = fixture(); report["host_template_sha256"] = "b" * 64
        with self.assertRaises(ValueError): validate_report(report)

    def test_wrong_types_identity_missing_lists_and_parent_mismatch_rejected(self):
        for mutate in (
            lambda p: p.update(itemType=["Project"]), lambda p: p.update(data=None),
            lambda p: p["data"][0]["schematic"].pop("page"),
            lambda p: p["data"][0]["pcb"].update(parentProjectUuid="other"),
            lambda p: p["data"][1].update(uuid="pcb-1"),
            lambda p: p["data"][0]["schematic"]["page"][0].update(parentSchematicUuid="other")):
            value = payload(); mutate(value["before"]); value["after"] = deepcopy(value["before"])
            with self.assertRaises(ValueError): tree_summary(value, "project-1")

    def test_changed_tree_and_wrong_summary_cannot_pass(self):
        report = fixture(); report["summary"]["counts"]["pages"] = 999
        with self.assertRaises(ValueError): validate_report(report)
        report = fixture(); report["invocation"]["value"]["after"]["data"] = []
        report["invocation"]["result"]["stdout"] = json.dumps({"ok": True, "value": report["invocation"]["value"]})
        with self.assertRaises(ValueError): validate_report(report)

    def test_forged_parsed_value_cannot_hide_in_incomplete_report(self):
        report = fixture(); report["invocation"]["value"]["before"]["name"] = "forged"
        report.update(state="incomplete", summary=None, error="invented")
        with self.assertRaises(ValueError): validate_report(report)

    def test_timeout_and_binary_change_do_not_claim_observed(self):
        for change in (lambda r: r["invocation"]["result"].update(transport="timeout"),
                       lambda r: r.update(binary_sha256_after_invoke="b" * 64)):
            report = fixture(); change(report)
            with self.assertRaises(ValueError): validate_report(report)
            report.update(state="incomplete", summary=None, error="not verified")
            with self.assertRaises(ValueError): validate_report(report)
            report["invocation"]["value"] = None
            self.assertEqual(validate_report(report)["state"], "incomplete")

    def test_request_trailing_newlines_rejected_even_with_matching_inventory(self):
        for field in ("session", "project_uuid", "cli_version"):
            for suffix in ("\n", "\r\n"):
                report = fixture(); report["request"][field] += suffix
                if field == "session":
                    response(report["preflight"]["observations"][2], [{"sessionId": report["request"][field]}])
                    report["invocation"]["arguments"][2] = report["request"][field]
                with self.assertRaises((ValueError, ValidationError)): validate_report(report)

    def test_roundtrip_uses_existing_immutable_store_and_refuses_existing_run(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as folder:
            directory = Path(folder)
            report = directory / "report.json"
            report.write_text(json.dumps(fixture()), encoding="utf-8")
            run = directory / "restore-test"
            command = [sys.executable, "-O", str(ROOT / "scripts/verify_jlceda_tree_roundtrip.py"),
                       "--report", str(report), "--run-dir", str(run)]
            result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(result.returncode, 0, result.stderr)
            summary = json.loads(result.stdout)
            self.assertTrue(summary["source_bytes_equal"] and summary["state_preserved"])
            self.assertEqual(summary["search_units"], 0)
            self.assertTrue(summary["original_doctor_ok"] and summary["restored_doctor_ok"])
            second = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
            self.assertNotEqual(second.returncode, 0)
            self.assertIn("Run directory already exists", second.stderr)


if __name__ == "__main__":
    unittest.main()
