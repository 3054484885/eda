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


def _read_json(data: bytes) -> tuple[Any | None, str | None]:
    def unique_members(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"duplicate JSON member: {key}")
            result[key] = value
        return result

    try:
        return json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_members), None
    except (UnicodeError, ValueError) as exc:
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
    out: dict[str, Any] = {"kind": document.get("kind"), "profile_id": document.get("profile_id")}
    if kind == "intake":
        # Intake archive metadata has its own meanings. Keep it visible, but do
        # not promote archive inventory digests or source declarations to the
        # M4.1 complete-project identity tuple.
        out.update({
            "record_id": snapshot.get("record_id"),
            "archive_inventory_sha256": snapshot.get("archive_inventory_sha256"),
            "source_revision": source.get("source_revision"),
            "project_uuid": project.get("project_uuid"),
            "manifest_path": project.get("manifest_path"),
            "inventory_state": snapshot.get("inventory_state", "unknown"),
        })
    elif kind == "observation":
        # Only the strict full-project producer can supply project tuple fields.
        # Scoped, diagnostic, and local PCB-context reports remain descriptive.
        if document.get("kind") == "jlceda-source-project-observation":
            out.update({
                "record_id": document.get("record_id"),
                "snapshot_id": document.get("snapshot_id"),
                "root_sha256": document.get("root_sha256"),
                "revision": document.get("revision"),
                "project_uuid": document.get("project_uuid"),
                "inventory_state": document.get("inventory_state", coverage.get("inventory_state")),
                "bound_documents": document.get("bound_documents"),
            })
        else:
            out["identity_scope"] = "not-eligible-complete-project"
    elif kind == "binding":
        observation = document.get("observation") if isinstance(document.get("observation"), dict) else {}
        out.update({
            "record_id": document.get("binding_id"),
            "snapshot_record_id": document.get("snapshot_record_id"),
            "root_sha256": document.get("root_sha256"),
            "revision": document.get("revision"),
            "project_uuid": document.get("project_uuid"),
            "observation_path": observation.get("path"),
            "inventory_match": coverage.get("inventory_match"),
        })
    elif kind in {"candidate", "netlist"}:
        # Preserve only exact field names. source_snapshot_id, generated_revision,
        # page_uuid and content_sha256 have different scopes and stay separate.
        out.update({
            "record_id": document.get("record_id"),
            "snapshot_id": document.get("snapshot_id"),
            "root_sha256": document.get("root_sha256"),
            "revision": document.get("revision"),
            "project_uuid": document.get("project_uuid"),
            "board_uuid": document.get("board_uuid"),
            "source_document_uuid": document.get("source_document_uuid"),
            "export_sha256": document.get("export_sha256"),
            "producer_context": document.get("producer_context"),
            "inventory_state": document.get("inventory_state", coverage.get("inventory_state")),
            "electrical_state": document.get("electrical_state"),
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
        document, parse_error = _read_json(data)
    except OSError as exc:
        entry.update({"state": "unknown", "reason": f"{type(exc).__name__}: {exc}"})
        return entry
    entry.update({"state": "present", "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    entry["status"] = _status(kind, document, parse_error)
    entry["document"] = _extract(document, kind)
    if parse_error:
        entry.update({"state": "blocked", "status": "blocked", "parse_error": parse_error})
    elif not isinstance(document, dict):
        entry.update({"state": "blocked", "status": "blocked"})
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
