"""Independently verify library capture JSON without executing source code.

Structural consistency is not physical pin correspondence or engineering proof.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path

from jsonschema import Draft202012Validator, ValidationError

from verify_jlceda_probe import ROOT, require, same_json, strict_loads
from verify_jlceda_tree import tree_summary, validate_report as validate_tree_report
from library_capture_payload import library_summary
from enet_module_store import d_path, limited_bytes



def captured_value(call, may_parse=True):
    raw = call["result"]
    successful = raw["transport"] == "completed" and raw["exit_code"] == 0
    if not successful or not may_parse:
        require(call["value"] is None, "Failed call must not carry parsed value")
        return False
    expected, valid = None, False
    try:
        envelope = strict_loads(raw["stdout"])
        require(isinstance(envelope, dict) and envelope.get("ok") is True and "value" in envelope, "Invalid envelope")
        expected, valid = envelope["value"], True
    except (ValueError, TypeError, KeyError):
        pass
    require(same_json(call["value"], expected), "Parsed value differs from captured response")
    return valid


def validate_report(report):
    schema = json.loads((ROOT / "knowledge/schemas/jlceda-library-capture-v1.schema.json").read_text("utf-8"))
    Draft202012Validator(schema).validate(report)
    require(type(report["schema_version"]) in (int, float) and report["schema_version"] == 1, "Invalid schema number")
    request = report["request"]
    for field in ("session", "project_uuid", "device_uuid", "library_uuid"):
        require(re.fullmatch(r"[A-Za-z0-9_-]{1,128}", request[field]) is not None, "Invalid request identity")
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:\.[A-Za-z0-9_-]+)?", request["cli_version"]) is not None,
            "Invalid CLI version")
    tree = report["tree_report"]
    tree_result = validate_tree_report(tree)
    require(same_json(tree["request"], {k: request[k] for k in ("session", "project_uuid", "cli_version")}), "Tree request differs")
    template = json.loads((ROOT / "knowledge/config/jlceda-library-template-v1.json").read_text("utf-8"))
    digest = hashlib.sha256(template["source"].encode()).hexdigest()
    require(template["sha256"] == digest and report["host_template_sha256"] == digest, "Fixed library template mismatch")
    docs = report["documentation"]
    docs_ok = tree_result["state"] == "observed"
    if not docs_ok:
        require(not docs, "Documentation after failed tree preflight")
    require(len(docs) <= len(template["documentation"]), "Too many documentation calls")
    for index, call in enumerate(docs):
        require(docs_ok, "Calls continued after failed documentation")
        require(call["arguments"] == template["documentation"][index], "Wrong documentation command")
        parsed = captured_value(call)
        value = call["value"]
        docs_ok = (parsed and isinstance(value, dict) and isinstance(value.get("returns"), dict) and
                   value["returns"].get("type") == template["returns"][index] and value.get("isAsync") is template["async"][index])
    invocation = report["invocation"]
    expected_summary = None
    if invocation is None:
        require(report["binary_sha256_after_invoke"] is None, "Hash without invocation")
        # All docs may succeed then a pre-invoke binary hash/I/O check may fail.
        require(not docs_ok or len(docs) == len(template["documentation"]), "Missing documentation calls without failure")
    else:
        require(docs_ok and len(docs) == len(template["documentation"]), "Invocation without complete documentation")
        args = invocation["arguments"]
        require(len(args) == 9 and args[:6] == ["invoke", "--session", request["session"], "--code", template["source"], "--args"] and
                same_json(strict_loads(args[6]), {k: request[k] for k in ("project_uuid", "device_uuid", "library_uuid")}) and
                args[7:] == ["--timeout", str(tree["preflight"]["configuration"]["timeout_ms"])], "Not the fixed parameterized invocation")
        unchanged = report["binary_sha256_after_invoke"] == tree["preflight"]["binary"]["sha256_after"]
        if captured_value(invocation, unchanged):
            try:
                expected_summary = library_summary(invocation["value"], request)
            except (ValueError, TypeError, KeyError, ValidationError):
                pass
    if expected_summary is not None:
        require(report["state"] == "observed" and report["error"] is None and same_json(report["summary"], expected_summary), "Wrong library summary")
        return {"state": "observed", "summary": expected_summary}
    require(report["state"] == "incomplete" and report["summary"] is None and isinstance(report["error"], str) and bool(report["error"]),
            "Incomplete library claimed success")
    return {"state": "incomplete", "coverage": "not-established"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    result = validate_report(strict_loads(limited_bytes(d_path(args.report), 32 * 1024 * 1024).decode("utf-8")))
    print(json.dumps(dict(contract_consistent=True, **result, scope="Captured structural consistency only; no engineering acceptance")))


if __name__ == "__main__":
    main()
