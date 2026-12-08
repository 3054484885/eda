from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
import unittest
from jsonschema import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from verify_jlceda_probe import OPERATIONS, strict_loads, validate_report


def fixture():
    replies = {
        "version": None,
        "doctor": {"connected": False, "versionMatch": None},
        "sessions": [],
        "project": {"callPath": "dmt_Project", "methods": [{"name": "getCurrentProjectInfo"}]},
        "schematic": {"callPath": "dmt_Schematic", "methods": []},
        "board": {"callPath": "dmt_Board", "methods": []},
        "persistence": {"query": "waitForPersistReady", "total": 1,
                        "matches": [{"name": "SCH_SourceDocument", "matchedMethods": ["waitForPersistReady"]}]},
        "consistency": {"query": "waitForAllDocsConsistent", "total": 0, "matches": []},
    }
    observations = []
    for operation, args in OPERATIONS.items():
        stdout = "JLCEDA Pro 4.1.117.3627a1cf\n" if operation == "version" else json.dumps({"ok": True, "value": replies[operation]})
        observations.append({"operation": operation, "arguments": args, "stdout": stdout, "stderr": "",
            "stdout_sha256": hashlib.sha256(stdout.encode()).hexdigest(), "stderr_sha256": hashlib.sha256(b"").hexdigest(),
            "transport": "completed", "exit_code": 0, "duration_ms": 0, "error": None,
            "state": "observed", "value": {"version": "4.1.117.3627a1cf"} if operation == "version" else replies[operation],
            "validation_error": None})
    return {"schema_version": 1, "kind": "jlceda-native-read-probe", "adapter_version": "0.1.0",
        "started_at": "2026-12-08T00:00:00Z", "finished_at": "2026-12-08T00:00:01Z",
        "binary": {"path": "D:/synthetic/fake.exe", "sha256_before": "a" * 64, "sha256_after": "a" * 64, "unchanged": True},
        "configuration": {"timeout_ms": 1000, "max_output_bytes_per_command": 4194304,
                          "transport": "native-cli", "shell": False, "retries": 0, "node_version": "v24.18.0"},
        "observations": observations, "summary": {
            "connection": "unavailable", "session_inventory": "unavailable", "capabilities": {
                "persistence": {"documentation": "listed", "runtime": "not-run"},
                "consistency": {"documentation": "not-listed", "runtime": "not-run"}},
            "project_observation": "not-run", "design_content": "unknown", "persistence_verification": "not-run",
            "electrical_verification": "not-run", "state": "completed"}, "limits": ["Synthetic input, no live host."]}


class ProbeReportTests(unittest.TestCase):
    def test_complete_probe_does_not_mean_connected(self):
        report = fixture()
        self.assertEqual(validate_report(report)["connection"], "unavailable")

    def test_forged_summary_and_scope_are_rejected(self):
        for key, value in (("connection", "ready"), ("design_content", "empty"),
                           ("persistence_verification", "pass"), ("session_inventory", "observed")):
            report = fixture()
            report["summary"][key] = value
            with self.subTest(key=key), self.assertRaises((ValueError, ValidationError)):
                validate_report(report)

    def test_raw_hash_and_parsed_payload_must_agree(self):
        for mutate in (lambda r: r["observations"][1].update(stdout="different"),
                       lambda r: r["observations"][1].update(value={"connected": True, "versionMatch": True})):
            report = fixture(); mutate(report)
            with self.assertRaises(ValueError): validate_report(report)

    def test_command_changes_and_duplicate_order_rejected(self):
        report = fixture(); report["observations"][0]["arguments"] = ["invoke"]
        with self.assertRaises(ValueError): validate_report(report)
        report = fixture(); report["observations"][1] = deepcopy(report["observations"][0])
        with self.assertRaises(ValueError): validate_report(report)

    def test_transport_uncertainty_must_end_sequence(self):
        report = fixture()
        report["observations"][1].update(transport="timeout", state="error", validation_error="timeout")
        with self.assertRaises(ValueError): validate_report(report)

    def test_binary_mutation_cannot_claim_unchanged(self):
        report = fixture(); report["binary"]["sha256_after"] = "b" * 64
        with self.assertRaises(ValueError): validate_report(report)

    def test_error_observation_cannot_hide_successful_response(self):
        report = fixture(); report["observations"][1].update(state="error", validation_error="made up")
        with self.assertRaises(ValueError): validate_report(report)

    def test_ambiguous_json_and_unsafe_numeric_ids_rejected(self):
        for text in ('{"ok":false,"ok":true}', '{"id":9007199254740993}', '{"x":1e999}',
                     '{"x":NaN}', '{"ok":1,"\\u006fk":2}'):
            with self.subTest(text=text), self.assertRaises(ValueError): strict_loads(text)
        self.assertEqual(strict_loads('{"id":"9007199254740993"}')["id"], "9007199254740993")

    def test_json_boolean_is_not_integer(self):
        report = fixture(); report["observations"][1]["value"]["connected"] = 0
        with self.assertRaises(ValueError): validate_report(report)

    def test_json_integer_valued_decimal_and_exponent_match_javascript(self):
        for literal in ("1.0", "1e0"):
            report = fixture()
            item = report["observations"][6]
            item["stdout"] = item["stdout"].replace('"total": 1', '"total": ' + literal)
            item["stdout_sha256"] = hashlib.sha256(item["stdout"].encode()).hexdigest()
            self.assertEqual(validate_report(report)["state"], "completed")
        for literal in ("true", "1.5"):
            report = fixture()
            item = report["observations"][6]
            item["stdout"] = item["stdout"].replace('"total": 1', '"total": ' + literal)
            item["stdout_sha256"] = hashlib.sha256(item["stdout"].encode()).hexdigest()
            with self.assertRaises(ValueError): validate_report(report)


if __name__ == "__main__":
    unittest.main()
