"""Read-only M4.1-A1.1 input inventory orchestrator.

This command inventories caller-selected intake, observation, binding, candidate,
and netlist receipts. It never writes the knowledge store and never infers that
separate receipts belong to one project revision. Missing, ambiguous and
unparseable evidence is retained explicitly so A1.2 can make the binding decision.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import sys
from typing import Any, Iterable

ALLOWED_DRIVES = {"D:", "F:"}
INPUT_KINDS = ("intake", "observation", "binding", "candidate", "netlist")
STATUSES = {"candidate", "reviewed", "validated", "blocked", "unknown"}


def _drive(path: str) -> str:
    drive = PureWindowsPath(path).drive.upper()
    if not drive:
        drive = Path(path).drive.upper()
    return drive


def _d_or_f_path(value: str, *, must_exist: bool = True) -> Path:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("path is required")
    drive = _drive(value)
    if drive not in ALLOWED_DRIVES:
        raise ValueError("project input/output must be on D: or F:")
    path = Path(value).expanduser()
    if must_exist:
        path = path.resolve(strict=True)
    else:
        path = path.resolve(strict=False)
    if _drive(str(path)) not in ALLOWED_DRIVES:
        raise ValueError("project input/output must be on D: or F:")
    return path


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _read_json(path: Path) -> tuple[Any | None, str | None]:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig")), None
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        return None, f"{type(exc).__name__}: {exc}"


def _first(mapping: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        value = mapping.get(key)
        if value not in (None, ""):
            return value
    return None


def _status(kind: str, document: Any, parse_error: str | None) -> str:
    if parse_error is not None or not isinstance(document, dict):
        return "unknown"
    raw = _first(document, "status", "review_state", "reviewState", "assessment", "state")
    if isinstance(raw, dict):
        raw = _first(raw, "status", "state", "value")
    if isinstance(raw, str):
        lowered = raw.lower().replace("_", "-")
        for candidate in STATUSES:
            if lowered == candidate or lowered.startswith(candidate + "-"):
                return candidate
    if kind in {"intake", "observation", "binding", "netlist"}:
        return "candidate"
    return "unknown"


def _extract(document: Any, kind: str) -> dict[str, Any]:
    if not isinstance(document, dict):
        return {}
    snapshot = document.get("snapshot") if isinstance(document.get("snapshot"), dict) else {}
    project = document.get("project") if isinstance(document.get("project"), dict) else {}
    source = document.get("source") if isinstance(document.get("source"), dict) else {}
    coverage = document.get("coverage") if isinstance(document.get("coverage"), dict) else {}
    summary = document.get("summary") if isinstance(document.get("summary"), dict) else {}
    out: dict[str, Any] = {"kind": document.get("kind"), "profile_id": document.get("profile_id")}
    if kind == "intake":
        out.update({
            "record_id": _first(snapshot, "record_id", "recordId"),
            "snapshot_id": _first(snapshot, "snapshot_id", "snapshotId", "record_id"),
            "root_sha256": _first(snapshot, "root_sha256", "root_hash", "rootHash", "archive_inventory_sha256"),
            "revision": _first(source, "source_revision", "revision") or _first(project, "revision"),
            "project_uuid": _first(project, "project_uuid", "projectUuid", "uuid"),
            "manifest_path": _first(project, "manifest_path", "manifestPath"),
            "inventory_state": _first(snapshot, "inventory_state", "coverage") or "complete" if snapshot else "unknown",
        })
    elif kind == "observation":
        out.update({
            "record_id": _first(document, "record_id", "recordId", "observation_id", "observationId"),
            "snapshot_id": _first(document, "snapshot_id", "snapshotId", "source_snapshot_id"),
            "root_sha256": _first(document, "root_sha256", "root_hash", "rootHash"),
            "revision": _first(document, "revision", "source_revision", "generated_revision"),
            "project_uuid": _first(document, "project_uuid", "projectUuid"),
            "inventory_state": _first(document, "inventory_state") or _first(coverage, "inventory_state", "state"),
            "bound_documents": _first(document, "bound_documents", "reported_bound_documents"),
        })
    elif kind == "binding":
        observation = document.get("observation") if isinstance(document.get("observation"), dict) else {}
        out.update({
            "record_id": _first(document, "binding_id", "record_id", "recordId"),
            "snapshot_id": _first(document, "snapshot_record_id", "snapshot_id", "snapshotId"),
            "root_sha256": _first(document, "root_sha256", "root_hash", "rootHash"),
            "revision": _first(document, "revision", "source_revision"),
            "project_uuid": _first(document, "project_uuid", "projectUuid"),
            "observation_path": _first(observation, "path", "observation_path"),
            "inventory_match": _first(coverage, "inventory_match") if coverage else document.get("inventory_match"),
        })
    elif kind in {"candidate", "netlist"}:
        out.update({
            "record_id": _first(document, "record_id", "recordId", "candidate_record_id", "candidate_id", "module_id", "netlist_id"),
            "snapshot_id": _first(document, "snapshot_id", "snapshotId", "source_snapshot_id"),
            "root_sha256": _first(document, "root_sha256", "root_hash", "rootHash"),
            "revision": _first(document, "revision", "source_revision", "generated_revision"),
            "project_uuid": _first(document, "project_uuid", "projectUuid"),
            "board_uuid": _first(document, "board_uuid", "boardUuid", "board"),
            "source_document_uuid": _first(document, "source_document_uuid", "sourceDocumentUuid", "page_uuid"),
            "export_sha256": _first(document, "export_sha256", "enet_sha256", "source_hash", "content_sha256"),
            "producer_context": _first(document, "producer_context", "producer", "runtime_context"),
            "inventory_state": _first(document, "inventory_state") or _first(coverage, "inventory_state", "state"),
            "electrical_state": _first(document, "electrical_state"),
        })
    return {key: value for key, value in out.items() if value is not None}


def _input_entry(kind: str, raw_path: str) -> dict[str, Any]:
    path = _d_or_f_path(raw_path, must_exist=False)
    entry: dict[str, Any] = {"type": kind, "path": path.as_posix(), "status": "unknown"}
    if not path.exists():
        entry.update({"state": "missing", "reason": "explicit input does not exist"})
        return entry
    if path.is_symlink():
        entry.update({"state": "blocked", "reason": "symlink input is unsupported"})
        return entry
    if not path.is_file():
        entry.update({"state": "blocked", "reason": "input is not a regular file"})
        return entry
    try:
        data = path.read_bytes()
        document, parse_error = _read_json(path)
    except OSError as exc:
        entry.update({"state": "unknown", "reason": f"{type(exc).__name__}: {exc}"})
        return entry
    entry.update({"state": "present", "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    entry["status"] = _status(kind, document, parse_error)
    entry["document"] = _extract(document, kind)
    if parse_error:
        entry["parse_error"] = parse_error
    elif not isinstance(document, dict):
        entry["parse_error"] = "top-level JSON value must be an object"
    return entry


def _values(entries: Iterable[dict[str, Any]], key: str) -> list[Any]:
    return [entry["document"][key] for entry in entries if entry.get("state") == "present" and key in entry.get("document", {})]


def build_inventory(inputs: dict[str, list[str]]) -> dict[str, Any]:
    entries: list[dict[str, Any]] = []
    for kind in INPUT_KINDS:
        for raw_path in inputs.get(kind, []):
            entries.append(_input_entry(kind, raw_path))
    grouped = {kind: [entry for entry in entries if entry["type"] == kind] for kind in INPUT_KINDS}
    missing = [entry["path"] for entry in entries if entry.get("state") == "missing"]
    blocked = [{"path": e["path"], "reason": e.get("reason", "unknown")} for e in entries if e.get("state") == "blocked"]
    ambiguous: list[dict[str, Any]] = []
    conflicts: list[dict[str, Any]] = []
    for key in ("snapshot_id", "root_sha256", "revision", "project_uuid"):
        observed = sorted({json.dumps(value, ensure_ascii=False, sort_keys=True) for value in _values(entries, key)})
        if len(observed) > 1:
            conflicts.append({"field": key, "values": [json.loads(value) for value in observed], "reason": "explicit receipts disagree"})
    for kind, kind_entries in grouped.items():
        by_identity: dict[str, list[str]] = {}
        for entry in kind_entries:
            value = entry.get("document", {}).get("record_id") or entry["path"]
            by_identity.setdefault(str(value), []).append(entry["path"])
        for identity, paths in by_identity.items():
            if len(paths) > 1:
                ambiguous.append({"type": kind, "identity": identity, "paths": sorted(paths), "reason": "duplicate explicit inputs"})
    required = {kind: bool(grouped[kind]) for kind in INPUT_KINDS}
    blockers = []
    if not grouped["intake"]:
        blockers.append("missing intake receipt")
    if not grouped["observation"]:
        blockers.append("missing observation receipt")
    if not grouped["binding"]:
        blockers.append("missing binding receipt")
    if not grouped["candidate"]:
        blockers.append("missing candidate receipt")
    if not grouped["netlist"]:
        blockers.append("missing netlist receipt")
    blockers.extend(f"missing input: {path}" for path in missing)
    blockers.extend(f"blocked input: {item['path']} ({item['reason']})" for item in blocked)
    blockers.extend(f"conflicting {item['field']} values" for item in conflicts)
    blockers.extend(f"ambiguous {item['type']} identity {item['identity']}" for item in ambiguous)
    present = [entry for entry in entries if entry.get("state") == "present"]
    overall_status = "blocked" if blockers else ("candidate" if present else "unknown")
    return {
        "schema_version": 1,
        "kind": "m41-a1-input-inventory",
        "profile_id": "m41-a1-input-inventory-v1",
        "status": overall_status,
        "inputs": entries,
        "coverage": {"required_types": required, "present": len(present), "missing": len(missing), "blocked": len(blocked)},
        "missing": missing,
        "ambiguous": ambiguous,
        "conflicts": conflicts,
        "blockers": blockers,
        "limits": [
            "此盘点只验证显式输入文件的字节摘要和可解析字段，不证明不同收据属于同一项目修订。",
            "candidate、reviewed、validated、blocked、unknown 状态不互相升级；A1.2 必须独立验证同修订绑定。",
            "本命令不写 knowledge/objects、knowledge/records，不执行 EDA 读取或写入。",
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    for kind in INPUT_KINDS:
        parser.add_argument(f"--{kind}", action="append", default=[], help=f"explicit {kind} receipt path (repeatable)")
    parser.add_argument("--output", required=True, help="new JSON output path on D: or F:")
    args = parser.parse_args(argv)
    try:
        output = _d_or_f_path(args.output, must_exist=False)
        if output.exists():
            raise ValueError("refusing to overwrite output")
        result = build_inventory({kind: getattr(args, kind) for kind in INPUT_KINDS})
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("x", encoding="utf-8", newline="\n") as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2, sort_keys=True)
            stream.write("\n")
        print(json.dumps({"ok": True, "output": output.as_posix(), "status": result["status"], "blockers": len(result["blockers"])}, ensure_ascii=False))
        return 0
    except (OSError, ValueError, TypeError) as exc:
        message = str(exc)
        print(json.dumps({"ok": False, "error": type(exc).__name__, "message": message}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
