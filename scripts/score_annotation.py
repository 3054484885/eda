"""Score a predicted hardware annotation against a reviewed gold JSON file."""
import argparse
from itertools import combinations
import json
from pathlib import Path
import re
import sys
import unicodedata

try:
    from jsonschema import Draft202012Validator
except ImportError as exc:
    raise SystemExit("Missing dependency: install jsonschema (see requirements.txt)") from exc

ROOT = Path(__file__).resolve().parents[1]
PREDICTION_SCHEMA = ROOT / "knowledge/schemas/annotation-prediction.schema.json"


def norm(value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, (int, float)):
        return str(value)
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", str(value)).casefold()).strip()


def prf(tp, predicted, expected):
    precision = tp / predicted if predicted else (1.0 if not expected else 0.0)
    recall = tp / expected if expected else (1.0 if not predicted else 0.0)
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"true_positive": tp, "predicted": predicted, "expected": expected,
            "precision": round(precision, 4), "recall": round(recall, 4), "f1": round(f1, 4)}


def keyed(rows, key, label, issues):
    result = {}
    for index, row in enumerate(rows or []):
        ident = norm(row.get(key))
        if not ident:
            issues.append(f"{label}[{index}] missing {key}")
        elif ident in result:
            issues.append(f"duplicate {label} key: {ident}")
        else:
            result[ident] = row
    return result


def score_records(gold, prediction):
    issues = []
    result = {}

    gf = keyed(gold.get("facts"), "key", "gold fact", issues)
    pf = keyed(prediction.get("facts"), "key", "predicted fact", issues)
    fact_status, fact_tp = {}, 0
    for key, truth in gf.items():
        guess = pf.get(key)
        value_ok = bool(guess) and norm(guess.get("value")) == norm(truth.get("value"))
        unit_ok = bool(guess) and norm(guess.get("unit")) == norm(truth.get("unit"))
        exact = value_ok and unit_ok
        fact_tp += exact
        fact_status[key] = {"status": "exact" if exact else "missing" if not guess else
                            "value_mismatch" if not value_ok else "unit_mismatch",
                            "value_match": value_ok, "unit_match": unit_ok}
    result["facts"] = {"exact": prf(fact_tp, len(prediction.get("facts") or []), len(gf)), "by_key": fact_status,
                       "unexpected_keys": sorted(set(pf) - set(gf))}

    gp = keyed(gold.get("pins"), "number", "gold pin", issues)
    pp = keyed(prediction.get("pins"), "number", "predicted pin", issues)
    pin_fields = ("name", "function", "electrical_type", "active_level")
    pin_tp, pin_status = 0, {}
    for number, truth in gp.items():
        guess = pp.get(number)
        fields = {field: norm(guess.get(field)) == norm(truth.get(field)) if guess else False
                  for field in pin_fields if field in truth}
        exact = bool(guess) and all(fields.values())
        pin_tp += exact
        pin_status[number] = {"status": "exact" if exact else "missing" if not guess else "field_mismatch",
                              "fields": fields}
    result["pins"] = {"exact": prf(pin_tp, len(prediction.get("pins") or []), len(gp)), "by_number": pin_status,
                      "unexpected_numbers": sorted(set(pp) - set(gp))}

    def mapping_pairs(rows, label):
        pairs = set()
        valid_count = 0
        for index, row in enumerate(rows or []):
            pair = (norm(row.get("symbol_pin")), norm(row.get("footprint_pad")))
            if not all(pair):
                issues.append(f"{label}[{index}] missing symbol_pin or footprint_pad")
            else:
                valid_count += 1
                if pair in pairs:
                    issues.append(f"duplicate {label} pair: {pair[0]}->{pair[1]}")
                pairs.add(pair)
        return pairs, valid_count

    gm, _gold_mapping_count = mapping_pairs(gold.get("pin_pad_mappings"), "gold mapping")
    pm, predicted_mapping_count = mapping_pairs(prediction.get("pin_pad_mappings"), "predicted mapping")
    result["pin_pad_mappings"] = {"exact_pairs": prf(len(gm & pm), predicted_mapping_count, len(gm)),
                                  "missing": [list(x) for x in sorted(gm - pm)],
                                  "unexpected": [list(x) for x in sorted(pm - gm)]}

    def groups(circuits, label):
        output = set()
        if len(circuits or []) > 1:
            issues.append(f"{label} has multiple circuits; scoring net groups together")
        for ci, circuit in enumerate(circuits or []):
            for ni, net in enumerate(circuit.get("nets") or []):
                pins = set()
                for pin in net.get("pins") or []:
                    refdes, number = norm(pin.get("refdes")), norm(pin.get("pin"))
                    if refdes and number:
                        pins.add((refdes, number))
                    else:
                        issues.append(f"{label}[{ci}].nets[{ni}] has an incomplete pin")
                if len(pins) < 2:
                    issues.append(f"{label}[{ci}].nets[{ni}] has fewer than two unique pins")
                else:
                    if frozenset(pins) in output:
                        issues.append(f"duplicate {label} pin group")
                    output.add(frozenset(pins))
        return output

    gg = groups(gold.get("reference_circuits"), "gold circuit")
    pg = groups(prediction.get("reference_circuits"), "predicted circuit")
    gold_edges = {frozenset(edge) for group in gg for edge in combinations(sorted(group), 2)}
    pred_edges = {frozenset(edge) for group in pg for edge in combinations(sorted(group), 2)}
    result["reference_circuit_nets"] = {
        "exact_groups": prf(len(gg & pg), len(pg), len(gg)),
        "pin_connectivity_pairs": prf(len(gold_edges & pred_edges), len(pred_edges), len(gold_edges)),
        "missing_groups": [sorted(map(list, x)) for x in sorted(gg - pg, key=repr)],
        "unexpected_groups": [sorted(map(list, x)) for x in sorted(pg - gg, key=repr)],
    }

    matched_fact_pages = sum(bool(pf[key].get("evidence", {}).get("page"))
                             for key in gf if key in pf)
    matched_pin_pages = sum(bool(pp[key].get("evidence", {}).get("page"))
                            for key in gp if key in pp)
    matched_mapping_pages = set()
    for row in prediction.get("pin_pad_mappings", []) or []:
        pair = (norm(row.get("symbol_pin")), norm(row.get("footprint_pad")))
        if pair in gm and row.get("evidence", {}).get("page"):
            matched_mapping_pages.add(pair)
    matched_net_pages = set()
    for circuit in prediction.get("reference_circuits", []) or []:
        for net in circuit.get("nets", []) or []:
            pins = frozenset((norm(pin.get("refdes")), norm(pin.get("pin")))
                             for pin in net.get("pins", []) or [])
            if pins in gg and net.get("evidence", {}).get("page"):
                matched_net_pages.add(pins)
    gold_count = len(gf) + len(gp) + len(gm) + len(gg)
    page_count = matched_fact_pages + matched_pin_pages + len(matched_mapping_pages) + len(matched_net_pages)
    result["evidence_page_coverage"] = {
        "with_page": page_count, "gold_item_count": gold_count,
        "coverage": round(page_count / gold_count, 4) if gold_count else 1.0,
        "note": "Page presence only; quote support and bbox correctness are not verified."}
    result["issues"] = issues
    result["scope_note"] = (
        "Exact normalized values and labels ignore case and whitespace. Net names are ignored; "
        "topology uses exact pin groups and pairwise pin connectivity. This does not validate "
        "evidence semantics, electrical correctness, or abstention behavior.")
    return result


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("gold", type=Path)
    parser.add_argument("prediction", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        gold = json.loads(args.gold.read_text(encoding="utf-8"))
        prediction = json.loads(args.prediction.read_text(encoding="utf-8"))
        schema = json.loads(PREDICTION_SCHEMA.read_text(encoding="utf-8"))
        validator = Draft202012Validator(schema)
        validation_errors = sorted(validator.iter_errors(prediction),
                                   key=lambda e: list(map(str, e.absolute_path)))
        if validation_errors:
            print(json.dumps({"ok": False, "validation_errors": [
                {"path": "/" + "/".join(map(str, e.absolute_path)), "message": e.message}
                for e in validation_errors]}, ensure_ascii=False, indent=2))
            return 2
        result = score_records(gold, prediction)
    except (OSError, json.JSONDecodeError, AttributeError, TypeError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        return 1
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
