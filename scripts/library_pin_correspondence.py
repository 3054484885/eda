"""Compare datasheet, EasyEDA Symbol and Footprint pin numbers as candidates only."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "knowledge/schemas/library-pin-correspondence-input-v1.schema.json"
LIMITATIONS = [
    "Input is a normalized snapshot; the report does not authenticate its producer or a live EasyEDA session.",
    "Expected manufacturer/MPN/package are caller-declared and are not proven by Device UUID identity.",
    "Equal pin-number strings do not prove electrical pin-to-pad mapping, polarity, orientation, land-pattern suitability or package applicability.",
    "Datasheet candidates may be partial; unresolved and withheld rows prevent completeness from being proven.",
    "No design authorization, EDA write, ERC/DRC, simulation or engineering review is performed.",
]


def canonical_hash(value: object) -> str:
    data = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def load(path: Path) -> dict:
    from verify_jlceda_probe import strict_loads
    value = strict_loads(path.read_text("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("Input must be a JSON object")
    Draft202012Validator(json.loads(SCHEMA.read_text("utf-8"))).validate(value)
    return value


def compare(left: list[str], right: list[str]) -> dict:
    a, b = Counter(left), Counter(right)
    keys = sorted(set(a) | set(b), key=lambda x: x.encode("utf-16-be"))
    return {
        "left_only": [{"number": n, "count": a[n]} for n in keys if a[n] > b[n]],
        "right_only": [{"number": n, "count": b[n]} for n in keys if b[n] > a[n]],
        "shared": [{"number": n, "count": min(a[n], b[n])} for n in keys if min(a[n], b[n])],
        "left_duplicates": [{"number": n, "count": a[n]} for n in keys if a[n] > 1],
        "right_duplicates": [{"number": n, "count": b[n]} for n in keys if b[n] > 1],
        "multiset_equal": a == b,
    }


def build(value: dict) -> dict:
    Draft202012Validator(json.loads(SCHEMA.read_text("utf-8"))).validate(value)
    assets = {key: value[key] for key in ("device", "symbol", "footprint")}
    actual_hashes = {key: canonical_hash(asset) for key, asset in assets.items()}
    if actual_hashes != value["capture"]["response_sha256"]:
        raise ValueError("Normalized asset snapshot hash mismatch")

    links = {
        "device_symbol": assets["device"]["symbol_ref"] == assets["symbol"]["identity"],
        "device_footprint": assets["device"]["footprint_ref"] == assets["footprint"]["identity"],
    }
    groups: dict[str, list[str]] = {}
    unresolved: dict[str, int] = {}
    for name, rows, key in (
        ("datasheet", value["datasheet_pins"], "number"),
        ("symbol", assets["symbol"]["pins"], "number"),
        ("footprint", assets["footprint"]["pads"], "number"),
    ):
        groups[name] = []
        unresolved[name] = 0
        for row in rows:
            number = row[key]
            state = row.get("state", "candidate")
            if state == "candidate" and isinstance(number, str) and number.strip():
                groups[name].append(number)
            else:
                unresolved[name] += 1

    comparisons = {
        "datasheet_symbol": compare(groups["datasheet"], groups["symbol"]),
        "datasheet_footprint": compare(groups["datasheet"], groups["footprint"]),
        "symbol_footprint": compare(groups["symbol"], groups["footprint"]),
    }
    common = Counter(groups["datasheet"]) & Counter(groups["symbol"]) & Counter(groups["footprint"])
    proposals = [{"number": n, "state": "number-equivalent-candidate"}
                 for n in sorted(common, key=lambda x: x.encode("utf-16-be"))
                 if common[n] == 1 and all(Counter(groups[g])[n] == 1 for g in groups)]
    complete = all(links.values()) and all(v == 0 for v in unresolved.values()) and all(
        c["multiset_equal"] for c in comparisons.values())
    if not all(links.values()):
        state = "asset-binding-conflict"
    elif all(c["multiset_equal"] for c in comparisons.values()) and not any(unresolved.values()):
        state = "number-sets-equal-candidate"
    elif any(unresolved.values()):
        state = "incomplete-or-unknown"
    else:
        state = "number-set-mismatch"
    return {
        "schema_version": 1,
        "kind": "library-pin-correspondence-report",
        "input_sha256": canonical_hash(value),
        "capture": value["capture"],
        "expected_identity": value["expected_identity"],
        "asset_bindings": links,
        "number_comparisons": comparisons,
        "number_equivalent_candidates": proposals,
        "unresolved_row_counts": unresolved,
        "number_completeness": "not-proven" if not complete else "candidate-only",
        "state": state,
        "design_use": "not-authorized",
        "limitations": LIMITATIONS,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    output = args.out.resolve()
    if sys.platform == "win32" and (args.input.resolve().drive.upper() != "D:" or output.drive.upper() != "D:"):
        raise SystemExit("Input and output must stay on D:")
    if output.exists() or output == args.input.resolve():
        raise SystemExit("Output must be a distinct new file")
    report = build(load(args.input))
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("xb") as stream:
        stream.write((json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8"))
        stream.flush()
    print(json.dumps({"ok": True, "state": report["state"], "out": str(output)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
