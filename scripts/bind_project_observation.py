"""Bind a read-only JLCEDA source observation to an immutable intake snapshot."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys
import zipfile

from jsonschema import validate
import evidence_base as eb


HEX64 = "0123456789abcdef"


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


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--knowledge-root", type=Path, required=True)
    parser.add_argument("--intake", type=Path, required=True)
    parser.add_argument("--observation", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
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
        print(json.dumps({"ok": False, "error": type(exc).__name__, "message": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

