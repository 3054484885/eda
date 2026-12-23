"""Fail-closed validation for a future M4.1 E5 independent-readback receipt.

The validator checks the receipt contract only.  It does not authenticate an
EDA process, inspect an EPRJ3 project, or turn a producer assertion into an
engineering verification.  A receipt is accepted only when every required
save/close/reopen, artifact, coverage, revision, pin and DRC field is present
and internally consistent.  Missing data is reported as a blocker.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from datetime import datetime
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator, FormatChecker


SHA256 = re.compile(r"^[0-9a-fA-F]{64}$")
REQUIRED_ARTIFACTS = {"manifest", "inventory", "schematic_page", "pcb_page", "enet"}
REQUIRED_COVERAGE = REQUIRED_ARTIFACTS | {"simulation_file", "hierarchy_block"}
ALLOWED_ARTIFACTS = REQUIRED_COVERAGE
REQUIRED_CHECKS = {"pin_net", "pin_pad", "drc"}
SCHEMA_PATH = Path(__file__).resolve().parents[1] / "knowledge" / "schemas" / "m41-e5-independent-readback-v3.schema.json"


def _schema_errors(receipt: Any) -> list[str]:
    try:
        schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema, format_checker=FormatChecker())
        errors = sorted(validator.iter_errors(receipt), key=lambda item: (tuple(str(x) for x in item.absolute_path), item.message))
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as exc:
        return [f"schema-unavailable:{type(exc).__name__}"]
    return ["schema-invalid:" + "/".join(str(x) for x in error.absolute_path) + ":" + error.validator for error in errors]


def _reject_duplicate_members(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate-json-member")
        result[key] = value
    return result


def _reject_non_json_constant(value: str) -> None:
    raise ValueError("invalid-json-constant:" + value)


def _text(value: Any) -> bool:
    return type(value) is str and bool(value.strip())


def _digest(value: Any) -> bool:
    return type(value) is str and SHA256.fullmatch(value) is not None


def _block(blockers: list[str], label: str, condition: bool) -> None:
    if not condition:
        blockers.append(label)


def _timestamp(value: Any) -> datetime | None:
    if not _text(value):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, TypeError, OverflowError):
        return None
    return parsed if parsed.tzinfo is not None and parsed.utcoffset() is not None else None


def validate(receipt: Any, *, trusted_authority_verifiers: set[str] | None = None) -> dict[str, Any]:
    """Return a diagnostic result without raising on untrusted JSON input."""
    blockers: list[str] = []
    if not isinstance(receipt, dict):
        return {"schema_version": 1, "state": "blocked", "blockers": ["receipt-not-object"]}
    blockers.extend(_schema_errors(receipt))

    _block(blockers, "schema-version", receipt.get("schema_version") == 3)
    for key in ("run_id", "snapshot_id", "project_uuid"):
        _block(blockers, f"missing-{key}", _text(receipt.get(key)))
    _block(blockers, "invalid-root-sha256", _digest(receipt.get("root_sha256")))
    receipt_identity = {key: receipt.get(key) for key in ("run_id", "snapshot_id", "project_uuid", "root_sha256")}
    lineage = receipt.get("lineage")
    if not isinstance(lineage, dict):
        blockers.append("missing-saved-snapshot-lineage")
    else:
        for field in ("saved_snapshot_id", "saved_root_sha256", "saved_inventory_sha256", "reopen_copy_snapshot_id", "reopen_copy_root_sha256", "reopen_copy_inventory_sha256", "copy_evidence_id"):
            _block(blockers, f"lineage-missing-{field}", _text(lineage.get(field)) if field.endswith(("snapshot_id", "evidence_id")) else _digest(lineage.get(field)))
        _block(blockers, "saved-snapshot-root-mismatch", lineage.get("saved_root_sha256") == receipt_identity["root_sha256"])
        _block(blockers, "saved-snapshot-and-reopen-root-differ", lineage.get("saved_root_sha256") == lineage.get("reopen_copy_root_sha256"))
        _block(blockers, "saved-snapshot-and-reopen-inventory-differ", lineage.get("saved_inventory_sha256") == lineage.get("reopen_copy_inventory_sha256"))

    launches = receipt.get("launches")
    launch_by_role: dict[str, dict[str, Any]] = {}
    if not isinstance(launches, list) or len(launches) != 2:
        blockers.append("exactly-two-launches-required")
    else:
        for row in launches:
            if not isinstance(row, dict) or row.get("role") not in {"writer", "reader"}:
                blockers.append("malformed-launch-role")
                continue
            role = row["role"]
            if role in launch_by_role:
                blockers.append(f"duplicate-launch-role:{role}")
            launch_by_role[role] = row
            _block(blockers, f"launch-{role}-missing-run-id", _text(row.get("run_id")))
            _block(blockers, f"launch-{role}-identity-mismatch", row.get("snapshot_id") == receipt_identity["snapshot_id"] and row.get("root_sha256") == receipt_identity["root_sha256"])
            _block(blockers, f"launch-{role}-missing-process", isinstance(row.get("process_identity"), dict) and _text(row["process_identity"].get("instance_key")) and type(row["process_identity"].get("pid")) is int and row["process_identity"]["pid"] > 0 and _text(row["process_identity"].get("started_at")))
            _block(blockers, f"launch-{role}-missing-project-id", _text(row.get("project_uuid")))
            _block(blockers, f"launch-{role}-not-exited", row.get("exit_state") == "confirmed-exit" if role == "writer" else row.get("exit_state") == "active-readback-complete")
        _block(blockers, "writer-launch-missing", "writer" in launch_by_role)
        _block(blockers, "reader-launch-missing", "reader" in launch_by_role)
        if "writer" in launch_by_role and "reader" in launch_by_role:
            writer, reader = launch_by_role["writer"], launch_by_role["reader"]
            _block(blockers, "launch-run-reused", _text(writer.get("run_id")) and _text(reader.get("run_id")) and writer["run_id"] != reader["run_id"])
            wproc, rproc = writer.get("process_identity"), reader.get("process_identity")
            if isinstance(wproc, dict) and isinstance(rproc, dict):
                _block(blockers, "launch-process-reused", _text(wproc.get("instance_key")) and _text(rproc.get("instance_key")) and wproc["instance_key"] != rproc["instance_key"] and (wproc.get("pid") != rproc.get("pid") or wproc.get("started_at") != rproc.get("started_at")))
                _block(blockers, "writer-source-process-is-distinct", _text(writer.get("input_process_instance_key")) and wproc.get("instance_key") != writer.get("input_process_instance_key"))
                _block(blockers, "reader-does-not-use-declared-saved-copy", lineage is not None and reader.get("snapshot_id") == lineage.get("reopen_copy_snapshot_id") and reader.get("opened_root_sha256") == lineage.get("reopen_copy_root_sha256") and reader.get("opened_inventory_sha256") == lineage.get("reopen_copy_inventory_sha256"))
    save_close = receipt.get("save_close")
    if not isinstance(save_close, dict):
        blockers.append("missing-save-close")
    else:
        _block(blockers, "save-not-confirmed", save_close.get("save") == "saved")
        _block(blockers, "persist-barrier-not-confirmed", save_close.get("persist_barrier") == "drained" and _text(save_close.get("persist_evidence_id")))
        _block(blockers, "close-not-confirmed", save_close.get("close") == "closed")
        _block(blockers, "document-tab-not-confirmed-closed", save_close.get("tab_state") == "absent" and _text(save_close.get("tab_close_evidence_id")))
        _block(blockers, "save-close-missing-evidence", _text(save_close.get("save_evidence_id")) and _text(save_close.get("close_evidence_id")))
        if "writer" in launch_by_role:
            _block(blockers, "save-close-run-mismatch", save_close.get("run_id") == launch_by_role["writer"].get("run_id"))
        _block(blockers, "save-close-tree-not-drained", save_close.get("possible_residual_pids") == [])
        if "writer" in launch_by_role:
            _block(blockers, "save-close-process-mismatch", save_close.get("process_identity") == launch_by_role["writer"].get("process_identity"))

    reopen = receipt.get("independent_reopen")
    if not isinstance(reopen, dict):
        blockers.append("missing-independent-reopen")
    else:
        original = reopen.get("original_process_identity")
        _block(blockers, "reopen-not-confirmed", reopen.get("result") == "reopened")
        _block(blockers, "reopen-not-independent", reopen.get("independent") is True)
        identity = reopen.get("process_identity")
        _block(
            blockers,
            "missing-fresh-process-identity",
            isinstance(identity, dict)
            and _text(identity.get("instance_key"))
            and type(identity.get("pid")) is int
            and identity["pid"] > 0
            and _text(identity.get("started_at")),
        )
        _block(
            blockers,
            "missing-original-process-identity",
            isinstance(original, dict)
            and _text(original.get("instance_key"))
            and type(original.get("pid")) is int
            and original["pid"] > 0
            and _text(original.get("started_at")),
        )
        if isinstance(original, dict) and isinstance(identity, dict) and _text(original.get("instance_key")) and _text(identity.get("instance_key")):
            _block(blockers, "reopen-process-instance-reused", original["instance_key"] != identity["instance_key"])
        if "reader" in launch_by_role:
            _block(blockers, "writer-process-identity-mismatch", original == launch_by_role.get("writer", {}).get("process_identity"))
            _block(blockers, "reopen-run-mismatch", reopen.get("run_id") == launch_by_role["reader"].get("run_id"))
            _block(blockers, "reader-launch-process-mismatch", identity == launch_by_role["reader"].get("process_identity"))
        _block(blockers, "saved-copy-root-not-rechecked", _digest(reopen.get("saved_copy_root_sha256")) and _digest(reopen.get("saved_copy_inventory_sha256")) and _text(reopen.get("saved_copy_evidence_id")))
        if "reader" in launch_by_role:
            _block(blockers, "reader-project-does-not-match-saved-copy", reopen.get("saved_copy_project_uuid") == launch_by_role["reader"].get("project_uuid"))
            _block(blockers, "reader-root-does-not-match-saved-copy", reopen.get("saved_copy_root_sha256") == launch_by_role["reader"].get("opened_root_sha256"))
            _block(blockers, "reader-inventory-does-not-match-saved-copy", reopen.get("saved_copy_inventory_sha256") == launch_by_role["reader"].get("opened_inventory_sha256"))
            if isinstance(lineage, dict):
                _block(blockers, "reader-copy-root-does-not-match-sealed-snapshot", reopen.get("saved_copy_root_sha256") == lineage.get("saved_root_sha256"))
                _block(blockers, "reader-copy-inventory-does-not-match-sealed-snapshot", reopen.get("saved_copy_inventory_sha256") == lineage.get("saved_inventory_sha256"))
            writer = launch_by_role.get("writer", {})
            _block(blockers, "saved-copy-not-derived-from-writer-input", _digest(writer.get("opened_root_sha256")) and _digest(writer.get("opened_inventory_sha256")) and reopen.get("saved_copy_root_sha256") == writer.get("opened_root_sha256") and reopen.get("saved_copy_inventory_sha256") == writer.get("opened_inventory_sha256"))
        writer_exit = _timestamp(launch_by_role.get("writer", {}).get("exit_observed_at"))
        snapshot_sealed = _timestamp(launch_by_role.get("writer", {}).get("saved_snapshot_sealed_at"))
        reader_start = _timestamp(launch_by_role.get("reader", {}).get("started_at"))
        _block(blockers, "writer-exit-time-not-proven", writer_exit is not None)
        _block(blockers, "saved-snapshot-seal-time-not-proven", snapshot_sealed is not None)
        _block(blockers, "reader-start-time-not-proven", reader_start is not None)
        _block(blockers, "launch-order-not-proven", bool(writer_exit and snapshot_sealed and reader_start and writer_exit <= snapshot_sealed < reader_start))

    artifacts = receipt.get("artifact_comparisons")
    seen: set[str] = set()
    if not isinstance(artifacts, list) or not artifacts:
        blockers.append("missing-artifact-comparisons")
    else:
        for index, artifact in enumerate(artifacts):
            if not isinstance(artifact, dict):
                blockers.append(f"artifact-{index}-not-object")
                continue
            kind = artifact.get("kind")
            if not _text(kind):
                blockers.append(f"artifact-{index}-missing-kind")
                continue
            if kind not in ALLOWED_ARTIFACTS:
                blockers.append(f"unsupported-artifact-kind:{kind}")
                continue
            if kind in seen:
                blockers.append(f"duplicate-artifact-kind:{kind}")
            seen.add(kind)
            _block(blockers, f"artifact-{kind}-identity-mismatch", artifact.get("snapshot_id") == receipt_identity["snapshot_id"] and artifact.get("root_sha256") == receipt_identity["root_sha256"] and artifact.get("project_uuid") == launch_by_role.get("reader", {}).get("project_uuid"))
            _block(blockers, f"artifact-{kind}-run-mismatch", artifact.get("run_id") == launch_by_role.get("reader", {}).get("run_id"))
            _block(blockers, f"artifact-{kind}-not-equal", artifact.get("state") == "equal")
            original_digest, reopened_digest = artifact.get("original_sha256"), artifact.get("reopened_sha256")
            _block(blockers, f"artifact-{kind}-missing-original-digest", _digest(original_digest))
            _block(blockers, f"artifact-{kind}-missing-reopened-digest", _digest(reopened_digest))
            if _digest(original_digest) and _digest(reopened_digest):
                _block(blockers, f"artifact-{kind}-digest-mismatch", original_digest.lower() == reopened_digest.lower())
            _block(blockers, f"artifact-{kind}-missing-locator", _text(artifact.get("locator")))
            _block(blockers, f"artifact-{kind}-missing-evidence-id", _text(artifact.get("evidence_id")))
            items = artifact.get("items")
            expected_count, observed_count = artifact.get("expected_count"), artifact.get("observed_count")
            _block(blockers, f"artifact-{kind}-incomplete-items", isinstance(items, list) and type(expected_count) is int and type(observed_count) is int and expected_count >= 0 and len(items) == expected_count == observed_count)
            _block(blockers, f"artifact-{kind}-enumeration-set-mismatch", _digest(artifact.get("expected_identity_set_sha256")) and _digest(artifact.get("observed_identity_set_sha256")) and artifact["expected_identity_set_sha256"] == artifact["observed_identity_set_sha256"])
            if isinstance(items, list):
                locators: set[str] = set()
                for item_index, item in enumerate(items):
                    if not isinstance(item, dict):
                        blockers.append(f"artifact-{kind}-item-{item_index}-malformed")
                        continue
                    locator = item.get("locator")
                    if not _text(locator) or locator in locators:
                        blockers.append(f"artifact-{kind}-item-{item_index}-invalid-locator")
                    elif _text(locator):
                        locators.add(locator)
                    _block(blockers, f"artifact-{kind}-item-{item_index}-identity-mismatch", item.get("snapshot_id") == receipt_identity["snapshot_id"] and item.get("root_sha256") == receipt_identity["root_sha256"] and item.get("project_uuid") == launch_by_role.get("reader", {}).get("project_uuid"))
                    _block(blockers, f"artifact-{kind}-item-{item_index}-run-mismatch", item.get("run_id") == launch_by_role.get("reader", {}).get("run_id"))
                    _block(blockers, f"artifact-{kind}-item-{item_index}-digest-mismatch", _digest(item.get("original_sha256")) and _digest(item.get("reopened_sha256")) and item["original_sha256"].lower() == item["reopened_sha256"].lower())
                    for field in ("kind", "snapshot_id", "root_sha256", "project_uuid", "run_id"):
                        expected = {"kind": kind, "snapshot_id": receipt_identity["snapshot_id"], "root_sha256": receipt_identity["root_sha256"], "project_uuid": launch_by_role.get("reader", {}).get("project_uuid"), "run_id": launch_by_role.get("reader", {}).get("run_id")}[field]
                        _block(blockers, f"artifact-{kind}-item-{item_index}-{field}-mismatch", item.get(field) == expected)
                item_set = sorted(locator for locator in locators)
                computed_set_hash = hashlib.sha256(json.dumps(item_set, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
                _block(blockers, f"artifact-{kind}-item-set-hash-mismatch", _digest(artifact.get("observed_identity_set_sha256")) and artifact["observed_identity_set_sha256"] == computed_set_hash)
                _block(blockers, f"artifact-{kind}-expected-set-does-not-match-items", _digest(artifact.get("expected_identity_set_sha256")) and artifact["expected_identity_set_sha256"] == computed_set_hash)
        for kind in sorted(ALLOWED_ARTIFACTS - seen):
            blockers.append(f"missing-artifact-kind:{kind}")

    coverage = receipt.get("coverage_matrix")
    covered: set[str] = set()
    artifact_counts = {
        row.get("kind"): (row.get("expected_count"), row.get("observed_count"))
        for row in artifacts if isinstance(row, dict) and _text(row.get("kind"))
    } if isinstance(artifacts, list) else {}
    if not isinstance(coverage, list):
        blockers.append("missing-coverage-matrix")
    else:
        for index, row in enumerate(coverage):
            if not isinstance(row, dict) or not _text(row.get("kind")):
                blockers.append(f"coverage-{index}-malformed")
                continue
            kind = row["kind"]
            if kind in covered:
                blockers.append(f"duplicate-coverage-kind:{kind}")
            covered.add(kind)
            expected, observed = row.get("expected_count"), row.get("observed_count")
            _block(blockers, f"coverage-{kind}-not-complete", row.get("state") == "complete" and row.get("coverage") == "complete")
            _block(blockers, f"coverage-{kind}-invalid-count", type(expected) is int and type(observed) is int and expected >= 0 and observed >= 0 and _text(row.get("scope_basis_evidence_id")))
            _block(blockers, f"coverage-{kind}-count-mismatch", type(expected) is int and type(observed) is int and expected == observed and (expected != 0 or row.get("enumerated_identity_set_sha256") == row.get("matched_identity_set_sha256")))
            _block(blockers, f"coverage-{kind}-enumeration-set-mismatch", _digest(row.get("enumerated_identity_set_sha256")) and _digest(row.get("matched_identity_set_sha256")) and row["enumerated_identity_set_sha256"] == row["matched_identity_set_sha256"])
            empty_set_hash = hashlib.sha256(b"[]").hexdigest()
            if type(expected) is int and expected == 0:
                _block(blockers, f"coverage-{kind}-empty-set-not-proven", row.get("enumerated_identity_set_sha256") == empty_set_hash and row.get("matched_identity_set_sha256") == empty_set_hash)
            _block(blockers, f"coverage-{kind}-identity-mismatch", row.get("snapshot_id") == receipt_identity["snapshot_id"] and row.get("root_sha256") == receipt_identity["root_sha256"] and row.get("project_uuid") == launch_by_role.get("reader", {}).get("project_uuid"))
            _block(blockers, f"coverage-{kind}-missing-basis", _text(row.get("scope_basis")))
            _block(blockers, f"coverage-{kind}-missing-evidence-id", _text(row.get("evidence_id")))
            _block(blockers, f"coverage-{kind}-run-mismatch", row.get("run_id") == launch_by_role.get("reader", {}).get("run_id"))
            _block(blockers, f"coverage-{kind}-missing-enumerator", _text(row.get("enumerator_id")))
            _block(blockers, f"coverage-{kind}-inventory-evidence-missing", _text(row.get("inventory_evidence_id")))
            if kind in artifact_counts:
                artifact_expected, artifact_observed = artifact_counts[kind]
                _block(blockers, f"coverage-{kind}-artifact-count-mismatch", type(expected) is int and type(observed) is int and type(artifact_expected) is int and type(artifact_observed) is int and expected == artifact_expected and observed == artifact_observed)
        for kind in sorted(REQUIRED_COVERAGE - covered):
            blockers.append(f"missing-coverage-kind:{kind}")

    witness = receipt.get("revision_witness")
    _block(
        blockers,
        "revision-witness-not-verified",
        isinstance(witness, dict)
        and witness.get("verification_state") == "verified"
        and witness.get("authority") in {"host-readback", "project-revision", "source-commit"}
        and _text(witness.get("verified_by"))
        and trusted_authority_verifiers is not None
        and witness.get("verified_by") in trusted_authority_verifiers,
    )
    if isinstance(witness, dict):
        _block(blockers, "revision-witness-identity-mismatch", all(witness.get(key) == value for key, value in receipt_identity.items()))
        _block(blockers, "revision-witness-missing-evidence-id", _text(witness.get("evidence_id")))
        _block(blockers, "revision-witness-missing-locator", _text(witness.get("locator")))
        _block(blockers, "revision-witness-missing-value", _text(witness.get("observed_value")))

    checks = receipt.get("checks")
    if not isinstance(checks, dict):
        blockers.append("missing-engineering-checks")
    else:
        for name in sorted(REQUIRED_CHECKS):
            row = checks.get(name)
            _block(blockers, f"{name}-not-observed-pass", isinstance(row, dict) and row.get("state") == "passed" and _text(row.get("evidence_id")) and row.get("execution_state") == "executed")
            _block(blockers, f"{name}-reader-run-mismatch", isinstance(row, dict) and row.get("run_id") == launch_by_role.get("reader", {}).get("run_id") and row.get("project_uuid") == launch_by_role.get("reader", {}).get("project_uuid") and row.get("snapshot_id") == receipt_identity["snapshot_id"] and row.get("root_sha256") == receipt_identity["root_sha256"])

    unique = sorted(set(blockers))
    return {
        "schema_version": 3,
        "state": "accepted" if not unique else "blocked",
        "blockers": unique,
        "engineering_verified": False,
        "note": "Contract acceptance is not EDA authentication or engineering certification.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        receipt = json.loads(args.receipt.read_text(encoding="utf-8"), object_pairs_hook=_reject_duplicate_members, parse_constant=_reject_non_json_constant)
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as exc:
        result = {"schema_version": 1, "state": "blocked", "blockers": [f"invalid-receipt:{type(exc).__name__}"]}
    else:
        result = validate(receipt)
    text = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        if args.output.drive.upper() != "D:":
            raise SystemExit("output must be on D:")
        if args.output.exists():
            raise SystemExit(f"refusing to overwrite: {args.output}")
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(text, encoding="utf-8", newline="\n")
    else:
        print(text, end="")
    return 0 if result.get("state") == "accepted" else 2


if __name__ == "__main__":
    raise SystemExit(main())
