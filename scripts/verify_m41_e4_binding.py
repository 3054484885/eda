"""Offline consistency gate for a future M4.1 E4 binding receipt.

The gate checks declarative evidence and token freshness against a caller-supplied
clock. It does not authenticate a host, token issuer, revision authority, or design.
"""
from __future__ import annotations

from datetime import datetime, timezone
import re
from typing import Any


ARTIFACTS = {"manifest", "inventory", "schematic_page", "pcb_page", "enet"}
IDENTITY = ("run_id", "snapshot_id", "project_uuid", "root_sha256")
HOST = ("session_id", "renderer_id", "invocation_id", "engine_sha256")
SHA256 = re.compile(r"[0-9a-fA-F]{64}\Z")


def _text(value: Any) -> bool:
    return type(value) is str and bool(value.strip())


def _timestamp(value: Any) -> datetime | None:
    if not _text(value):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed.astimezone(timezone.utc)


def validate(receipt: Any, *, now: datetime) -> dict[str, Any]:
    """Validate a declarative E4 receipt at a fixed, verifier-supplied instant."""
    blockers: list[str] = []
    if not isinstance(receipt, dict):
        return _result(["receipt-not-object"])
    if now.tzinfo is None or now.utcoffset() is None:
        return _result(["verifier-clock-must-be-timezone-aware"])
    now = now.astimezone(timezone.utc)

    if receipt.get("schema_version") != 1:
        blockers.append("unsupported-schema-version")
    identity = {key: receipt.get(key) for key in IDENTITY}
    for key, value in identity.items():
        if not _text(value):
            blockers.append(f"missing-{key}")
    if not _text(identity["root_sha256"]) or SHA256.fullmatch(identity["root_sha256"]) is None:
        blockers.append("invalid-root-sha256")
    host = {key: receipt.get(key) for key in HOST}
    for key, value in host.items():
        if not _text(value):
            blockers.append(f"missing-{key}")
    if _text(host["engine_sha256"]) and SHA256.fullmatch(host["engine_sha256"]) is None:
        blockers.append("invalid-engine-sha256")
    for key in ("page_uuid", "board_uuid"):
        if not _text(receipt.get(key)):
            blockers.append(f"missing-{key}")

    witness = receipt.get("revision_witness")
    if not isinstance(witness, dict):
        blockers.append("missing-revision-witness")
    else:
        if witness.get("verification_state") != "verified" or witness.get("authority") not in {
            "host-readback", "project-revision", "source-commit"
        } or not _text(witness.get("verified_by")):
            blockers.append("revision-witness-not-verified")
        for key, value in identity.items():
            if witness.get(key) != value:
                blockers.append(f"revision-witness-context-mismatch:{key}")
        if not _text(witness.get("evidence_id")) or not _text(witness.get("locator")) or not _text(witness.get("observed_value")):
            blockers.append("revision-witness-evidence-incomplete")

    token = receipt.get("binding_token")
    if not isinstance(token, dict):
        blockers.append("missing-binding-token")
    else:
        for key, value in {**identity, **host, "page_uuid": receipt.get("page_uuid"), "board_uuid": receipt.get("board_uuid")}.items():
            if token.get(key) != value:
                blockers.append(f"token-context-mismatch:{key}")
        issued, expires = _timestamp(token.get("issued_at")), _timestamp(token.get("expires_at"))
        if issued is None:
            blockers.append("invalid-token-issued-at")
        if expires is None:
            blockers.append("invalid-token-expires-at")
        if issued is not None and expires is not None:
            if expires <= issued:
                blockers.append("invalid-token-lifetime")
            if issued > now:
                blockers.append("token-issued-in-future")
            if expires <= now:
                blockers.append("token-expired")
        if not _text(token.get("token_id")):
            blockers.append("missing-token-id")

    artifacts = receipt.get("artifacts")
    observed: set[str] = set()
    if not isinstance(artifacts, list):
        blockers.append("missing-artifacts")
    else:
        for index, item in enumerate(artifacts):
            if not isinstance(item, dict) or not _text(item.get("kind")):
                blockers.append(f"malformed-artifact:{index}")
                continue
            kind = item["kind"]
            if kind in observed:
                blockers.append(f"duplicate-artifact:{kind}")
            observed.add(kind)
            if kind not in ARTIFACTS:
                blockers.append(f"unsupported-artifact:{kind}")
            for key, value in identity.items():
                if item.get(key) != value:
                    blockers.append(f"artifact-context-mismatch:{kind}:{key}")
            for key, value in host.items():
                if item.get(key) != value:
                    blockers.append(f"artifact-host-mismatch:{kind}:{key}")
            if kind in {"schematic_page", "pcb_page"}:
                expected_page = receipt.get("page_uuid")
                expected_board = receipt.get("board_uuid")
                if item.get("page_uuid") != expected_page or item.get("board_uuid") != expected_board:
                    blockers.append(f"artifact-page-board-mismatch:{kind}")
            if not _text(item.get("evidence_id")) or not _text(item.get("locator")) or not _text(item.get("sha256")) or SHA256.fullmatch(item.get("sha256", "")) is None:
                blockers.append(f"artifact-evidence-incomplete:{kind}")
        for kind in sorted(ARTIFACTS - observed):
            blockers.append(f"missing-artifact:{kind}")

    before = receipt.get("host_before")
    after = receipt.get("host_after")
    if not isinstance(before, dict) or not isinstance(after, dict):
        blockers.append("missing-host-concurrency-observations")
    else:
        if before.get("changed") is not False or after.get("changed") is not False:
            blockers.append("host-changed-during-binding")
        for key, value in host.items():
            if before.get(key) != value or after.get(key) != value:
                blockers.append(f"host-context-drift:{key}")
        for key, value in identity.items():
            if before.get(key) != value or after.get(key) != value:
                blockers.append(f"snapshot-context-drift:{key}")

    lifecycle = receipt.get("lifecycle")
    if not isinstance(lifecycle, dict):
        blockers.append("missing-lifecycle")
    else:
        if lifecycle.get("save") != "saved":
            blockers.append("save-failed-or-unknown")
        if lifecycle.get("close") != "closed":
            blockers.append("close-failed-or-unknown")
        if lifecycle.get("reopen") != "reopened":
            blockers.append("reopen-failed-or-unknown")
        if lifecycle.get("independent_process") is not True:
            blockers.append("reopen-process-not-independent")
        if lifecycle.get("readback_match") is not True:
            blockers.append("independent-readback-mismatch-or-unknown")
    return _result(blockers)


def _result(blockers: list[str]) -> dict[str, Any]:
    unique = sorted(set(blockers))
    return {
        "schema_version": 1,
        "state": "contract-consistent" if not unique else "blocked",
        "blockers": unique,
        "host_authenticated": False,
        "engineering_verified": False,
        "note": "Offline structural consistency only; producer assertions and token claims are not authenticated.",
    }
