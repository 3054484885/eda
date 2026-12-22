"""Project an M4.1 E1-E6 audit from a saved host-readback sidecar.

This report is an offline evidence projection. It never upgrades unknown facts,
never authenticates the host, and never treats a paired observation as an E5
save/close/reopen witness.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any


class DuplicateJsonMember(ValueError):
    pass


def reject_duplicate_members(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise DuplicateJsonMember(key)
        result[key] = value
    return result


def load(path: Path, name: str) -> dict[str, Any] | None:
    candidate = path / name
    if not candidate.is_file() or candidate.is_symlink():
        return None
    try:
        value = json.loads(
            candidate.read_text(encoding="utf-8"),
            object_pairs_hook=reject_duplicate_members,
        )
    except (OSError, UnicodeError, json.JSONDecodeError, DuplicateJsonMember):
        return {"_error": f"invalid:{name}"}
    return value if isinstance(value, dict) else {"_error": f"not-object:{name}"}


def object_field(parent: dict[str, Any], key: str) -> dict[str, Any]:
    value = parent.get(key)
    return value if isinstance(value, dict) else {}


def status(observed: bool, unknown: bool = False) -> str:
    if observed:
        return "observed"
    return "unknown" if unknown else "not-run"


def valid_enet_identity(value: Any) -> bool:
    """Require a well-formed digest and an explicit nonnegative byte count."""
    if not isinstance(value, dict):
        return False
    digest = value.get("sha256")
    size = value.get("bytes")
    return (
        isinstance(digest, str)
        and re.fullmatch(r"[0-9a-fA-F]{64}", digest) is not None
        and type(size) is int
        and size >= 0
    )

_RUN_ID_KEYS = ("run_id", "supervisor_run_id")


def declared_run_identity(value: Any) -> tuple[str, ...]:
    """Return explicit run identity values without inventing an identity."""
    if not isinstance(value, dict):
        return ()
    identities: list[str] = []
    for key in _RUN_ID_KEYS:
        raw = value.get(key)
        if isinstance(raw, str) and raw.strip():
            identities.append(raw)
    return tuple(identities)


def compatible_run_scope(named_sidecars: list[tuple[str, Any]]) -> tuple[str, str]:
    """Require one explicit, consistent run identity on every paired sidecar."""
    declared = [(name, declared_run_identity(value)) for name, value in named_sidecars]
    missing = [name for name, identities in declared if not identities]
    values = {identity for _, identities in declared for identity in identities}
    contradictory = [name for name, identities in declared if len(set(identities)) > 1]
    if contradictory or len(values) > 1:
        detail = contradictory or [name for name, identities in declared if any(identity not in values for identity in identities)]
        return "mismatch", f"sidecars declare different run identities: {', '.join(detail)}"
    if missing:
        return "unknown", f"run identity missing from: {', '.join(missing)}"
    if not values:
        return "unknown", "no explicit run identity was supplied"
    return "consistent", f"shared run identity={next(iter(values))}"

def unknown_denominator(reason: str) -> dict[str, Any]:
    """Represent an unavailable count without converting missing evidence to zero."""
    return {
        "expected_count": None,
        "observed_count": None,
        "denominator": None,
        "state": "unknown",
        "evidence_refs": [],
        "gap_reason": reason,
    }


def e5_accounting() -> dict[str, Any]:
    """Return the E5 denominator shape when no trusted stage inventory is available."""
    reason = "No independently verified stage run inventory or receipt enumeration is available to this offline projection."
    execution_checks = (
        "fresh_process", "save", "close", "close_reopen", "independent_readback",
        "pin_net", "pin_pad", "drc",
    )
    coverage_kinds = (
        "manifest", "inventory", "schematic_page", "pcb_page", "simulation_file", "enet",
    )
    authority_kinds = (
        "host_readback", "project_revision", "source_commit", "caller", "update_time", "unknown",
    )
    return {
        "basis_state": "unknown",
        "basis": reason,
        "real_host_runs": {
            **unknown_denominator(reason),
            "success_count": None,
            "failure_count": None,
            "missing_field_count": None,
        },
        "execution_accounting": {
            name: {
                **unknown_denominator(reason),
                "executed_count": None,
                "not_executed_count": None,
                "failed_count": None,
                "missing_field_count": None,
            }
            for name in execution_checks
        },
        "coverage_matrix": [
            {"kind": kind, **unknown_denominator(reason), "coverage": "unknown"}
            for kind in coverage_kinds
        ],
        "revision_authority_counts": {
            name: unknown_denominator(reason) for name in authority_kinds
        },
        "pairing_samples": {
            "correct_pairings": unknown_denominator(reason),
            "cross_mismatches": unknown_denominator(reason),
        },
    }

def audit(run_dir: Path) -> dict[str, Any]:
    sidecars = {
        name: load(run_dir, name)
        for name in (
            "supervisor-result.json",
            "host-export-result.json",
            "lifecycle-observation.json",
            "independent-replay.json",
            "scoped-export-verification.json",
        )
    }
    invalid_inputs = sorted(
        name for name, value in sidecars.items()
        if isinstance(value, dict) and isinstance(value.get("_error"), str)
    )
    supervisor = sidecars["supervisor-result.json"] or {}
    host = sidecars["host-export-result.json"] or {}
    lifecycle = sidecars["lifecycle-observation.json"] or {}
    replay = sidecars["independent-replay.json"] or {}
    scoped = sidecars["scoped-export-verification.json"] or {}
    blockers: list[str] = [f"invalid-sidecar:{name}" for name in invalid_inputs]
    invalid_fields: list[str] = []
    host_observation = object_field(host, "observation")
    receipt_value = host_observation.get("receipt_attempt")
    if "receipt_attempt" in host_observation and not isinstance(receipt_value, dict):
        invalid_fields.append("host-export-result.json:observation.receipt_attempt")
    receipt_attempt = object_field(host_observation, "receipt_attempt")
    if "issues" in receipt_attempt:
        issues = receipt_attempt["issues"]
        if not isinstance(issues, list):
            invalid_fields.append("host-export-result.json:observation.receipt_attempt.issues")
        else:
            for index, issue in enumerate(issues):
                if isinstance(issue, dict) and isinstance(issue.get("code"), str):
                    blockers.append(issue["code"])
                else:
                    invalid_fields.append(f"host-export-result.json:observation.receipt_attempt.issues[{index}]")
    unchanged = supervisor.get("project_bytes_unchanged") is True
    exited = lifecycle.get("exited") is True and lifecycle.get("exit_code") == 0 and lifecycle.get("possible_residual_pids") == []
    host_enet = object_field(host_observation, "enet")
    scoped_enet = object_field(scoped, "enet")
    host_readback = host.get("state") == "blocked" and valid_enet_identity(host_enet)
    pairing_scope, pairing_scope_reason = compatible_run_scope([
        ("supervisor-result.json", supervisor),
        ("host-export-result.json", host),
        ("scoped-export-verification.json", scoped),
    ])
    scoped_pairing = (
        pairing_scope == "consistent"
        and scoped.get("status") == "scoped-export-consistent"
        and valid_enet_identity(host_enet)
        and valid_enet_identity(scoped_enet)
        and host_enet.get("sha256") == scoped_enet.get("sha256")
        and host_enet.get("bytes") == scoped_enet.get("bytes")
        and unchanged
    )
    if pairing_scope == "mismatch":
        blockers.append("cross-run-evidence-mismatch")
    # This projection has no independent EPRJ3 binding verifier. A producer-supplied
    # "verified" field is data, not authority, so complete binding remains unknown.
    complete_binding = False
    revision_claim = object_field(host_observation, "revision").get("state")
    replay_claim = replay.get("status")
    # Input sidecars are untrusted data. This projector has no independent
    # revision-authority or fresh-process verifier, so labels cannot satisfy E3/E5.
    revision_observed = False
    replay_complete = False
    unverified_claims = []
    if revision_claim == "verified":
        unverified_claims.append("E3_revision_authority:sidecar-claimed-verified")
    if isinstance(replay_claim, str) and replay_claim in {"fresh-process-verified", "engineering-verified"}:
        unverified_claims.append("E5_fresh_reopen:sidecar-claimed-verified")
    engineering_claim = supervisor.get("engineering_verified")
    engineering = False
    if engineering_claim is True:
        unverified_claims.append("engineering_verified:sidecar-claimed-true")
    if invalid_fields:
        blockers.extend(f"invalid-field:{field}" for field in invalid_fields)
    if not complete_binding:
        blockers.append("complete-engineering-binding-not-proven")
    report = {
        "schema_version": 1,
        "kind": "m41-e5-evidence-audit-projection",
        "source": {"run_directory_name": run_dir.name},
        "overall": "blocked",
        "gates": {
            "E1_supervised_run": {"status": status(exited), "basis": "lifecycle-observation" if exited else "missing lifecycle evidence"},
            "E2_scoped_readback": {"status": status(host_readback), "basis": "host ENET SHA-256 and byte count" if host_readback else "missing or malformed host ENET identity"},
            "E3_revision_authority": {"status": status(revision_observed, unknown=True), "basis": "independent revision witness" if revision_observed else "revision witness unavailable"},
            "E4_scoped_pairing": {"status": status(scoped_pairing, unknown=True), "basis": "scoped verifier status, matching ENET digest/size, and compatible run scope" if scoped_pairing else "scoped verifier missing, unsuccessful, mismatched, or from a different run"},
            "E4_binding_integrity": {"status": status(complete_binding, unknown=True), "basis": "independently verified complete EPRJ3 binding receipt" if complete_binding else "complete engineering binding not independently proven"},
            "E5_fresh_reopen": {"status": status(replay_complete, unknown=True), "basis": "fresh process save-close-reopen receipt" if replay_complete else "historical consistency only"},
            "E6_reporting": {"status": "observed", "basis": "offline audit projection"},
        },
        "engineering_verified": engineering,
        "unverified_claims": unverified_claims,
        "invalid_inputs": invalid_inputs,
        "invalid_fields": sorted(invalid_fields),
        "project_bytes_unchanged": unchanged,
        "evidence_scope": {"state": pairing_scope, "basis": pairing_scope_reason},
        "blockers": sorted(set(blockers + (["no-independent-revision-receipt"] if not revision_observed else []) + (["fresh-reopen-not-observed"] if not replay_complete else []))),
        "e5_denominators": e5_accounting(),
        "limits": [
            "This projection does not authenticate the EDA host or create revision authority.",
        "Scoped pairing requires one explicit shared run ID on supervisor, host, and scoped-verifier sidecars; missing IDs do not establish same-run scope.",
            "A paired ENET observation does not prove a complete EPRJ3 snapshot or engineering correctness.",
            "Unit tests validate the projection contract, not EDA behavior or AI accuracy.",
        ],
    }
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_directory", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    result = audit(args.run_directory.resolve())
    payload = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        output = args.output.resolve()
        if output.drive.upper() != "D:":
            raise SystemExit("output must be on D:")
        if output.exists():
            raise SystemExit(f"refusing to overwrite: {output}")
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(payload, encoding="utf-8", newline="\n")
    else:
        print(payload, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
