"""Reconstructable native-source candidate field v4; no engineering approval."""
import argparse
import copy
import json
import os
from pathlib import Path

from jsonschema.exceptions import ValidationError
import evidence_base as eb
import kb
import native_field_bindings as nfb
import native_stat_candidates as nc

SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/field-assertions-v4.schema.json"
REF_KEYS = ("binding_run_record_id", "binding_run_sha256", "native_run_record_id", "native_run_sha256",
            "plan_sha256", "assertions_sha256", "native_fields_provider_sha256", "field_schema_v4_sha256")


def implementation_refs():
    """Current producer/schema identities, computed without embedded constants."""
    return {"native_fields_provider_sha256": kb.file_digest(Path(__file__)),
            "field_schema_v4_sha256": kb.file_digest(SCHEMA)}


def _dependencies(root, binding_run_id, allow_historical):
    """Historical replay never exempts evaluation ancestry or license checks."""
    records = eb.verified_records(root)
    by_id = {r["record_id"]: r for r in records}
    excluded = kb.evaluation_record_ids(records)
    active = {r["record_id"] for r in eb.active_records(records)}
    current, trail = binding_run_id, []
    while current:
        if current in trail or current not in by_id:
            raise ValueError("Native dependency cycle or missing record")
        if current in excluded:
            raise ValueError("Evaluation record ancestry cannot become native fields, including historical replay")
        if not allow_historical and current not in active:
            raise ValueError("Native dependency is no longer active")
        record = eb.load_record(root, current)[0]
        trail.append(current)
        parent = record.get("derived_from")
        if parent and (parent not in by_id or record["license"] != by_id[parent]["license"]):
            raise ValueError("Native dependency license inheritance mismatch or missing parent")
        current = parent
    return trail


def _from_report(root, binding_run_id, report):
    binding = eb.load_record(root, binding_run_id)[0]
    return {"schema_version": 4, "set_id": "native-fields-v4:" + binding_run_id,
            "structure_record_id": report["structure_record_id"], "source_sha256": report["source_sha256"],
            "fields": copy.deepcopy(report["assertions"]["fields"]),
            "native_binding": {"binding_run_record_id": binding_run_id, "binding_run_sha256": binding["sha256"],
                               **{k: report[k] for k in REF_KEYS[2:6]}, **implementation_refs()}}


def build(root, binding_run_id, allow_historical=False):
    root = nc.project_path(root)
    if type(allow_historical) is not bool:
        raise ValueError("Historical flag must be boolean")
    with eb.verification_scope(root):
        _dependencies(root, binding_run_id, allow_historical)
        report = nfb.show(root, binding_run_id, allow_historical)["report"]
        assertions = _from_report(root, binding_run_id, report)
        eb.configuration_validator(SCHEMA).validate(assertions)
        return assertions


@eb.memoized_verification
def _validated_report(root, assertions, allow_historical):
    if type(allow_historical) is not bool:
        raise ValueError("Historical flag must be boolean")
    eb.configuration_validator(SCHEMA).validate(assertions)
    if type(assertions["schema_version"]) is not int:
        raise ValueError("Native field version must be integer")
    eb.encode(assertions)
    binding_id = assertions["native_binding"]["binding_run_record_id"]
    if any(assertions["native_binding"][key] != value for key, value in implementation_refs().items()):
        raise ValueError("Native field producer/schema implementation identity is stale")
    _dependencies(root, binding_id, allow_historical)
    report = nfb.show(root, binding_id, allow_historical)["report"]
    if eb.encode(assertions) != eb.encode(_from_report(root, binding_id, report)):
        raise ValueError("Native field v4 differs from complete reconstructed binding; values, states and provenance are immutable")
    return report


def validate(root, assertions, allow_historical=True):
    root = nc.project_path(root)
    with eb.verification_scope(root):
        _validated_report(root, assertions, allow_historical)
        return True


def provenance(root, assertions, field):
    root = nc.project_path(root)
    with eb.verification_scope(root):
        report = _validated_report(root, assertions, True)
        indices = [i for i, f in enumerate(assertions["fields"]) if eb.encode(f) == eb.encode(field)]
        if len(indices) != 1:
            raise ValueError("Native field provenance requires one complete exact field payload")
        i = indices[0]
        return {**copy.deepcopy(assertions["native_binding"]), "binding": copy.deepcopy(report["plan"]["bindings"][i]),
                "diagnostic": copy.deepcopy(report["diagnostics"][i])}


def export_fields(root, binding_run_id, output):
    root, output = nc.project_path(root), nc.project_path(output)
    if output.exists() or output.is_relative_to(root) or root.is_relative_to(output):
        raise ValueError("Output must be a new file outside the store")
    assertions = build(root, binding_run_id)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("xb") as stream:
        stream.write(eb.encode(assertions)); stream.flush(); os.fsync(stream.fileno())
    return {"ok": True, "binding_run_record_id": binding_run_id, "assertions_sha256": eb.identity(assertions),
            "fields": len(assertions["fields"]), "output": str(output), "fields_imported": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("knowledge"))
    sub = parser.add_subparsers(dest="command", required=True)
    cmd = sub.add_parser("export"); cmd.add_argument("binding_run_id"); cmd.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = export_fields(args.root, args.binding_run_id, args.output)
    except (ValueError, OSError, KeyError, TypeError, ImportError, ValidationError, RecursionError) as exc:
        result = {"ok": False, "error": type(exc).__name__, "message": str(exc)}
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))
    raise SystemExit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
