"""Build a conservative, read-only M4.1-A1.2 revision binding.

The command consumes an explicit A1.1 inventory and explicit independent revision
witness receipts. It never scans directories, writes the knowledge authority, or
executes EDA operations. A matching witness produces only ``candidate`` binding;
engineering validation remains a later, separately evidenced decision.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path, PureWindowsPath
import sys
from typing import Any

ALLOWED_DRIVES = {"D:"}
REQUIRED_FIELDS = ("snapshot_id", "root_sha256", "revision", "project_uuid")
SHA256_RE = re.compile(r"[0-9a-fA-F]{64}\Z")

def _valid_identity_field(field: str, value: Any) -> bool:
    if field == "root_sha256":
        return isinstance(value, str) and SHA256_RE.fullmatch(value) is not None
    return isinstance(value, str) and bool(value.strip())


def _drive(value: str) -> str:
    drive = PureWindowsPath(value).drive.upper()
    if not drive:
        drive = Path(value).drive.upper()
    return drive


def _path(value: str, *, must_exist: bool) -> Path:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("path is required")
    if _drive(value) not in ALLOWED_DRIVES:
        raise ValueError("project input/output must be on D:")
    path = Path(value).expanduser().resolve(strict=must_exist)
    if _drive(str(path)) not in ALLOWED_DRIVES:
        raise ValueError("project input/output must be on D:")
    return path


def _digest(path: Path) -> tuple[int, str]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            size += len(block)
            digest.update(block)
    return size, digest.hexdigest()


def _load(raw: bytes) -> tuple[Any | None, str | None]:
    def unique_members(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"duplicate JSON member: {key}")
            result[key] = value
        return result

    try:
        return json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_members), None
    except (UnicodeError, ValueError) as exc:
        return None, f"{type(exc).__name__}: {exc}"


def _first(mapping: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        value = mapping.get(key)
        if value not in (None, ""):
            return value
    return None


def _document_fields(document: Any) -> dict[str, Any]:
    if not isinstance(document, dict):
        return {}
    snapshot = document.get("snapshot") if isinstance(document.get("snapshot"), dict) else {}
    project = document.get("project") if isinstance(document.get("project"), dict) else {}
    source = document.get("source") if isinstance(document.get("source"), dict) else {}
    fields = {
        "snapshot_id": _first(document, "snapshot_id", "snapshotId", "source_snapshot_id") or _first(snapshot, "snapshot_id", "snapshotId", "record_id", "recordId"),
        "root_sha256": _first(document, "root_sha256", "root_hash", "rootHash") or _first(snapshot, "root_sha256", "root_hash", "rootHash", "archive_inventory_sha256"),
        "revision": _first(document, "revision", "source_revision", "generated_revision") or _first(source, "source_revision", "revision") or _first(project, "revision"),
        "project_uuid": _first(document, "project_uuid", "projectUuid", "uuid") or _first(project, "project_uuid", "projectUuid", "uuid"),
    }
    return {key: value for key, value in fields.items() if value not in (None, "")}


def _nonblank_text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())

def _witness_independence(document: Any) -> tuple[bool, str]:
    if not isinstance(document, dict):
        return False, "witness top-level JSON value must be an object"
    # These markers identify provenance, but are intentionally not trusted as
    # engineering validation. A caller must provide one explicit independent
    # producer/source identity and a non-empty observation context.
    source = document.get("independent_source")
    producer = document.get("producer")
    source_id = document.get("source_id")
    marker = source if source not in (None, "", False) else producer if producer not in (None, "", False) else source_id
    context = _first(document, "observation_context", "capture_context", "generated_at", "observed_at", "command")
    if not _nonblank_text(marker):
        return False, "missing or invalid independent witness source identity"
    if not _nonblank_text(context):
        return False, "missing or invalid independent witness observation context"
    return True, "explicit independent source and observation context present"


def _receipt(path: Path, role: str) -> dict[str, Any]:
    entry: dict[str, Any] = {"role": role, "path": path.as_posix()}
    if not path.exists():
        entry.update({"state": "missing", "status": "blocked", "reason": "explicit receipt does not exist"})
        return entry
    if path.is_symlink() or not path.is_file():
        entry.update({"state": "blocked", "status": "blocked", "reason": "receipt is not a regular file"})
        return entry
    try:
        raw = path.read_bytes()
        document, parse_error = _load(raw)
    except OSError as exc:
        entry.update({"state": "unknown", "status": "unknown", "reason": f"{type(exc).__name__}: {exc}"})
        return entry
    entry.update({"state": "present", "status": "unknown", "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()})
    if parse_error:
        entry.update({"status": "unknown", "parse_error": parse_error})
        return entry
    if not isinstance(document, dict):
        entry.update({"status": "unknown", "parse_error": "top-level JSON value must be an object"})
        return entry
    entry["document"] = _document_fields(document)
    entry["_raw_document"] = document
    entry["raw_status"] = document.get("status")
    if role == "revision-witness":
        independent, reason = _witness_independence(document)
        entry["independent"] = independent
        entry["independence_reason"] = reason
    return entry


def build_binding(inventory_path: str, witness_paths: list[str], output_path: str) -> dict[str, Any]:
    inventory = _path(inventory_path, must_exist=True)
    output = _path(output_path, must_exist=False)
    if output.exists():
        raise ValueError("refusing to overwrite output")
    witnesses = [_path(value, must_exist=False) for value in witness_paths]
    inv_receipt = _receipt(inventory, "inventory")
    document = inv_receipt.get("_raw_document")
    parse_error = inv_receipt.get("parse_error")
    missing: list[str] = []
    ambiguous: list[str] = []
    conflicts: list[dict[str, Any]] = []
    blockers: list[str] = []
    if parse_error or not isinstance(document, dict):
        blockers.append("inventory receipt is not parseable JSON object")
        inventory_doc: dict[str, Any] = {}
    else:
        inventory_doc = document
    if inventory_doc.get("kind") != "m41-a1-input-inventory":
        blockers.append("inventory kind is not m41-a1-input-inventory")
    if inventory_doc.get("status") == "blocked":
        blockers.append("inventory is blocked")
    if inventory_doc.get("status") not in {"candidate", "reviewed", "validated"}:
        blockers.append("inventory status is not usable for binding")
    inv_entries = inventory_doc.get("inputs") if isinstance(inventory_doc.get("inputs"), list) else []
    identity_values: dict[str, list[Any]] = {field: [] for field in REQUIRED_FIELDS}
    for entry in inv_entries:
        if not isinstance(entry, dict) or entry.get("state") != "present":
            continue
        fields = entry.get("document") if isinstance(entry.get("document"), dict) else {}
        for field in REQUIRED_FIELDS:
            if fields.get(field) not in (None, ""):
                identity_values[field].append(fields[field])
    canonical: dict[str, Any] = {}
    for field, values in identity_values.items():
        unique = []
        for value in values:
            if value not in unique:
                unique.append(value)
        if len(unique) > 1:
            conflicts.append({"field": field, "values": unique, "reason": "inventory receipts disagree"})
        if len(unique) == 1:
            canonical[field] = unique[0]
            if not _valid_identity_field(field, unique[0]):
                blockers.append(f"inventory identity invalid: {field}")
                missing.append(f"inventory.{field}:invalid")
        else:
            missing.append(field)
    if conflicts:
        blockers.extend(f"conflicting inventory {item['field']} values" for item in conflicts)
    if missing:
        blockers.extend(f"missing inventory identity: {field}" for field in missing)

    witness_receipts = [_receipt(path, "revision-witness") for path in witnesses]
    if not witness_receipts:
        blockers.append("missing revision witness")
    witness_docs: list[dict[str, Any]] = []
    for entry in witness_receipts:
        if entry.get("state") != "present":
            blockers.append(f"witness unavailable: {entry['path']}")
            continue
        if "parse_error" in entry:
            blockers.append(f"witness unreadable: {entry['path']}")
            continue
        if not entry.get("independent", False):
            blockers.append(f"witness independence unknown: {entry['path']}")
            continue
        witness_document = entry.get("document", {})
        absent = [field for field in REQUIRED_FIELDS if witness_document.get(field) in (None, "")]
        invalid = [field for field in REQUIRED_FIELDS if field not in absent and not _valid_identity_field(field, witness_document.get(field))]
        if absent:
            blockers.append(f"witness identity incomplete: {entry['path']}")
            missing.extend(f"witness.{field}" for field in absent)
            continue
        if invalid:
            blockers.append(f"witness identity invalid: {entry['path']}")
            missing.extend(f"witness.{field}:invalid" for field in invalid)
            continue
        witness_docs.append(witness_document)
    for field in REQUIRED_FIELDS:
        values = [doc.get(field) for doc in witness_docs if doc.get(field) not in (None, "")]
        unique = []
        for value in values:
            if value not in unique:
                unique.append(value)
        if len(unique) > 1:
            conflicts.append({"field": field, "values": unique, "reason": "revision witnesses disagree"})
            blockers.append(f"conflicting witness {field} values")
        if not values:
            missing.append(f"witness.{field}")
            blockers.append(f"missing witness identity: {field}")
        elif canonical.get(field) is not None and any(value != canonical[field] for value in values):
            conflicts.append({"field": field, "inventory": canonical[field], "witnesses": unique, "reason": "inventory and witness disagree"})
            blockers.append(f"inventory/witness {field} mismatch")
    result = {
        "schema_version": 1,
        "kind": "m41-a1-revision-binding",
        "profile_id": "m41-a1-revision-binding-v1",
        "status": "blocked" if blockers else "candidate",
        "inventory": {key: inv_receipt[key] for key in ("path", "bytes", "sha256") if key in inv_receipt},
        "witnesses": [{key: value for key, value in entry.items() if key not in {"raw_status", "_raw_document"}} for entry in witness_receipts],
        "comparisons": {**canonical, "result": "conflict" if conflicts else ("unknown" if blockers else "match")},
        "missing": sorted(set(missing)),
        "ambiguous": ambiguous,
        "conflicts": conflicts,
        "blockers": sorted(set(blockers)),
        "limits": [
            "同名文件、UUID、SHA-256 或字段相似不能独立证明同一项目修订。",
            "candidate 绑定不等于 reviewed、engineering_verified 或 validated。",
            "本命令只做离线收据绑定，不执行 EDA 读取或写入；不认证 witness 与 E1 run_manifest 属于同一次宿主运行。",
            "本命令不证明网表、电气闭包、DRC/ERC 或制造可行性。",
        ],
    }
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", required=True)
    parser.add_argument("--revision-witness", action="append", default=[])
    parser.add_argument("--output", required=True)
    args = parser.parse_args(argv)
    try:
        result = build_binding(args.inventory, args.revision_witness, args.output)
        output = _path(args.output, must_exist=False)
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("x", encoding="utf-8", newline="\n") as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2, sort_keys=True)
            stream.write("\n")
        print(json.dumps({"ok": True, "output": output.as_posix(), "status": result["status"], "blockers": len(result["blockers"])}, ensure_ascii=False))
        return 0
    except (OSError, ValueError, TypeError) as exc:
        print(json.dumps({"ok": False, "error": type(exc).__name__, "message": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
