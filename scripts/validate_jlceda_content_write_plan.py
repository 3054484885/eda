"""Validate a JLCEDA content-write plan without contacting the host."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[1]
ALLOWED_APIS = {
    "schematic_component_add": "SCH_SourcePrimitiveComponent.add",
    "schematic_wire_add": "SCH_SourcePrimitiveWire.add",
    "pcb_component_add": "eda.pcb_PrimitiveComponent.create",
    "pcb_pad_add": "eda.pcb_PrimitivePad.create",
}
RESERVED_PROPERTIES = {"Symbol", "Device", "Footprint", "Unique ID"}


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
        require(abs(parsed) <= 2**53 - 1, "Unsafe integer")
        return parsed

    def real(value):
        parsed = float(value)
        require(math.isfinite(parsed), "Non-finite number")
        return parsed

    return json.loads(text.removeprefix("\ufeff"), object_pairs_hook=pairs,
                      parse_int=integer, parse_float=real,
                      parse_constant=lambda value: (_ for _ in ()).throw(ValueError(f"Non-JSON constant: {value}")))


def validate_plan(plan: dict) -> dict:
    schema = json.loads((ROOT / "knowledge/schemas/jlceda-content-write-plan-v1.schema.json").read_text("utf-8"))
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(plan)
    target = plan["target"]
    root = target["project_root"].replace("/", "\\")
    require(len(root) >= 3 and root[1:3] == ":\\" and root[0].upper() in {"D", "F"},
            "project_root must be an absolute D: or F: path")
    operation = plan["operation"]
    require(operation["api"] == ALLOWED_APIS[operation["kind"]], "API does not match operation kind")
    if operation["kind"].startswith("schematic_"):
        require(target["target_kind"] == "schematic_page", "Schematic operation needs schematic_page target")
    else:
        require(target["target_kind"] == "pcb", "PCB operation needs pcb target")
    args = operation["arguments"]
    if operation["kind"] == "schematic_component_add":
        for key in ("projectId", "schematicName", "pageName", "libraryUuid", "name", "x", "y", "designator"):
            require(key in args, f"Missing component argument: {key}")
        properties = args.get("properties", {})
        require(isinstance(properties, dict), "properties must be an object")
        require(not RESERVED_PROPERTIES.intersection(properties), "Reserved identity property in properties")
        identity = plan["expected_readback"]["identity"]
        require(args["libraryUuid"] == identity["library_uuid"], "libraryUuid/readback identity mismatch")
        require(args["designator"] == identity["designator"], "designator/readback identity mismatch")
        require(isinstance(plan["expected_readback"]["pins"], list), "pins must be a list")
        pin_numbers = [pin["number"] for pin in plan["expected_readback"]["pins"]]
        require(len(pin_numbers) == len(set(pin_numbers)), "Duplicate expected pin number")
    return {
        "valid": True,
        "plan_id": plan["plan_id"],
        "operation": operation["kind"],
        "source_count": len(plan["source"]),
        "scope": "preflight only; no host invocation, save, reopen or electrical verification",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    args = parser.parse_args()
    plan = strict_loads(args.plan.read_text("utf-8"))
    result = validate_plan(plan)
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
