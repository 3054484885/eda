"""Independently check the JSON read-probe contract and claims, not EDA correctness.

No store writes, shell execution, model calls or interpretation of source as code.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import re

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[1]
OPERATIONS = {
    "version": ["--help"],
    "doctor": ["doctor"],
    "sessions": ["session", "list"],
    "project": ["doc", "api", "--class-name", "DMT_Project"],
    "schematic": ["doc", "api", "--class-name", "DMT_Schematic"],
    "board": ["doc", "api", "--class-name", "DMT_Board"],
    "persistence": ["doc", "api", "--search", "waitForPersistReady"],
    "consistency": ["doc", "api", "--search", "waitForAllDocsConsistent"],
}


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def strict_loads(text: str):
    def pairs(values):
        result = {}
        for key, value in values:
            require(key not in result, "Duplicate JSON key")
            result[key] = value
        return result

    def integer(value):
        parsed = int(value)
        require(abs(parsed) <= 2**53 - 1, "Unsafe integer in CLI JSON")
        return parsed

    def real(value):
        parsed = float(value)
        require(math.isfinite(parsed), "Non-finite JSON number")
        require(not parsed.is_integer() or abs(parsed) <= 2**53 - 1, "Unsafe integer in CLI JSON")
        return parsed

    def constant(value):
        raise ValueError(f"Non-JSON constant: {value}")

    return json.loads(text.removeprefix("\ufeff"), object_pairs_hook=pairs,
                      parse_int=integer, parse_float=real, parse_constant=constant)


def interpreted(operation: str, item: dict):
    require(item["transport"] == "completed" and item["exit_code"] == 0, "Process did not complete successfully")
    if operation == "version":
        match = re.search(r"^\s*JLCEDA Pro ([0-9]+\.[0-9]+\.[0-9]+(?:\.[A-Za-z0-9_-]+)?)\s*$",
                          item["stdout"], re.MULTILINE)
        require(match is not None, "Unknown CLI version banner")
        return {"version": match.group(1)}
    envelope = strict_loads(item["stdout"])
    require(isinstance(envelope, dict) and envelope.get("ok") is True and "value" in envelope,
            "Bad CLI envelope")
    value = envelope["value"]
    if operation == "doctor":
        require(isinstance(value, dict) and type(value.get("connected")) is bool and
                "versionMatch" in value and (value["versionMatch"] is None or type(value["versionMatch"]) is bool),
                "Invalid doctor data")
    elif operation == "sessions":
        require(isinstance(value, list) and all(isinstance(x, dict) for x in value), "Invalid session data")
    elif operation in {"persistence", "consistency"}:
        query = "waitForPersistReady" if operation == "persistence" else "waitForAllDocsConsistent"
        require(isinstance(value, dict) and value.get("query") == query and
                type(value.get("total")) in (int, float) and float(value["total"]).is_integer() and
                value["total"] >= 0 and isinstance(value.get("matches"), list) and
                value["total"] == len(value["matches"]) and all(
                    isinstance(m, dict) and isinstance(m.get("name"), str) and
                    isinstance(m.get("matchedMethods"), list) and query in m["matchedMethods"]
                    for m in value["matches"]), "Invalid API search data")
    else:
        expected = {"project": "dmt_Project", "schematic": "dmt_Schematic", "board": "dmt_Board"}[operation]
        require(isinstance(value, dict) and value.get("callPath") == expected and
                isinstance(value.get("methods"), list) and all(
                    isinstance(m, dict) and isinstance(m.get("name"), str) and bool(m["name"])
                    for m in value["methods"]), "Invalid API class data")
    return value


def same_json(left, right) -> bool:
    """Python bool/int equality must not collapse the JSON type boundary."""
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return left == right
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(same_json(left[k], right[k]) for k in left)
    if isinstance(left, list):
        return len(left) == len(right) and all(same_json(a, b) for a, b in zip(left, right))
    return left == right


def validate_report(report: dict) -> dict:
    schema = json.loads((ROOT / "knowledge/schemas/jlceda-native-read-probe-v1.schema.json").read_text("utf-8"))
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(report)
    observations = report["observations"]
    names = [x["operation"] for x in observations]
    require(names == list(OPERATIONS)[:len(names)], "Probe order/uniqueness mismatch")
    for index, item in enumerate(observations):
        require(item["arguments"] == OPERATIONS[item["operation"]], "Command allowlist mismatch")
        for channel in ("stdout", "stderr"):
            require(hashlib.sha256(item[channel].encode("utf-8")).hexdigest() == item[f"{channel}_sha256"],
                    "Captured-text hash mismatch")
        if item["transport"] != "completed":
            require(index == len(observations) - 1, "Commands continued after uncertain transport")
        try:
            value = interpreted(item["operation"], item)
        except (ValueError, KeyError, TypeError) as exc:
            require(item["state"] == "error" and isinstance(item["validation_error"], str) and
                    bool(item["validation_error"]), f"Failed observation claimed success: {exc}")
        else:
            require(item["state"] == "observed" and item["validation_error"] is None and same_json(item["value"], value),
                    "Observation differs from captured response")
    binary = report["binary"]
    unchanged = binary["sha256_before"] == binary["sha256_after"]
    require(binary["unchanged"] == unchanged, "Binary hash consistency claim mismatch")
    by_name = {x["operation"]: x for x in observations}
    connection = "error"
    doctor = by_name.get("doctor")
    if unchanged and doctor and doctor["state"] == "observed":
        value = doctor["value"]
        connection = ("unavailable" if value["connected"] is False else "incompatible"
                      if value["versionMatch"] is False else "ready" if value["versionMatch"] is True else "unknown")
    sessions = by_name.get("sessions")
    inventory = ("error" if not sessions or sessions["state"] != "observed" else
                 "observed" if connection == "ready" else "unavailable")
    capabilities = {}
    for name in ("persistence", "consistency"):
        item = by_name.get(name)
        documentation = ("error" if not item or item["state"] != "observed" else
                         "not-listed" if item["value"]["total"] == 0 else "listed")
        capabilities[name] = {"documentation": documentation, "runtime": "not-run"}
    expected = {
        "connection": connection, "session_inventory": inventory, "capabilities": capabilities,
        "project_observation": "not-run", "design_content": "unknown",
        "persistence_verification": "not-run", "electrical_verification": "not-run",
        "state": "completed" if unchanged and len(observations) == len(OPERATIONS) and
        all(x["state"] == "observed" for x in observations) else "incomplete",
    }
    require(report["summary"] == expected, "Summary is inconsistent with observation evidence")
    return expected


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    report = strict_loads(args.report.read_text("utf-8"))
    result = validate_report(report)
    print(json.dumps({"contract_consistent": True, "summary": result,
                      "scope": "JSON and captured-response consistency only; not host or engineering verification"}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
