"""Fail-closed validation for a future M4.1 E5 independent-readback receipt.

The validator checks the receipt contract only.  It does not authenticate an
EDA process, inspect an EPRJ3 project, or turn a producer assertion into an
engineering verification.  A receipt is accepted only when every required
save/close/reopen, artifact, coverage, revision, pin and DRC field is present
and internally consistent.  Missing data is reported as a blocker.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any


SHA256 = re.compile(r"^[0-9a-fA-F]{64}$")
REQUIRED_ARTIFACTS = {"manifest", "inventory", "schematic_page", "pcb_page", "enet"}
REQUIRED_CHECKS = {"pin_net", "pin_pad", "drc"}


def _text(value: Any) -> bool:
    return type(value) is str and bool(value.strip())


def _digest(value: Any) -> bool:
    return type(value) is str and SHA256.fullmatch(value) is not None


def _block(blockers: list[str], label: str, condition: bool) -> None:
    if not condition:
        blockers.append(label)


def validate(receipt: Any) -> dict[str, Any]:
    """Return a diagnostic result without raising on untrusted JSON input."""
    blockers: list[str] = []
    if not isinstance(receipt, dict):
        return {"schema_version": 1, "state": "blocked", "blockers": ["receipt-not-object"]}

    _block(blockers, "schema-version", receipt.get("schema_version") == 2)
    for key in ("run_id", "snapshot_id", "project_uuid"):
        _block(blockers, f"missing-{key}", _text(receipt.get(key)))
    _block(blockers, "invalid-root-sha256", _digest(receipt.get("root_sha256")))
    receipt_identity = {key: receipt.get(key) for key in ("run_id", "snapshot_id", "project_uuid", "root_sha256")}

    save_close = receipt.get("save_close")
    if not isinstance(save_close, dict):
        blockers.append("missing-save-close")
    else:
        _block(blockers, "save-not-confirmed", save_close.get("save") == "saved")
        _block(blockers, "close-not-confirmed", save_close.get("close") == "closed")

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
            if kind in seen:
                blockers.append(f"duplicate-artifact-kind:{kind}")
            seen.add(kind)
            _block(blockers, f"artifact-{kind}-identity-mismatch", all(artifact.get(key) == value for key, value in receipt_identity.items()))
            _block(blockers, f"artifact-{kind}-not-equal", artifact.get("state") == "equal")
            original_digest, reopened_digest = artifact.get("original_sha256"), artifact.get("reopened_sha256")
            _block(blockers, f"artifact-{kind}-missing-original-digest", _digest(original_digest))
            _block(blockers, f"artifact-{kind}-missing-reopened-digest", _digest(reopened_digest))
            if _digest(original_digest) and _digest(reopened_digest):
                _block(blockers, f"artifact-{kind}-digest-mismatch", original_digest.lower() == reopened_digest.lower())
            _block(blockers, f"artifact-{kind}-missing-locator", _text(artifact.get("locator")))
            _block(blockers, f"artifact-{kind}-missing-evidence-id", _text(artifact.get("evidence_id")))
        for kind in sorted(REQUIRED_ARTIFACTS - seen):
            blockers.append(f"missing-artifact-kind:{kind}")

    coverage = receipt.get("coverage_matrix")
    covered: set[str] = set()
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
            _block(blockers, f"coverage-{kind}-invalid-count", type(expected) is int and type(observed) is int and expected > 0 and observed > 0)
            _block(blockers, f"coverage-{kind}-count-mismatch", type(expected) is int and type(observed) is int and expected == observed)
            _block(blockers, f"coverage-{kind}-identity-mismatch", all(row.get(key) == value for key, value in receipt_identity.items()))
            _block(blockers, f"coverage-{kind}-missing-basis", _text(row.get("scope_basis")))
            _block(blockers, f"coverage-{kind}-missing-evidence-id", _text(row.get("evidence_id")))
        for kind in sorted(REQUIRED_ARTIFACTS - covered):
            blockers.append(f"missing-coverage-kind:{kind}")

    witness = receipt.get("revision_witness")
    _block(
        blockers,
        "revision-witness-not-verified",
        isinstance(witness, dict)
        and witness.get("verification_state") == "verified"
        and witness.get("authority") in {"host-readback", "project-revision", "source-commit"}
        and _text(witness.get("verified_by")),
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
            _block(blockers, f"{name}-not-observed-pass", isinstance(row, dict) and row.get("state") == "passed" and _text(row.get("evidence_id")))

    unique = sorted(set(blockers))
    return {
        "schema_version": 2,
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
        receipt = json.loads(args.receipt.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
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
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
