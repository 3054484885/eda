"""Verify fixed-template project-tree JSON, never execute captured source."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

from verify_jlceda_probe import ROOT, require, same_json, strict_loads, validate_report as validate_preflight


def tree_summary(value, expected):
    require(isinstance(value, dict) and type(value.get("schema_version")) in (int, float) and value["schema_version"] == 1 and
            value.get("project_uuid") == expected and value.get("ready_before") == "ready" and
            value.get("ready_after") == "ready", "Invalid tree response envelope")
    require(same_json(value.get("before"), value.get("after")), "Tree changed during observation")
    project = value.get("before")
    require(isinstance(project, dict) and project.get("uuid") == expected and
            isinstance(project.get("itemType"), str) and project["itemType"] in ("Project", "CBB Project") and
            isinstance(project.get("name"), str) and isinstance(project.get("friendlyName"), str) and
            isinstance(project.get("data"), list), "Invalid project tree")
    counts = dict(boards=0, schematics=0, pages=0, pcbs=0, panels=0, pcb_absent_boards=0)
    ids, boards = set(), set()

    def visit(node, parent=None):
        require(isinstance(node, dict) and isinstance(node.get("itemType"), str) and
                isinstance(node.get("name"), str), "Unknown tree node")
        kind = node["itemType"]
        if kind == "Board":
            require(parent is None and node.get("parentProjectUuid") == expected and node["name"] not in boards and
                    isinstance(node.get("schematic"), dict) and node["schematic"].get("itemType") in ("Schematic", "CBB Schematic"), "Invalid board dependencies")
            boards.add(node["name"]); counts["boards"] += 1
            visit(node["schematic"])
            if node.get("pcb") is None:
                counts["pcb_absent_boards"] += 1
            else:
                require(isinstance(node.get("pcb"), dict) and node["pcb"].get("itemType") in ("PCB", "CBB PCB"), "Invalid board PCB dependency")
                visit(node["pcb"])
            return
        identity = node.get("uuid")
        require(isinstance(identity, str) and bool(identity) and identity not in ids, "Missing/duplicate document identity")
        ids.add(identity)
        if kind == "Schematic Page":
            require(parent is not None and node.get("parentSchematicUuid") == parent, "Wrong page parent")
            counts["pages"] += 1
            return
        require(parent is None and node.get("parentProjectUuid") == expected, "Wrong project parent")
        if kind in ("Schematic", "CBB Schematic"):
            require(isinstance(node.get("page"), list), "Unknown page inventory")
            counts["schematics"] += 1
            for page in node["page"]:
                visit(page, identity)
        elif kind in ("PCB", "CBB PCB"):
            counts["pcbs"] += 1
        elif kind == "Panel":
            counts["panels"] += 1
        else:
            raise ValueError("Unsupported tree node type")
    for node in project["data"]:
        visit(node)
    return {"project_uuid": expected, "counts": counts, "sampled_tree_consistency": "equal",
            "coverage": "project-tree-only", "electrical_content": "unknown", "persistence_verification": "not-run"}


def validate_report(report):
    schema = json.loads((ROOT / "knowledge/schemas/jlceda-project-tree-v1.schema.json").read_text("utf-8"))
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(report)
    preflight = report["preflight"]
    summary = validate_preflight(preflight)
    template = json.loads((ROOT / "knowledge/config/jlceda-project-tree-template-v1.json").read_text("utf-8"))
    digest = hashlib.sha256(template["source"].encode("utf-8")).hexdigest()
    require(template["sha256"] == digest and report["host_template_sha256"] == digest, "Fixed template hash mismatch")
    request = report["request"]
    for field in ("session", "project_uuid"):
        require(re.fullmatch(r"[A-Za-z0-9_-]{1,128}", request[field]) is not None, "Invalid request identity")
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:\.[A-Za-z0-9_-]+)?", request["cli_version"]) is not None,
            "Invalid exact CLI version")
    by_name = {x["operation"]: x["value"] for x in preflight["observations"] if x["state"] == "observed"}
    methods = by_name.get("project", {}).get("methods", [])
    sessions = by_name.get("sessions", [])
    eligible = (summary["state"] == "completed" and summary["connection"] == "ready" and
                by_name.get("version", {}).get("version") == request["cli_version"] and
                all(any(m.get("name") == name for m in methods) for name in ("getCurrentProjectInfo", "getReadyState")) and
                all(isinstance(s.get("sessionId"), str) for s in sessions) and
                sum(s.get("sessionId") == request["session"] for s in sessions) == 1)
    invocation = report["invocation"]
    if invocation is None:
        require(not eligible and report["state"] == "incomplete" and report["summary"] is None and
                report["binary_sha256_after_invoke"] is None and bool(report["error"]), "Missing invocation not explained by failed preflight")
        return {"state": "incomplete", "coverage": "not-run"}
    require(eligible, "Invocation after failed preflight")
    args = invocation["arguments"]
    expected_args = ["invoke", "--session", request["session"], "--code", template["source"],
                     "--args", None, "--timeout", str(preflight["configuration"]["timeout_ms"])]
    require(args[:6] == expected_args[:6] and args[7:] == expected_args[7:] and
            same_json(strict_loads(args[6]), {"project_uuid": request["project_uuid"]}), "Invocation is not the fixed parameterized template")
    raw = invocation["result"]
    successful = raw["transport"] == "completed" and raw["exit_code"] == 0
    unchanged = report["binary_sha256_after_invoke"] == preflight["binary"]["sha256_after"]
    expected_summary = None
    if not successful or not unchanged:
        require(invocation["value"] is None, "Failed transport or changed binary must not carry parsed value")
    if successful and unchanged:
        expected_value = None
        envelope_valid = False
        try:
            envelope = strict_loads(raw["stdout"])
            require(isinstance(envelope, dict) and envelope.get("ok") is True and "value" in envelope, "Invalid invocation envelope")
            expected_value = envelope["value"]
            envelope_valid = True
        except (ValueError, TypeError, KeyError):
            pass
        require(same_json(invocation["value"], expected_value), "Parsed value differs from captured response")
        if envelope_valid:
            try:
                expected_summary = tree_summary(expected_value, request["project_uuid"])
            except (ValueError, TypeError, KeyError):
                pass
    if expected_summary is not None:
        # v1 reports predate pcb_absent_boards; preserve their byte identity while
        # allowing the verifier to compare the newly derived zero-valued field.
        reported_counts = report["summary"].get("counts", {}) if isinstance(report.get("summary"), dict) else {}
        if "pcb_absent_boards" not in reported_counts and expected_summary["counts"]["pcb_absent_boards"] == 0:
            expected_summary = {**expected_summary, "counts": {k: v for k, v in expected_summary["counts"].items() if k != "pcb_absent_boards"}}
        require(report["state"] == "observed" and report["error"] is None and same_json(report["summary"], expected_summary),
                "Observation summary differs from captured project tree")
        return {"state": "observed", "summary": expected_summary}
    require(report["state"] == "incomplete" and report["summary"] is None and isinstance(report["error"], str) and
            bool(report["error"]), "Failed invocation claimed observation")
    return {"state": "incomplete", "coverage": "unknown"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    result = validate_report(strict_loads(args.report.read_text("utf-8")))
    print(json.dumps({"contract_consistent": True, **result,
                      "scope": "Fixed-template diagnostic consistency; not authentication or electrical verification"}, ensure_ascii=False))


if __name__ == "__main__":
    main()
