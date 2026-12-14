"""Bind a read-only JLCEDA source observation to an immutable intake snapshot."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import zipfile

from jsonschema import validate
import evidence_base as eb


HEX64 = "0123456789abcdef"
_REPARSE_POINT = 0x400


def _is_link_or_reparse(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return path.is_symlink() or bool(getattr(info, "st_file_attributes", 0) & _REPARSE_POINT)


def _path(path: Path, *, must_exist: bool = True) -> Path:
    value = path.expanduser()
    if value.drive and value.drive.upper() not in {"D:", "F:"}:
        raise ValueError("path must be on D: or F:")
    resolved = value.resolve(strict=must_exist)
    if resolved.drive.upper() not in {"D:", "F:"}:
        raise ValueError("path must be on D: or F:")
    return resolved


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _read_json(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("JSON root must be an object")
    return value


def _record(knowledge_root: Path, record_id: str) -> tuple[dict, Path]:
    if not isinstance(record_id, str) or len(record_id) != 64 or any(c not in HEX64 for c in record_id):
        raise ValueError("invalid snapshot record ID")
    record, obj_path = eb.load_record(knowledge_root, record_id)
    if record.get("kind") != "eda-project-bundle":
        raise ValueError("snapshot record is not an EPRJ3 project bundle")
    if not obj_path.is_file() or _sha256(obj_path) != record["sha256"]:
        raise ValueError("snapshot object is missing or corrupt")
    return record, obj_path


def _archive_inventory(record: dict, archive: Path) -> list[dict]:
    expected = record.get("metadata", {}).get("archive_inventory_sha256")
    with zipfile.ZipFile(archive) as bundle:
        try:
            raw = bundle.read("EVIDENCE-PROJECT-INVENTORY.json")
        except KeyError as exc:
            raise ValueError("snapshot archive has no inventory") from exc
    inventory = json.loads(raw.decode("utf-8"))
    if not isinstance(inventory, list) or any(not isinstance(row, dict) for row in inventory):
        raise ValueError("snapshot inventory is malformed")
    actual = eb.identity(inventory)
    if actual != expected:
        raise ValueError("snapshot inventory hash mismatch")
    return inventory


def bind(knowledge_root: Path, intake_path: Path, observation_path: Path) -> dict:
    intake = _read_json(_path(intake_path))
    if intake.get("kind") != "jlceda-project-intake" or intake.get("profile_id") != "jlceda-project-intake-v1":
        raise ValueError("unsupported intake receipt")
    snapshot = intake.get("snapshot", {})
    record_id = snapshot.get("record_id")
    if snapshot.get("status") != "snapshot-created" or not record_id:
        raise ValueError("intake receipt is not snapshot-created")
    observation_path = _path(observation_path)
    observation_bytes = observation_path.read_bytes()
    observation = json.loads(observation_bytes.decode("utf-8"))
    if not isinstance(observation, dict):
        raise ValueError("JSON root must be an object")
    if observation.get("schema_version") != 1 or observation.get("kind") != "jlceda-source-project-observation":
        raise ValueError("unsupported observation report")
    inventory = observation.get("inventory")
    if not isinstance(inventory, list) or not inventory:
        raise ValueError("observation has no inventory")
    record, archive = _record(_path(knowledge_root), record_id)
    authoritative = _archive_inventory(record, archive)
    expected = [{"path": row["relative_path"], "sha256": row["sha256"], "size": row["size"]} for row in snapshot.get("files", [])]
    observed = []
    paths = set()
    for row in inventory:
        if (
            not isinstance(row, dict)
            or not isinstance(row.get("path"), str)
            or not isinstance(row.get("sha256"), str)
            or type(row.get("bytes")) is not int
        ):
            raise ValueError("observation inventory row is malformed")
        if row["path"].casefold() in paths:
            raise ValueError("observation inventory has duplicate or case-ambiguous paths")
        paths.add(row["path"].casefold())
        observed.append({"path": row["path"], "sha256": row["sha256"], "size": row["bytes"]})
    # Windows Path ordering and the TypeScript producer's string ordering differ.
    # Array order is not file identity; keep exact spelling, bytes and multiplicity.
    by_path = lambda row: row["path"]
    if authoritative != expected or sorted(observed, key=by_path) != sorted(authoritative, key=by_path):
        raise ValueError("observation inventory does not match intake snapshot")
    summary = observation.get("summary")
    if not isinstance(summary, dict):
        raise ValueError("observation summary is missing")
    if summary.get("state") != "observed-supported-folder":
        raise ValueError("unsupported observation state")
    if (
        summary.get("host_verification") != "not-run"
        or summary.get("electrical_verification") != "not-run"
        or summary.get("connectivity") != "not-inferred"
    ):
        raise ValueError("observation report overstates verification")
    bindings = observation.get("bindings")
    if not isinstance(bindings, list):
        raise ValueError("observation bindings are missing or malformed")
    reported_bound_documents = summary.get("bound_documents")
    if type(reported_bound_documents) is not int or reported_bound_documents != len(bindings):
        raise ValueError("observation bound document count does not match bindings")
    result = {
        "schema_version": 1,
        "kind": "jlceda-project-observation-binding",
        "profile_id": "jlceda-project-observation-binding-v1",
        "snapshot_record_id": record_id,
        "observation": {"path": observation_path.as_posix(), "sha256": hashlib.sha256(observation_bytes).hexdigest(),
                        "kind": observation["kind"], "summary": summary},
        "provenance": {"report_origin": "externally-produced-report", "semantic_validation": "not-run"},
        "coverage": {"inventory_match": True, "file_count": len(observed),
                     "bound_documents": len(bindings),
                     "observation_state": "observed-supported-folder",
                     "host_verification": str(summary.get("host_verification", "unknown")),
                     "electrical_verification": str(summary.get("electrical_verification", "unknown")),
                     "connectivity": str(summary.get("connectivity", "unknown"))},
        "limits": ["清单一致只证明观察报告对应同一快照字节，不证明宿主、电气连接、DRC、层叠或工程功能正确。",
                   "观察结果仍是候选证据；模块提取和EDA写入必须经过独立合同与回读。"]
    }
    schema_path = Path(__file__).resolve().parents[1] / "knowledge" / "schemas" / "project-observation-binding-v1.schema.json"
    validate(result, _read_json(schema_path))
    return result


def _project_inventory(project_root: Path) -> list[dict]:
    """Read a complete EPRJ3 tree without following or silently skipping links."""
    root = _path(project_root)
    if not root.is_dir():
        raise ValueError("project path must be a directory")
    rows = []
    manifests = []
    for directory, dirs, files in os.walk(root, topdown=True, followlinks=False):
        base = Path(directory)
        for name in list(dirs):
            item = base / name
            if _is_link_or_reparse(item):
                raise ValueError("project contains unsupported symlink or junction")
        dirs[:] = sorted(dirs)
        for name in sorted(files):
            item = base / name
            if _is_link_or_reparse(item) or not item.is_file():
                raise ValueError("project contains unsupported symlink or non-file entry")
            rel = item.relative_to(root).as_posix()
            if item.suffix.lower() == ".eprj3":
                if item.parent != root:
                    raise ValueError("nested .eprj3 manifest is unsupported")
                manifests.append(item)
            rows.append({"relative_path": rel, "size": item.stat().st_size, "sha256": _sha256(item)})
    if len(manifests) != 1:
        raise ValueError("project root must contain exactly one .eprj3 manifest")
    if not rows:
        raise ValueError("project contains no files")
    return sorted(rows, key=lambda row: row["relative_path"])


def verify_project_snapshot(knowledge_root: Path, intake_path: Path, binding_path: Path,
                            project_path: Path) -> dict:
    """Revalidate intake, binding and current project bytes against the immutable record."""
    for supplied in (knowledge_root, intake_path, binding_path, project_path):
        if _is_link_or_reparse(Path(supplied).expanduser()):
            raise ValueError("verification input symlink or junction unsupported")
    knowledge_root = _path(knowledge_root)
    intake_path = _path(intake_path)
    binding_path = _path(binding_path)
    project_root = _path(project_path)
    intake = _read_json(intake_path)
    if intake.get("kind") != "jlceda-project-intake" or intake.get("profile_id") != "jlceda-project-intake-v1":
        raise ValueError("unsupported intake receipt")
    if intake.get("schema_version") != 1:
        raise ValueError("unsupported intake schema version")
    project = intake.get("project")
    snapshot = intake.get("snapshot")
    if not isinstance(project, dict) or not isinstance(snapshot, dict):
        raise ValueError("intake project or snapshot is malformed")
    if _path(Path(project.get("root_path", ""))) != project_root:
        raise ValueError("project path does not match intake receipt")
    if project.get("format") != "eprj3-folder" or snapshot.get("status") != "snapshot-created" or snapshot.get("byte_stable") != "observed":
        raise ValueError("intake is not a stable EPRJ3 snapshot")
    record_id = snapshot.get("record_id")
    record, archive = _record(knowledge_root, record_id)
    source = intake.get("source")
    metadata = record.get("metadata")
    if not isinstance(source, dict) or not isinstance(metadata, dict):
        raise ValueError("intake source or snapshot metadata is malformed")
    if record.get("source_uri") != source.get("uri") or record.get("license") != source.get("license"):
        raise ValueError("snapshot record/source identity mismatch")
    expected_metadata = {"source_retrieval": source.get("retrieval"),
                         "source_revision": source.get("source_revision"),
                         "source_published_at": source.get("published_at")}
    if any(metadata.get(key) != value for key, value in expected_metadata.items()):
        raise ValueError("snapshot record/source metadata mismatch")
    authoritative = _archive_inventory(record, archive)
    if snapshot.get("archive_inventory_sha256") != record.get("metadata", {}).get("archive_inventory_sha256"):
        raise ValueError("intake archive inventory identity mismatch")
    files = snapshot.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("intake file list is missing")
    intake_inventory = []
    for row in files:
        if not isinstance(row, dict) or not isinstance(row.get("relative_path"), str) or type(row.get("size")) is not int or not isinstance(row.get("sha256"), str):
            raise ValueError("intake file list is malformed")
        intake_inventory.append({"path": row["relative_path"], "size": row["size"], "sha256": row["sha256"]})
    expected_intake_hash = eb.identity(files)
    if snapshot.get("intake_file_list_sha256") != expected_intake_hash:
        raise ValueError("intake file list hash mismatch")
    if sorted(intake_inventory, key=lambda row: row["path"]) != sorted(authoritative, key=lambda row: row["path"]):
        raise ValueError("intake file list does not match authoritative snapshot")
    manifest = _path(Path(project.get("manifest_path", "")))
    if manifest.parent != project_root or manifest.suffix.lower() != ".eprj3" or _sha256(manifest) != project.get("manifest_sha256"):
        raise ValueError("project manifest identity mismatch")
    current = _project_inventory(project_root)
    current_inventory = [{"path": row["relative_path"], "size": row["size"], "sha256": row["sha256"]} for row in current]
    if sorted(current_inventory, key=lambda row: row["path"]) != sorted(authoritative, key=lambda row: row["path"]):
        raise ValueError("current project inventory does not match snapshot")
    binding = _read_json(binding_path)
    observation = binding.get("observation")
    if not isinstance(observation, dict) or not isinstance(observation.get("path"), str):
        raise ValueError("binding receipt has no observation source")
    # Recompute the binding from its source report; a caller-editable receipt is not authority.
    recomputed = bind(knowledge_root, intake_path, Path(observation["path"]))
    if binding != recomputed:
        raise ValueError("binding receipt does not match recomputed observation binding")
    if binding.get("snapshot_record_id") != record_id or binding.get("coverage", {}).get("inventory_match") is not True:
        raise ValueError("binding receipt snapshot identity mismatch")
    return {"ok": True, "schema_version": 1, "kind": "jlceda-project-snapshot-verification",
            "snapshot_record_id": record_id, "archive_inventory_sha256": snapshot["archive_inventory_sha256"],
            "binding_sha256": _sha256(binding_path), "project_inventory_sha256": eb.identity(current_inventory),
            "file_count": len(current), "verification": "bytes-and-binding-verified",
            "limits": ["此检查仅验证字节快照与观察绑定；不认证观察语义、模块电气闭包、四层状态、DRC或工程功能。"]}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--knowledge-root", type=Path, required=True)
    parser.add_argument("--intake", type=Path, required=True)
    parser.add_argument("--observation", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--binding", type=Path)
    parser.add_argument("--project", type=Path)
    args = parser.parse_args(argv)
    try:
        verify_mode = args.binding is not None or args.project is not None
        if verify_mode:
            if args.binding is None or args.project is None or args.observation is not None or args.output is not None:
                raise ValueError("verification requires --binding and --project only")
            result = verify_project_snapshot(args.knowledge_root, args.intake, args.binding, args.project)
            print(json.dumps(result, ensure_ascii=False, sort_keys=True))
            return 0
        if args.observation is None or args.output is None:
            raise ValueError("binding creation requires --observation and --output")
        output = _path(args.output, must_exist=False)
        if output.exists():
            raise ValueError("refusing to overwrite output")
        knowledge_root = _path(args.knowledge_root)
        intake_path = _path(args.intake)
        intake = _read_json(intake_path)
        project_info = intake.get("project")
        if not isinstance(project_info, dict) or not isinstance(project_info.get("root_path"), str):
            raise ValueError("intake receipt has no project root")
        project_root = _path(Path(project_info["root_path"]))
        if output.is_relative_to(project_root):
            raise ValueError("binding output cannot be inside source project")
        if output.is_relative_to(knowledge_root):
            raise ValueError("binding output cannot be inside authoritative knowledge root")
        result = bind(knowledge_root, intake_path, args.observation)
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("x", encoding="utf-8") as stream:
            stream.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as exc:
        message = str(exc)
        if len(message) > 512:
            message = message[:509] + "..."
        print(json.dumps({"ok": False, "error": type(exc).__name__, "message": message}, ensure_ascii=False, sort_keys=True), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

