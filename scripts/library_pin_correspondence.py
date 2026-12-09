"""Compare datasheet, EasyEDA Symbol and Footprint pin numbers as candidates only."""
from __future__ import annotations

import argparse
from collections import Counter
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys

from jsonschema import Draft202012Validator, ValidationError
from pin_candidates import pin_identifier

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "knowledge/schemas/library-pin-correspondence-input-v1.schema.json"
MAX_INPUT_BYTES = 8 * 1024 * 1024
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
    with path.open("rb") as stream:
        raw = stream.read(MAX_INPUT_BYTES + 1)
    if len(raw) > MAX_INPUT_BYTES:
        raise ValueError("Input exceeds byte budget")
    value = strict_loads(raw.decode("utf-8"))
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
    if any(not item.strip() or item != item.strip()
           for asset in (assets["device"]["identity"], assets["device"]["symbol_ref"],
                         assets["device"]["footprint_ref"], assets["symbol"]["identity"],
                         assets["footprint"]["identity"])
           for item in asset.values()):
        raise ValueError("Asset identities must be nonblank exact strings without surrounding whitespace")
    groups: dict[str, list[str]] = {}
    unresolved: dict[str, int] = {}
    unresolved_rows: dict[str, list[dict]] = {}
    for name, rows, key in (
        ("datasheet", value["datasheet_pins"], "number"),
        ("symbol", assets["symbol"]["pins"], "number"),
        ("footprint", assets["footprint"]["pads"], "number"),
    ):
        groups[name] = []
        unresolved[name] = 0
        unresolved_rows[name] = []
        for index, row in enumerate(rows):
            number = row[key]
            state = row.get("state", "candidate")
            if state == "candidate" and pin_identifier(number):
                groups[name].append(number)
            else:
                unresolved[name] += 1
                unresolved_rows[name].append({"row_index": index, "raw": deepcopy(row),
                                              "reason": "declared-" + state if state != "candidate"
                                              else "unsupported-single-pin-number"})

    comparisons = {
        "datasheet_symbol": compare(groups["datasheet"], groups["symbol"]),
        "datasheet_footprint": compare(groups["datasheet"], groups["footprint"]),
        "symbol_footprint": compare(groups["symbol"], groups["footprint"]),
    }
    counts = {name: Counter(numbers) for name, numbers in groups.items()}
    common = counts["datasheet"] & counts["symbol"] & counts["footprint"]
    proposals = [{"number": n, "state": "number-equivalent-candidate"}
                 for n in sorted(common, key=lambda x: x.encode("utf-16-be"))
                 if common[n] == 1 and all(counts[g][n] == 1 for g in groups)]
    if not all(links.values()):
        proposals = []
    duplicates = any(len(numbers) != len(set(numbers)) for numbers in groups.values())
    complete = all(links.values()) and all(v == 0 for v in unresolved.values()) and all(
        c["multiset_equal"] for c in comparisons.values()) and not duplicates and bool(proposals)
    if not all(links.values()):
        state = "asset-binding-conflict"
    elif duplicates:
        state = "duplicate-number-ambiguity"
    elif complete:
        state = "number-sets-equal-candidate"
    elif any(unresolved.values()):
        state = "incomplete-or-unknown"
    else:
        state = "number-set-mismatch"
    return {
        "schema_version": 1,
        "kind": "library-pin-correspondence-report",
        "input_sha256": canonical_hash(value),
        "capture": deepcopy(value["capture"]),
        "expected_identity": deepcopy(value["expected_identity"]),
        "asset_bindings": links,
        "number_comparisons": comparisons,
        "number_equivalent_candidates": proposals,
        "unresolved_row_counts": unresolved,
        "unresolved_rows": unresolved_rows,
        "number_completeness": "not-proven" if not complete else "candidate-only",
        "state": state,
        "design_use": "not-authorized",
        "limitations": list(LIMITATIONS),
    }


def checked_output(input_path: Path, output: Path) -> Path:
    input_path, output = input_path.resolve(), output.resolve()
    if sys.platform == "win32" and (input_path.drive.upper() != "D:" or output.drive.upper() != "D:"):
        raise ValueError("Input and output must stay on D:")
    # This CLI produces external exchange files. Only the ingestion API may write
    # into an authority store, including custom roots and resolved link targets.
    if any(parent.name.casefold() == "knowledge" or
           ((parent / "objects").is_dir() and (parent / "records").is_dir())
           for parent in (output, *output.parents)):
        raise ValueError("Output must stay outside knowledge stores")
    if output.exists() or output == input_path:
        raise ValueError("Output must be a distinct new file")
    return output


def export(input_path: Path, output: Path) -> dict:
    output = checked_output(input_path, output)
    report = build(load(input_path))
    payload = (json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("xb") as stream:
        stream.write(payload)
        stream.flush()
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        report = export(args.input, args.out)
    except (ValueError, OSError, RecursionError, ValidationError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=True))
        return 1
    print(json.dumps({"ok": True, "state": report["state"], "out": str(args.out.resolve())}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
