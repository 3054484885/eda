"""Independently check captured focused-PCB stackup JSON; never execute source."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from pathlib import Path

from jsonschema import Draft202012Validator, ValidationError

from verify_jlceda_probe import ROOT, require, same_json, strict_loads
from verify_jlceda_tree import tree_summary, validate_report as validate_tree_report


def integer(value):
    return type(value) in (int, float) and value >= 0 and value <= 9007199254740991 and value == int(value)


def nonnegative(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


# Same WhiteSpace + LineTerminator set as ECMAScript String.prototype.trim.
JS_TRIM = "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def stackup_summary(value, request):
    schema = json.loads((ROOT / "knowledge/schemas/jlceda-stackup-payload-v1.schema.json").read_text("utf-8"))
    Draft202012Validator(schema).validate(value)
    require(type(value["schema_version"]) in (int, float) and value["schema_version"] == 1,
            "Invalid numeric schema version")
    require(value["project_uuid"] == request["project_uuid"] and value["pcb_uuid"] == request["pcb_uuid"] and
            same_json(value["before"], value["after"]), "Wrong identity or changed stackup")
    sample = value["before"]
    project, pcb = sample["project"], sample["pcb"]
    require(project.get("uuid") == request["project_uuid"] and pcb["uuid"] == request["pcb_uuid"] and
            pcb["parentProjectUuid"] == request["project_uuid"], "Wrong sampled identity")
    tree_summary(dict(schema_version=1, project_uuid=request["project_uuid"], ready_before="ready", ready_after="ready",
                      before=project, after=project), request["project_uuid"])
    candidates = [n["pcb"] if n.get("itemType") == "Board" else n for n in project["data"]]
    tree_pcb = next((n for n in candidates if n.get("uuid") == request["pcb_uuid"] and n.get("itemType") in ("PCB", "CBB PCB")), None)
    require(tree_pcb is not None, "PCB absent from sampled tree")
    require(all(tree_pcb.get(k) == pcb.get(k) for k in ("itemType", "uuid", "name", "parentProjectUuid")) and
            not ("parentBoardName" in tree_pcb and "parentBoardName" in pcb and tree_pcb["parentBoardName"] != pcb["parentBoardName"]),
            "PCB identity conflicts with sampled tree")
    layer_ids, active = set(), {}
    for layer in sample["layers"]:
        require(integer(layer["id"]) and layer["id"] not in layer_ids and integer(layer["layerStatus"]), "Invalid layer identity/status")
        layer_ids.add(layer["id"])
        if layer["type"] in ("SIGNAL", "PLANE") and layer["layerStatus"] != 0:
            active[layer["id"]] = layer["type"]
    stackup = sample["stackup"]
    require(bool(stackup["unit"].strip(JS_TRIM)) and nonnegative(stackup["totalThickness"]), "Unknown stackup unit/thickness")
    copper, previous = [], -1
    for layer in stackup["layers"]:
        require(integer(layer["layerId"]) and integer(layer["zIndex"]) and layer["zIndex"] > previous, "Invalid stackup order")
        require(all(nonnegative(layer[k]) for k in ("thickness", "permittivity", "lossTangent")), "Invalid material number")
        previous = layer["zIndex"]
        if layer["kind"] == "copper":
            require(layer["layerId"] in active and layer["layerId"] not in copper and active[layer["layerId"]] == layer["layerType"],
                    "Unknown/unused/duplicate or conflicting copper layer")
            copper.append(layer["layerId"])
        else:
            require(layer["layerId"] not in active, "Non-copper stack entry reuses active copper identity")
    require(bool(copper) and len(copper) == len(active), "Copper inventory and physical stack disagree")
    return dict(project_uuid=request["project_uuid"], pcb_uuid=request["pcb_uuid"], active_copper_layer_ids=copper,
                copper_layer_count=len(copper), total_thickness=stackup["totalThickness"], unit=stackup["unit"],
                sampled_consistency="equal", coverage="focused-pcb-stackup-only", material_properties="unverified",
                electrical_verification="not-run", persistence_verification="not-run")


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
    schema = json.loads((ROOT / "knowledge/schemas/jlceda-stackup-observation-v1.schema.json").read_text("utf-8"))
    Draft202012Validator(schema).validate(report)
    require(type(report["schema_version"]) in (int, float) and report["schema_version"] == 1, "Invalid schema number")
    request = report["request"]
    for field in ("session", "project_uuid", "pcb_uuid"):
        require(re.fullmatch(r"[A-Za-z0-9_-]{1,128}", request[field]) is not None, "Invalid request identity")
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:\.[A-Za-z0-9_-]+)?", request["cli_version"]) is not None,
            "Invalid CLI version")
    tree = report["tree_report"]
    tree_result = validate_tree_report(tree)
    require(same_json(tree["request"], {k: request[k] for k in ("session", "project_uuid", "cli_version")}), "Tree request differs")
    template = json.loads((ROOT / "knowledge/config/jlceda-stackup-template-v1.json").read_text("utf-8"))
    digest = hashlib.sha256(template["source"].encode()).hexdigest()
    require(template["sha256"] == digest and report["host_template_sha256"] == digest, "Fixed stackup template mismatch")
    docs = report["documentation"]
    docs_ok = tree_result["state"] == "observed"
    if not docs_ok:
        require(not docs, "Documentation after failed tree preflight")
    for index, call in enumerate(docs):
        require(docs_ok, "Calls continued after failed documentation")
        require(call["arguments"] == template["documentation"][index], "Wrong documentation command")
        parsed = captured_value(call)
        value = call["value"]
        docs_ok = (parsed and isinstance(value, dict) and isinstance(value.get("returns"), dict) and
                   value["returns"].get("type") == template["returns"][index] and value.get("isAsync") is True)
    invocation = report["invocation"]
    expected_summary = None
    if invocation is None:
        require(report["binary_sha256_after_invoke"] is None, "Hash without invocation")
        # All docs may succeed then a pre-invoke binary hash/I/O check may fail.
        require(not docs_ok or len(docs) == 4, "Missing documentation calls without failure")
    else:
        require(docs_ok and len(docs) == 4, "Invocation without complete documentation")
        args = invocation["arguments"]
        require(len(args) == 9 and args[:6] == ["invoke", "--session", request["session"], "--code", template["source"], "--args"] and
                same_json(strict_loads(args[6]), {k: request[k] for k in ("project_uuid", "pcb_uuid")}) and
                args[7:] == ["--timeout", str(tree["preflight"]["configuration"]["timeout_ms"])], "Not the fixed parameterized invocation")
        unchanged = report["binary_sha256_after_invoke"] == tree["preflight"]["binary"]["sha256_after"]
        if captured_value(invocation, unchanged):
            try:
                expected_summary = stackup_summary(invocation["value"], request)
            except (ValueError, TypeError, KeyError, ValidationError):
                pass
    if expected_summary is not None:
        require(report["state"] == "observed" and report["error"] is None and same_json(report["summary"], expected_summary), "Wrong stackup summary")
        return {"state": "observed", "summary": expected_summary}
    require(report["state"] == "incomplete" and report["summary"] is None and isinstance(report["error"], str) and bool(report["error"]),
            "Incomplete stackup claimed success")
    return {"state": "incomplete", "coverage": "not-established"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    result = validate_report(strict_loads(args.report.read_text("utf-8")))
    print(json.dumps(dict(contract_consistent=True, **result, scope="Captured structural consistency only; no engineering acceptance")))


if __name__ == "__main__":
    main()
