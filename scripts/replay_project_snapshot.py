"""Safely replay one immutable EPRJ3 archive into a fresh directory.

This proves archive/file-byte consistency only. It does not authenticate an EDA
host run, a project revision, page/board scope, connectivity, or design intent.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import shutil
import stat
import sys
import tempfile
import zipfile

import evidence_base as eb


_INVENTORY_NAME = "EVIDENCE-PROJECT-INVENTORY.json"
_REPARSE_POINT = 0x400
_WINDOWS_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


def _digest(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(block)
    return hasher.hexdigest()


def _path(path: Path, *, must_exist: bool) -> Path:
    resolved = path.expanduser().resolve(strict=must_exist)
    if resolved.drive.upper() != "D:":
        raise ValueError("all replay inputs and outputs must be on D:")
    return resolved


def _reject_reparse_ancestors(path: Path) -> None:
    for item in (path, *path.parents):
        if not item.exists():
            continue
        info = item.lstat()
        if item.is_symlink() or bool(getattr(info, "st_file_attributes", 0) & _REPARSE_POINT):
            raise ValueError("destination path contains a symlink or junction")


def _safe_relative_path(value: object) -> str:
    if not isinstance(value, str) or not value or "\\" in value or "\x00" in value or ":" in value:
        raise ValueError("snapshot inventory path is malformed")
    parts = value.split("/")
    if value.startswith("/") or any(part in {"", ".", ".."} for part in parts):
        raise ValueError("snapshot inventory path escapes project root")
    for part in parts:
        if part.endswith((".", " ")) or part.split(".", 1)[0].upper() in _WINDOWS_RESERVED:
            raise ValueError("snapshot inventory path is not portable to Windows")
    parsed = PurePosixPath(value)
    if parsed.is_absolute() or parsed.as_posix() != value:
        raise ValueError("snapshot inventory path is not canonical")
    return value


def _strict_json(raw: bytes, label: str):
    def object_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"{label} has duplicate JSON members")
            result[key] = value
        return result

    return json.loads(raw.decode("utf-8"), object_pairs_hook=object_pairs)


def _strict_inventory(raw: bytes, record: dict) -> list[dict]:
    inventory = _strict_json(raw, "snapshot inventory")
    if not isinstance(inventory, list) or not inventory:
        raise ValueError("snapshot inventory is missing or malformed")
    expected_hash = record.get("metadata", {}).get("archive_inventory_sha256")
    if not isinstance(expected_hash, str) or eb.identity(inventory) != expected_hash:
        raise ValueError("snapshot inventory hash mismatch")
    seen: set[str] = set()
    normalized = []
    for row in inventory:
        if not isinstance(row, dict) or set(row) != {"path", "sha256", "size"}:
            raise ValueError("snapshot inventory row is malformed")
        path = _safe_relative_path(row["path"])
        if path == _INVENTORY_NAME or path.casefold() in seen:
            raise ValueError("snapshot inventory has a reserved or case-ambiguous path")
        seen.add(path.casefold())
        if type(row["size"]) is not int or row["size"] < 0:
            raise ValueError("snapshot inventory size is invalid")
        digest = row["sha256"]
        if not isinstance(digest, str) or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            raise ValueError("snapshot inventory digest is invalid")
        normalized.append({"path": path, "size": row["size"], "sha256": digest})
    if normalized != sorted(normalized, key=lambda row: row["path"]):
        raise ValueError("snapshot inventory is not in canonical producer order")
    manifests = [row for row in normalized if row["path"].lower().endswith(".eprj3")]
    if len(manifests) != 1 or "/" in manifests[0]["path"]:
        raise ValueError("snapshot must contain exactly one root EPRJ3 manifest")
    return normalized


def _verify_intake_receipt(receipt_path: Path, record_id: str, record: dict, inventory: list[dict]) -> dict:
    receipt = _strict_json(receipt_path.read_bytes(), "intake receipt")
    schema_path = Path(__file__).resolve().parents[1] / "knowledge" / "schemas" / "project-intake-v1.schema.json"
    schema = _strict_json(schema_path.read_bytes(), "intake schema")
    import jsonschema

    try:
        jsonschema.validate(receipt, schema)
    except jsonschema.ValidationError as error:
        raise ValueError("intake receipt does not satisfy project-intake-v1 schema") from error
    except jsonschema.SchemaError as error:
        raise ValueError("project-intake-v1 schema is invalid") from error
    if not isinstance(receipt, dict) or receipt.get("kind") != "jlceda-project-intake" or receipt.get("profile_id") != "jlceda-project-intake-v1":
        raise ValueError("intake receipt kind or profile is unsupported")
    source = receipt["source"]
    metadata = record.get("metadata")
    if not isinstance(metadata, dict):
        raise ValueError("snapshot record metadata is malformed")
    expected_metadata = {
        "source_retrieval": source["retrieval"],
        "source_revision": source.get("source_revision"),
        "source_published_at": source.get("published_at"),
    }
    if record.get("source_uri") != source["uri"] or record.get("license") != source["license"] or any(
        metadata.get(key) != value for key, value in expected_metadata.items()
    ):
        raise ValueError("intake receipt source metadata does not match immutable snapshot record")
    snapshot = receipt.get("snapshot")
    if not isinstance(snapshot, dict) or snapshot.get("status") != "snapshot-created":
        raise ValueError("intake receipt does not report a completed snapshot")
    if snapshot.get("record_id") != record_id:
        raise ValueError("intake receipt snapshot record ID mismatch")
    if snapshot.get("archive_inventory_sha256") != record.get("metadata", {}).get("archive_inventory_sha256"):
        raise ValueError("intake receipt archive inventory digest mismatch")
    files = snapshot.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("intake receipt file list is missing")
    if eb.identity(files) != snapshot.get("intake_file_list_sha256"):
        raise ValueError("intake receipt file-list digest mismatch")
    normalized_files = []
    for row in files:
        if not isinstance(row, dict) or set(row) != {"relative_path", "size", "sha256", "role"}:
            raise ValueError("intake receipt file row is malformed")
        path = _safe_relative_path(row["relative_path"])
        if type(row["size"]) is not int or row["size"] < 0:
            raise ValueError("intake receipt file size is invalid")
        digest = row["sha256"]
        if not isinstance(digest, str) or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            raise ValueError("intake receipt file digest is invalid")
        if not isinstance(row["role"], str) or not row["role"]:
            raise ValueError("intake receipt file role is invalid")
        normalized_files.append({"path": path, "size": row["size"], "sha256": digest})
    expected_files = [{"path": row["path"], "size": row["size"], "sha256": row["sha256"]} for row in inventory]
    if normalized_files != expected_files:
        raise ValueError("intake receipt files do not match archive inventory")
    manifest = next(row for row in inventory if row["path"].lower().endswith(".eprj3"))
    project = receipt.get("project")
    if not isinstance(project, dict) or project.get("manifest_sha256") != manifest["sha256"]:
        raise ValueError("intake receipt manifest digest does not match archive inventory")
    root_path = PureWindowsPath(project["root_path"])
    manifest_path = PureWindowsPath(project["manifest_path"])
    if manifest_path.parent != root_path or manifest_path.name.casefold() != PureWindowsPath(manifest["path"]).name.casefold():
        raise ValueError("intake receipt manifest path does not match archive root manifest")
    return {
        "state": "verified",
        "record_id": record_id,
        "archive_inventory_sha256": snapshot["archive_inventory_sha256"],
        "intake_file_list_sha256": snapshot["intake_file_list_sha256"],
    }


def _extract_verified(archive: zipfile.ZipFile, row: dict, stage: Path) -> dict:
    info = archive.getinfo(row["path"])
    mode = (info.external_attr >> 16) & 0xFFFF
    file_type = stat.S_IFMT(mode)
    if info.is_dir() or file_type not in {0, stat.S_IFREG}:
        raise ValueError("snapshot archive contains a non-regular file")
    if info.file_size != row["size"]:
        raise ValueError("snapshot declared file size does not match inventory: " + row["path"])
    target = stage.joinpath(*PurePosixPath(row["path"]).parts)
    target.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    observed_size = 0
    with archive.open(info, "r") as source, target.open("xb") as output:
        while block := source.read(1024 * 1024):
            observed_size += len(block)
            if observed_size > row["size"]:
                raise ValueError("snapshot file exceeds inventory size: " + row["path"])
            digest.update(block)
            output.write(block)
    if observed_size != row["size"] or digest.hexdigest() != row["sha256"]:
        raise ValueError("snapshot file bytes do not match inventory: " + row["path"])
    return {"path": row["path"], "size": observed_size, "sha256": digest.hexdigest()}


def _read_archive(record: dict, archive_path: Path, stage: Path) -> list[dict]:
    if record.get("kind") != "eda-project-bundle":
        raise ValueError("snapshot record is not an EPRJ3 project bundle")
    expected_archive_hash = record.get("sha256")
    if not isinstance(expected_archive_hash, str) or _digest(archive_path) != expected_archive_hash:
        raise ValueError("snapshot object is missing or corrupt")
    with zipfile.ZipFile(archive_path) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)):
            raise ValueError("snapshot archive has duplicate entries")
        if names.count(_INVENTORY_NAME) != 1:
            raise ValueError("snapshot archive has no unique inventory")
        inventory = _strict_inventory(archive.read(_INVENTORY_NAME), record)
        expected_names = {row["path"] for row in inventory} | {_INVENTORY_NAME}
        if set(names) != expected_names:
            raise ValueError("snapshot archive entries do not match complete inventory")
        restored = [_extract_verified(archive, row, stage) for row in inventory]
    if _digest(archive_path) != expected_archive_hash:
        raise ValueError("snapshot object changed during replay")
    return restored


def replay(knowledge_root: Path, record_id: str, destination: Path, intake_receipt: Path | None = None) -> dict:
    if not isinstance(record_id, str) or len(record_id) != 64 or any(c not in "0123456789abcdef" for c in record_id):
        raise ValueError("invalid snapshot record ID")
    knowledge_root = _path(knowledge_root, must_exist=True)
    destination = _path(destination, must_exist=False)
    if intake_receipt is not None:
        intake_receipt = _path(intake_receipt, must_exist=True)
    _reject_reparse_ancestors(destination.parent)
    if not destination.parent.is_dir():
        raise ValueError("replay destination parent must already exist")
    if destination.exists():
        raise ValueError("refusing to overwrite replay destination")
    if destination == knowledge_root or destination.is_relative_to(knowledge_root) or knowledge_root.is_relative_to(destination):
        raise ValueError("replay destination cannot overlap the knowledge store")

    record, archive_path = eb.load_record(knowledge_root, record_id)
    if record.get("record_id") != record_id:
        raise ValueError("loaded snapshot record identity mismatch")
    stage = Path(tempfile.mkdtemp(prefix=f".{destination.name}.replay-", dir=destination.parent))
    published = False
    try:
        restored = _read_archive(record, archive_path, stage)
        inventory = [
            {"path": row["path"], "size": row["size"], "sha256": row["sha256"]}
            for row in restored
        ]
        actual_paths = sorted(p.relative_to(stage).as_posix() for p in stage.rglob("*") if p.is_file())
        if actual_paths != [row["path"] for row in inventory]:
            raise ValueError("replay destination has incomplete or extra files")
        manifest_row = next(row for row in inventory if row["path"].lower().endswith(".eprj3"))
        manifest_path = stage.joinpath(*PurePosixPath(manifest_row["path"]).parts)
        manifest = _strict_json(manifest_path.read_bytes(), "replayed EPRJ3 manifest")
        if not isinstance(manifest, dict) or manifest.get("format") != "folder":
            raise ValueError("replayed EPRJ3 manifest is malformed")
        if intake_receipt is not None:
            intake_status = _verify_intake_receipt(intake_receipt, record_id, record, inventory)
        else:
            intake_status = {"state": "unknown", "reason": "no intake receipt supplied"}

        if destination.exists():
            raise ValueError("refusing to overwrite replay destination")
        os.rename(stage, destination)
        published = True
        final_inventory = []
        for row in inventory:
            target = destination.joinpath(*PurePosixPath(row["path"]).parts)
            if not target.is_file() or target.is_symlink():
                raise ValueError("published replay file is missing or not regular: " + row["path"])
            observed = {"path": row["path"], "size": target.stat().st_size, "sha256": _digest(target)}
            if observed != row:
                raise ValueError("published replay readback mismatch: " + row["path"])
            final_inventory.append(observed)
        actual_paths = sorted(p.relative_to(destination).as_posix() for p in destination.rglob("*") if p.is_file())
        if actual_paths != [row["path"] for row in final_inventory]:
            raise ValueError("published replay contains incomplete or extra files")
        return {
            "schema_version": 1,
            "kind": "jlceda-eprj3-snapshot-replay",
            "status": "byte-replay-verified",
            "snapshot_record_id": record_id,
            "snapshot_archive_sha256": record["sha256"],
            "archive_inventory_sha256": record["metadata"]["archive_inventory_sha256"],
            "intake_receipt": intake_status,
            "destination": str(destination),
            "file_count": len(final_inventory),
            "total_bytes": sum(row["size"] for row in final_inventory),
            "artifacts": [{**row, "byte_state": "verified"} for row in final_inventory],
            "identity_scope": {
                "snapshot_record_id": "verified",
                "project_uuid": "unknown",
                "root_sha256": "unknown",
                "run_id": "unknown",
                "revision": "unknown",
                "page_scope": "unknown",
                "board_scope": "unknown",
            },
            "authority_state": "unknown",
            "engineering_state": "blocked",
            "limits": [
                "字节回放只证明不可变 EPRJ3 归档与新目录逐文件一致。",
                "intake 收据可证明其清单与归档一致；它不补足 project/root/run/revision/page/board 权威身份。",
                "此操作不认证宿主运行、project/page/board 身份或独立 revision authority。",
                "此操作不验证原理图语义、pin-net、pin-pad、DRC、仿真或制造结果。",
            ],
        }
    except Exception:
        if published and destination.exists() and not destination.is_symlink():
            shutil.rmtree(destination)
        raise
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--knowledge-root", type=Path, required=True)
    parser.add_argument("--record-id", required=True)
    parser.add_argument("--destination", type=Path, required=True)
    parser.add_argument("--intake-receipt", type=Path, help="optional D: project-intake-v1 receipt to verify against the archive")
    args = parser.parse_args(argv)
    try:
        result = replay(args.knowledge_root, args.record_id, args.destination, args.intake_receipt)
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 0
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, UnicodeError, zipfile.BadZipFile, json.JSONDecodeError) as exc:
        message = str(exc)
        if len(message) > 512:
            message = message[:509] + "..."
        print(json.dumps({"ok": False, "error": type(exc).__name__, "message": message}, ensure_ascii=False, sort_keys=True), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
