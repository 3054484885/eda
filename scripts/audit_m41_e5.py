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


def load(path: Path, name: str) -> dict[str, Any] | None:
    candidate = path / name
    if not candidate.is_file() or candidate.is_symlink():
        return None
    try:
        value = json.loads(candidate.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return {"_error": f"invalid:{name}"}
    return value if isinstance(value, dict) else {"_error": f"not-object:{name}"}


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

def audit(run_dir: Path) -> dict[str, Any]:
    supervisor = load(run_dir, "supervisor-result.json") or {}
    host = load(run_dir, "host-export-result.json") or {}
    lifecycle = load(run_dir, "lifecycle-observation.json") or {}
    replay = load(run_dir, "independent-replay.json") or {}
    scoped = load(run_dir, "scoped-export-verification.json") or {}
    blockers: list[str] = []
    host_observation = host.get("observation") if isinstance(host.get("observation"), dict) else {}
    issues = host_observation.get("receipt_attempt", {}).get("issues", [])
    for issue in issues if isinstance(issues, list) else []:
        if isinstance(issue, dict) and isinstance(issue.get("code"), str):
            blockers.append(issue["code"])
    unchanged = supervisor.get("project_bytes_unchanged") is True
    exited = lifecycle.get("exited") is True and lifecycle.get("exit_code") == 0 and lifecycle.get("possible_residual_pids") == []
    host_readback = host.get("state") == "blocked" and bool(host_observation.get("enet", {}).get("sha256"))
    host_enet = host_observation.get("enet", {})
    scoped_enet = scoped.get("enet", {})
    scoped_pairing = (
        scoped.get("status") == "scoped-export-consistent"
        and valid_enet_identity(host_enet)
        and valid_enet_identity(scoped_enet)
        and host_enet.get("sha256") == scoped_enet.get("sha256")
        and host_enet.get("bytes") == scoped_enet.get("bytes")
        and unchanged
    )
    # This projection has no independent EPRJ3 binding verifier. A producer-supplied
    # "verified" field is data, not authority, so complete binding remains unknown.
    complete_binding = False
    revision = host_observation.get("revision", {})
    revision_observed = revision.get("state") == "verified"
    replay_complete = replay.get("status") in {"fresh-process-verified", "engineering-verified"}
    engineering = supervisor.get("engineering_verified") is True
    if not complete_binding:
        blockers.append("complete-engineering-binding-not-proven")
    report = {
        "schema_version": 1,
        "kind": "m41-e5-evidence-audit-projection",
        "source": {"run_directory_name": run_dir.name},
        "overall": "blocked",
        "gates": {
            "E1_supervised_run": {"status": status(exited), "basis": "lifecycle-observation" if exited else "missing lifecycle evidence"},
            "E2_scoped_readback": {"status": status(host_readback), "basis": "host ENET hash and identity sidecar" if host_readback else "missing host export"},
            "E3_revision_authority": {"status": status(revision_observed, unknown=True), "basis": "independent revision witness" if revision_observed else "revision witness unavailable"},
            "E4_scoped_pairing": {"status": status(scoped_pairing, unknown=True), "basis": "scoped verifier status and matching ENET digest/size" if scoped_pairing else "scoped verifier missing, unsuccessful, or mismatched"},
            "E4_binding_integrity": {"status": status(complete_binding, unknown=True), "basis": "independently verified complete EPRJ3 binding receipt" if complete_binding else "complete engineering binding not independently proven"},
            "E5_fresh_reopen": {"status": status(replay_complete, unknown=True), "basis": "fresh process save-close-reopen receipt" if replay_complete else "historical consistency only"},
            "E6_reporting": {"status": "observed", "basis": "offline audit projection"},
        },
        "engineering_verified": engineering,
        "project_bytes_unchanged": unchanged,
        "blockers": sorted(set(blockers + (["no-independent-revision-receipt"] if not revision_observed else []) + (["fresh-reopen-not-observed"] if not replay_complete else []))),
        "not_run": ["save", "close", "fresh-process-reopen", "pin-net", "pin-pad", "drc"],
        "limits": [
            "This projection does not authenticate the EDA host or create revision authority.",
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
