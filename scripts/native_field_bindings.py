"""Explicit native PDF statistic bindings; lexical candidates, never engineering approval."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

from jsonschema.exceptions import ValidationError
import evidence_base as eb
import field_semantics as fs
import kb
import native_stat_candidates as nc
import structure_chunks as sc

ADAPTER = "native-field-binding-v1"
SCHEMAS = Path(__file__).resolve().parents[1] / "knowledge/schemas"
PLAN_SCHEMA = SCHEMAS / "native-field-binding-plan-v1.schema.json"
REPORT_SCHEMA = SCHEMAS / "native-field-binding-report-v1.schema.json"
MAX_PLAN_BYTES = 1024 * 1024
MAX_REPORT_BYTES = 64 * 1024 * 1024
LIMITATIONS = ["Lexical extraction only; parameter/statistic assignment remains unverified.",
               "Condition coverage not evaluated; an empty conditions object never means unconditional.",
               "No human review, engineering verification, semantic proof or pin extraction.",
               "Standalone field records do not inherit native-run ancestry; consumers must use verify-fields."]


def strict_plan(data):
    if not isinstance(data, bytes) or len(data) > MAX_PLAN_BYTES:
        raise ValueError("Plan bytes exceed budget or are not bytes")
    value = nc.strict_json(data)
    def visit(item, depth=0):
        if depth > 16:
            raise ValueError("Plan depth budget exceeded")
        if isinstance(item, dict):
            for v in item.values():
                visit(v, depth + 1)
        elif isinstance(item, list):
            for v in item:
                visit(v, depth + 1)
    visit(value)
    eb.configuration_validator(PLAN_SCHEMA).validate(value)
    if type(value["schema_version"]) is not int:
        raise ValueError("Plan version must be integer")
    for b in value["bindings"]:
        if (b["field"] != fs.norm(b["field"]).replace(" ", "_") or
                not b["field"].endswith("_" + {"MIN": "minimum", "TYP": "typical", "MAX": "maximum"}[b["statistic"]])):
            raise ValueError("Field must be a canonical parameter/statistic name")
        for key in ("page", "row_index", "parameter_column"):
            if type(b[key]) is not int:
                raise ValueError("Plan coordinates must be integers")
        for a in ([b["category_evidence"]] if b["category_evidence"] else []) + b["condition_evidence"]:
            if type(a["page"]) is not int:
                raise ValueError("Evidence page must be integer")
    addresses = [(b["page"], b["table_id"], b["row_index"], b["statistic"], b["parameter_column"]) for b in value["bindings"]]
    if len(set(addresses)) != len(addresses):
        raise ValueError("Duplicate requested binding address")
    return value


def implementation():
    return {k: kb.file_digest(v) for k, v in {
        "provider": Path(__file__), "plan_schema": PLAN_SCHEMA, "report_schema": REPORT_SCHEMA,
        "field_schema": SCHEMAS / "field-assertions-v3.schema.json", "field_semantics": Path(fs.__file__),
        "structure_chunks": Path(sc.__file__), "native_provider": Path(nc.__file__),
        "store_reader": Path(eb.__file__), "store_core": Path(kb.__file__)}.items()}


def validate_report(report):
    """Validate internal contracts even before expensive native reconstruction."""
    eb.configuration_validator(REPORT_SCHEMA).validate(report)
    data = bytes.fromhex(report["plan_bytes_hex"])
    plan = strict_plan(data)
    if (eb.encode(plan) != eb.encode(report["plan"]) or hashlib.sha256(data).hexdigest() != report["plan_sha256"] or
            plan["native_run_record_id"] != report["native_run_record_id"]):
        raise ValueError("Report plan bytes/hash/identity mismatch")
    assertions = report["assertions"]
    fields = assertions["fields"]
    if (eb.identity(assertions) != report["assertions_sha256"] or
            assertions["structure_record_id"] != report["structure_record_id"] or
            assertions["source_sha256"] != report["source_sha256"] or
            assertions["set_id"] != ADAPTER + ":" + report["plan_sha256"]):
        raise ValueError("Report assertion hash/identity mismatch")
    if len(fields) != len(plan["bindings"]) or len(fields) != len(report["diagnostics"]):
        raise ValueError("Report binding/field/diagnostic counts disagree")
    for field, binding, diagnostic in zip(fields, plan["bindings"], report["diagnostics"]):
        if (field["field"] != binding["field"] or field["field"] != diagnostic["field"] or
                field["category"] != binding["category"] or field["value_state"] != diagnostic["state"] or
                field["assessment"] != "extracted" or field["semantic_binding"] is not None or
                "review" in field or field["value_state"] not in {"known", "unknown"} or
                bool(diagnostic["reasons"]) != (field["value_state"] == "unknown")):
            raise ValueError("Report field/diagnostic state mismatch or escalation")
    expected_counts = {s: sum(f["value_state"] == s for f in fields) for s in ("known", "unknown")}
    if report["counts"] != expected_counts:
        raise ValueError("Report counts disagree")
    return True


def contains(outer, inner):
    return all((outer[0] - .01 <= inner[0], outer[1] - .01 <= inner[1],
                outer[2] + .01 >= inner[2], outer[3] + .01 >= inner[3]))


def overlap(a, b):
    return min(a[2], b[2]) > max(a[0], b[0]) + .01 and min(a[3], b[3]) > max(a[1], b[1]) + .01


def category_title(block):
    text = fs.norm(re.sub(r"^\s*\d+(?:\.\d+)*[.)]?\s+", "", block.get("text", "")))
    return fs.CATEGORIES.get(text)


def anchor(structure, page, block, role=None):
    a = {"structure_record_id": structure, "page": page, "block_id": block["id"], "quote": sc.block_text(block)}
    return {**a, "role": role} if role else a


def exact_reference(reference, page, table):
    if reference["page"] != page["page"]:
        raise ValueError("Cross-page category/condition evidence rejected")
    matches = [x for x in page["blocks"] + [table] if x["id"] == reference["block_id"]]
    if len(matches) != 1 or reference["quote"] != sc.block_text(matches[0]):
        raise ValueError("Category/condition requires full original selected-page block")
    return matches[0]


def _build(root, data, allow_historical=False):
    plan = strict_plan(data)
    before = implementation()
    native_id = plan["native_run_record_id"]
    native = nc.show(root, native_id, allow_historical)["report"]
    native_record = eb.load_record(root, native_id)[0]
    sid = native["structure_record_id"]
    document, source = eb.load_structure(root, sid)
    plan_hash = hashlib.sha256(data).hexdigest()
    fields, diagnostics = [], []
    for binding in plan["bindings"]:
        selected = [t for t in native["tables"] if t["page"] == binding["page"] and
                    t["geometry"]["table_id"] == binding["table_id"]]
        if len(selected) != 1:
            raise ValueError("Expected unique page/table")
        geom = selected[0]["geometry"]
        table = geom["original_table"]
        rows = [r for r in geom["rows"] if r["row_index"] == binding["row_index"]]
        if len(rows) != 1 or binding["statistic"] not in rows[0]["columns"]:
            raise ValueError("Expected unique row and existing statistic")
        row = rows[0]
        column = binding["parameter_column"]
        if column >= len(row["original_row"]):
            raise ValueError("Parameter column outside original row")
        parameter = row["original_row"][column]
        missing_parameter = not isinstance(parameter, str) or not parameter.strip()
        expected_name = fs.norm(parameter).replace(" ", "_") + "_" + {
            "MIN": "minimum", "TYP": "typical", "MAX": "maximum"}[binding["statistic"]]
        if not missing_parameter and binding["field"] != expected_name:
            raise ValueError("Requested field must match full original parameter/statistic name")
        page = document["pages"][binding["page"] - 1]
        titles = [b for b in page["blocks"] if category_title(b) and b["bbox"][3] <= table["bbox"][1] + .01]
        nearest = max(titles, key=lambda b: b["bbox"][3]) if titles else None
        cat = binding["category_evidence"]
        if cat:
            block = exact_reference(cat, page, table)
            if nearest is None or block["id"] != nearest["id"] or category_title(block) != binding["category"]:
                raise ValueError("Category must match nearest recognized preceding title")
        elif binding["category"] != "other":
            raise ValueError("Non-other category requires explicit category evidence")
        conditions = {}
        for i, ref in enumerate(binding["condition_evidence"]):
            block = exact_reference(ref, page, table)
            in_row = row["row_y"] is not None and row["row_y"][0] - .01 <= block["bbox"][1] and block["bbox"][3] <= row["row_y"][1] + .01
            before_table = nearest is not None and nearest["bbox"][3] <= block["bbox"][1] and block["bbox"][3] <= table["bbox"][1]
            other_table = any(t["id"] != table["id"] and overlap(t["bbox"], block["bbox"]) for t in page["tables"])
            if other_table or not (block["id"] == table["id"] or (in_row and contains(table["bbox"], block["bbox"])) or before_table):
                raise ValueError("Condition outside selected row/table or nearest category context")
            conditions[f"raw_context_{i}"] = sc.block_text(block)
        reasons = ["parameter-text-unresolved"] if missing_parameter else []
        box = row["original_row_cells"][column]
        y = row["row_y"]
        if (box is None or y is None or row["row_index"] == geom["header_row_index"] or
                box[1] < y[0] - .01 or box[3] > y[1] + .01 or
                not geom["x_edges"] or box[2] > geom["x_edges"][0] + .01 or
                any(overlap(box, other) for j, other in enumerate(row["original_row_cells"]) if j != column and other is not None)):
            reasons.append("parameter-geometry-unresolved")
        stat, unit = row["columns"][binding["statistic"]], row["columns"].get("UNIT")
        if stat["state"] != "candidate":
            reasons.append("statistic-unresolved")
        if unit is None or unit["state"] != "candidate" or unit["lexical_value"] not in fs.UNITS:
            reasons.append("unit-unresolved")
        primary = []
        if not reasons:
            for block in page["blocks"]:
                text = block.get("text", "")
                if (fs.norm(parameter) in fs.norm(text) and
                        all(contains(block["bbox"], w["bbox"]) and w["text"] in text.split() for w in stat["words"])):
                    primary.append(block)
            if len(primary) != 1:
                reasons.append("unique-original-parameter-numeric-block-unresolved")
        known = not reasons
        supports = [anchor(sid, page["page"], table, "value-row")]
        supports += [anchor(sid, page["page"], b, "context") for b in page["blocks"] if b.get("text", "").strip()]
        address = "; ".join(f"{k}={binding[k]}" for k in ("page", "table_id", "row_index", "statistic", "parameter_column"))
        reason = f"native-run={native_id}; plan-sha256={plan_hash}; {address}; assignment={stat['assignment_basis']}; unverified; condition-coverage=not-evaluated"
        fields.append({"entity": {k: source.get("metadata", {}).get(v) or None for k, v in
                                  [("manufacturer", "manufacturer"), ("mpn", "mpn"), ("package", "package"), ("document_revision", "revision")]},
                       "field": binding["field"], "category": binding["category"],
                       "value": stat["lexical_value"] if known else None,
                       "unit": unit["lexical_value"] if known else None, "conditions": conditions,
                       "evidence": anchor(sid, page["page"], primary[0]) if known else None,
                       "supporting_evidence": supports, "assessment": "extracted", "semantic_binding": None,
                       "value_state": "known" if known else "unknown", "reason": reason + "; " + ",".join(reasons)})
        diagnostics.append({"field": binding["field"], "state": "known" if known else "unknown",
                            "reasons": reasons, "assignment_basis": stat["assignment_basis"], "condition_coverage": "not-evaluated"})
    assertions = {"schema_version": 3, "set_id": ADAPTER + ":" + plan_hash,
                  "structure_record_id": sid, "source_sha256": source["sha256"], "fields": fields}
    eb.validate_assertions(root, assertions)
    checks = eb.assertion_semantics(root, assertions)
    for field, check in zip(fields, checks):
        if check["semantic_check"]["state"] != ("requires-review" if field["value_state"] == "known" else "unknown"):
            raise ValueError("Unexpected semantic state escalation")
    report = {"schema_version": 1, "adapter": ADAPTER, "plan": plan, "plan_sha256": plan_hash,
              "plan_bytes_hex": data.hex(), "native_run_record_id": native_id,
              "native_run_sha256": native_record["sha256"],
              **{k: native[k] for k in ("structure_record_id", "structure_sha256", "source_record_id", "source_sha256")},
              "implementation": before, "assertions": assertions, "assertions_sha256": eb.identity(assertions),
              "diagnostics": diagnostics, "counts": {s: sum(f["value_state"] == s for f in fields) for s in ("known", "unknown")},
              "limitations": LIMITATIONS.copy()}
    validate_report(report)
    if len(eb.encode(report)) > MAX_REPORT_BYTES:
        raise ValueError("Report budget exceeded")
    if implementation() != before:
        raise ValueError("Implementation changed during binding")
    return report


def build(root, planbytes, allow_historical=False):
    root = nc.project_path(root)
    if type(allow_historical) is not bool:
        raise ValueError("Historical flag must be boolean")
    with eb.verification_scope(root):
        return _build(root, planbytes, allow_historical)


def propose(root, plan_path, output, fields):
    root, plan_path, output, fields = map(nc.project_path, (root, plan_path, output, fields))
    eb.require_write_scope(root)
    if output == fields or any(p.exists() or p.is_relative_to(root) or root.is_relative_to(p) for p in (output, fields)):
        raise ValueError("Outputs must be distinct new files outside the store")
    data = nc.limited_bytes(plan_path, MAX_PLAN_BYTES)
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            report = _build(root, data)
            parent = eb.load_record(root, report["native_run_record_id"])[0]
        with tempfile.TemporaryDirectory() as directory:
            artifact = Path(directory) / "binding.json"
            artifact.write_bytes(eb.encode(report))
            rid = kb._add(root, artifact, f"run://{ADAPTER}/{eb.identity(report)}", kind="pipeline-run",
                          derived_from=parent["record_id"], license=parent["license"])
        try:
            for path, value in ((output, report), (fields, report["assertions"])):
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open("xb") as stream:
                    stream.write(eb.encode(value)); stream.flush(); os.fsync(stream.fileno())
        except OSError as exc:
            raise OSError(f"Run {rid} archived; external output write failed: {exc}") from exc
    return {"ok": True, "run_record_id": rid, "report_sha256": eb.identity(report),
            "assertions_sha256": report["assertions_sha256"], "counts": report["counts"], "fields_imported": False}


def show(root, record_id, allow_historical=False):
    root = nc.project_path(root)
    if type(allow_historical) is not bool:
        raise ValueError("Historical flag must be boolean")
    with eb.verification_scope(root):
        record, path = eb.load_record(root, record_id)
        if record["kind"] != "pipeline-run":
            raise ValueError("Expected binding pipeline-run")
        report = nc.strict_json(nc.limited_bytes(path, MAX_REPORT_BYTES))
        validate_report(report)
        parent = eb.load_record(root, report["native_run_record_id"])[0]
        if record["derived_from"] != parent["record_id"] or record["license"] != parent["license"]:
            raise ValueError("Binding parent/license inheritance mismatch")
        if not allow_historical and record_id not in {r["record_id"] for r in eb.active_records(eb.verified_records(root))}:
            raise ValueError("Binding or ancestor revision is no longer active")
        expected = _build(root, bytes.fromhex(report["plan_bytes_hex"]), allow_historical)
        if eb.encode(expected) != eb.encode(report):
            raise ValueError("Binding reconstruction mismatch")
        return {"ok": True, "run_record_id": record_id, "historical": allow_historical, "reconstructed": True, "report": report}


def verify_fields(root, binding_run_id, field_record_id, allow_historical=False):
    root = nc.project_path(root)
    with eb.verification_scope(root):
        report = show(root, binding_run_id, allow_historical)["report"]
        record, path = eb.load_record(root, field_record_id)
        parent = eb.load_record(root, binding_run_id)[0]
        assertions = nc.strict_json(nc.limited_bytes(path, MAX_REPORT_BYTES))
        if record["kind"] != "field-assertions" or record["derived_from"] != report["structure_record_id"] or record["license"] != parent["license"]:
            raise ValueError("Field record kind/structure/license mismatch")
        if eb.encode(assertions) != eb.encode(report["assertions"]) or record["sha256"] != report["assertions_sha256"]:
            raise ValueError("Field assertions differ from reconstructed binding")
        if not allow_historical and field_record_id not in {r["record_id"] for r in eb.active_records(eb.verified_records(root))}:
            raise ValueError("Field record or ancestor revision is no longer active")
        return {"ok": True, "run_record_id": binding_run_id, "binding_run_record_id": binding_run_id, "binding_run_sha256": parent["sha256"],
                "field_record_id": field_record_id, "field_sha256": record["sha256"], "historical": allow_historical,
                "assertions_sha256": report["assertions_sha256"], "native_dependencies_checked": True,
                "native_dependency_check": "reconstructed-with-explicit-historical-policy",
                "semantic_checks": eb.assertion_semantics(root, assertions)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("knowledge"))
    sub = parser.add_subparsers(dest="command", required=True)
    cmd = sub.add_parser("propose")
    for flag in ("plan", "output", "fields"):
        cmd.add_argument("--" + flag, type=Path, required=True)
    for name in ("show", "verify-fields"):
        cmd = sub.add_parser(name); cmd.add_argument("run")
        if name == "verify-fields":
            cmd.add_argument("field")
        cmd.add_argument("--allow-historical", action="store_true")
    args = parser.parse_args()
    try:
        if args.command == "propose":
            result = propose(args.root, args.plan, args.output, args.fields)
        elif args.command == "show":
            result = show(args.root, args.run, args.allow_historical)
        else:
            result = verify_fields(args.root, args.run, args.field, args.allow_historical)
    except (ValueError, OSError, KeyError, TypeError, ImportError, ValidationError, RecursionError) as exc:
        result = {"ok": False, "error": type(exc).__name__, "message": str(exc)}
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))
    raise SystemExit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
