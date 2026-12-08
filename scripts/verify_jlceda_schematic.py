"""Independently verify focused schematic inventory JSON; never execute captured source.

Part and symbol pin inventory is not physical pin or network completeness.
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


def schematic_summary(value, request):
    schema = json.loads((ROOT / "knowledge/schemas/jlceda-schematic-payload-v1.schema.json").read_text("utf-8"))
    Draft202012Validator(schema).validate(value)
    require(type(value["schema_version"]) in (int, float) and value["schema_version"] == 1, "Invalid numeric schema version")
    require(value["project_uuid"] == request["project_uuid"] and value["page_uuid"] == request["page_uuid"] and
            same_json(value["before"], value["after"]), "Wrong identity or changed schematic")
    sample = value["before"]
    project, page = sample["project"], sample["page"]
    require(project.get("uuid") == request["project_uuid"] and page["uuid"] == request["page_uuid"], "Wrong sampled identity")
    tree_summary(dict(schema_version=1, project_uuid=request["project_uuid"], ready_before="ready", ready_after="ready",
                      before=project, after=project), request["project_uuid"])
    pages = []
    for node in project["data"]:
        schematic = node["schematic"] if node["itemType"] == "Board" else node
        if schematic["itemType"] in ("Schematic", "CBB Schematic"):
            pages.extend(schematic["page"])
    member = next((p for p in pages if p["uuid"] == request["page_uuid"]), None)
    require(member is not None, "Page absent from sampled project")
    require(all(member.get(k) == page.get(k) for k in ("uuid", "itemType", "name", "parentSchematicUuid")),
            "Page identity conflicts with sampled tree")
    component_ids = set()
    pins = 0
    unknown_nc = 0
    empty_numbers = 0
    for component in sample["components"]:
        require(component["primitive_id"] not in component_ids, "Duplicate component primitive identity")
        component_ids.add(component["primitive_id"])
        pin_ids = set()
        for pin in component["pins"]:
            require(pin["primitive_id"] not in pin_ids, "Duplicate pin primitive identity within component")
            pin_ids.add(pin["primitive_id"])
            pins += 1
            unknown_nc += pin["no_connected"] is None
            empty_numbers += pin["number"] == ""
    expected = [p["uuid"] for p in pages]
    return dict(project_uuid=request["project_uuid"], page_uuid=request["page_uuid"], schematic_uuid=page["parentSchematicUuid"],
                expected_page_uuids=expected, unobserved_page_uuids=[p for p in expected if p != request["page_uuid"]],
                component_count=len(component_ids), pin_count=pins, unknown_no_connected_count=unknown_nc,
                empty_pin_number_count=empty_numbers, netlist_state="unavailable" if sample["netlist_text"] == "" else "captured-unparsed",
                sampled_consistency="equal", coverage="focused-page-parts-and-pins", whole_project_coverage="not-established",
                physical_pin_coverage="not-established", network_verification="not-run", electrical_verification="not-run",
                persistence_verification="not-run")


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
    schema = json.loads((ROOT / "knowledge/schemas/jlceda-schematic-observation-v1.schema.json").read_text("utf-8"))
    Draft202012Validator(schema).validate(report)
    require(type(report["schema_version"]) in (int, float) and report["schema_version"] == 1, "Invalid schema number")
    request = report["request"]
    for field in ("session", "project_uuid", "page_uuid"):
        require(re.fullmatch(r"[A-Za-z0-9_-]{1,128}", request[field]) is not None, "Invalid request identity")
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:\.[A-Za-z0-9_-]+)?", request["cli_version"]) is not None,
            "Invalid CLI version")
    tree = report["tree_report"]
    tree_result = validate_tree_report(tree)
    require(same_json(tree["request"], {k: request[k] for k in ("session", "project_uuid", "cli_version")}), "Tree request differs")
    template = json.loads((ROOT / "knowledge/config/jlceda-schematic-template-v1.json").read_text("utf-8"))
    digest = hashlib.sha256(template["source"].encode()).hexdigest()
    require(template["sha256"] == digest and report["host_template_sha256"] == digest, "Fixed schematic template mismatch")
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
                same_json(strict_loads(args[6]), {k: request[k] for k in ("project_uuid", "page_uuid")}) and
                args[7:] == ["--timeout", str(tree["preflight"]["configuration"]["timeout_ms"])], "Not the fixed parameterized invocation")
        unchanged = report["binary_sha256_after_invoke"] == tree["preflight"]["binary"]["sha256_after"]
        if captured_value(invocation, unchanged):
            try:
                expected_summary = schematic_summary(invocation["value"], request)
            except (ValueError, TypeError, KeyError, ValidationError):
                pass
    if expected_summary is not None:
        require(report["state"] == "observed" and report["error"] is None and same_json(report["summary"], expected_summary), "Wrong schematic summary")
        return {"state": "observed", "summary": expected_summary}
    require(report["state"] == "incomplete" and report["summary"] is None and isinstance(report["error"], str) and bool(report["error"]),
            "Incomplete schematic claimed success")
    return {"state": "incomplete", "coverage": "not-established"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    result = validate_report(strict_loads(args.report.read_text("utf-8")))
    print(json.dumps(dict(contract_consistent=True, **result, scope="Captured structural consistency only; no engineering acceptance")))


if __name__ == "__main__":
    main()
