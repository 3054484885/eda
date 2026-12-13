"""Create an auditable, read-only intake record for a complete JLCEDA EPRJ3 folder."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

from evidence_base import snapshot_project, identity


def _d_or_f(path: Path) -> Path:
    candidate = path.expanduser()
    if candidate.drive and candidate.drive.upper() not in {"D:", "F:"}:
        raise ValueError("project input must be on D: or F:")
    resolved = candidate.resolve(strict=True)
    if resolved.drive.upper() not in {"D:", "F:"}:
        raise ValueError("project input must be on D: or F:")
    return resolved


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def _manifest(root: Path) -> Path:
    manifests = sorted(root.glob("*.eprj3"))
    if len(manifests) != 1:
        raise ValueError("project root must contain exactly one .eprj3 manifest")
    if manifests[0].is_symlink():
        raise ValueError("manifest symlink is unsupported")
    return manifests[0]


def _files(root: Path) -> list[dict]:
    output = []
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        rel = path.relative_to(root).as_posix()
        lower = rel.lower()
        if path.suffix.lower() == ".eprj3": role = "manifest"
        elif "sch_page" in lower or "/sch/" in lower: role = "schematic-page"
        elif path.suffix.lower() in {".epcb2", ".pcb"} or "/pcb/" in lower: role = "pcb"
        elif "/panel/" in lower: role = "panel"
        elif "/lib" in lower or path.suffix.lower() in {".elibz2", ".elz"}: role = "library"
        elif path.suffix.lower() in {".esch", ".sch"} or "/sch/" in lower: role = "schematic"
        else: role = "auxiliary"
        output.append({"relative_path": rel, "size": path.stat().st_size, "sha256": _sha256(path), "role": role})
    if not output:
        raise ValueError("project contains no files")
    return output


def _file_list_sha256(files: list[dict]) -> str:
    return identity(files)


def intake(knowledge_root: Path, project_root: Path, uri: str, license_name: str, retrieval: str,
           source_revision: str | None = None, published_at: str | None = None) -> dict:
    if not isinstance(uri, str) or not uri.strip(): raise ValueError("source URI is required")
    if not isinstance(license_name, str) or not license_name.strip(): raise ValueError("license must be non-empty; use unknown when unverified")
    if retrieval not in {"user-supplied", "local-copy", "downloaded", "unknown"}: raise ValueError("unsupported retrieval state")
    knowledge_root = _d_or_f(knowledge_root)
    project_root = _d_or_f(project_root)
    if not project_root.is_dir(): raise ValueError("project root must be a directory")
    manifest = _manifest(project_root)
    files = _files(project_root)
    before = [(x["relative_path"], x["size"], x["sha256"]) for x in files]
    # snapshot_project is the sole authority writer; it refuses unstable source trees.
    snap = snapshot_project(knowledge_root, project_root, uri, license_name, {
        "source_retrieval": retrieval,
        "source_revision": source_revision,
        "source_published_at": published_at,
    })
    after = _files(project_root)
    stable = before == [(x["relative_path"], x["size"], x["sha256"]) for x in after]
    if not stable: raise ValueError("project changed during intake")
    record = json.loads((knowledge_root / "records" / (snap["record_id"] + ".json")).read_text(encoding="utf-8"))
    expected_metadata = {"source_retrieval": retrieval, "source_revision": source_revision,
                         "source_published_at": published_at}
    if record.get("source_uri") != uri or record.get("license") != license_name or any(
            record.get("metadata", {}).get(k) != v for k, v in expected_metadata.items()):
        raise ValueError("snapshot record/source identity mismatch")
    inventory_file_list = [{"path": f["relative_path"], "sha256": f["sha256"], "size": f["size"]} for f in after]
    if record.get("metadata", {}).get("archive_inventory_sha256") != identity(inventory_file_list):
        raise ValueError("snapshot record/archive inventory mismatch")
    result = {"schema_version": 1, "kind": "jlceda-project-intake", "profile_id": "jlceda-project-intake-v1",
            "source": {"uri": uri, "license": license_name, "retrieval": retrieval, "source_revision": source_revision, "published_at": published_at},
            "project": {"root_path": project_root.as_posix(), "manifest_path": manifest.as_posix(), "manifest_sha256": _sha256(manifest), "format": "eprj3-folder", "version": "unknown", "declared_board_count": None, "declared_layer_count": None, "four_layer_claim": "unknown"},
            "snapshot": {"status": "snapshot-created", "record_id": snap.get("record_id"),
                         "archive_inventory_sha256": record["metadata"]["archive_inventory_sha256"],
                         "intake_file_list_sha256": _file_list_sha256(after),
                         "byte_stable": "observed", "index_state": "stale", "files": after},
            "assessment": {"state": "snapshot-ready", "four_layer_state": "unknown", "engineering_verified": False, "eda_write": "not-run", "module_extraction": "not-run"},
            "limits": ["四层状态尚未由嘉立创宿主层栈稳定采样验证", "尚未进行模块、参考电路、PCB或工程功能验证"]}
    from jsonschema import validate
    schema = json.loads((Path(__file__).resolve().parents[1] / "knowledge" / "schemas" / "project-intake-v1.schema.json").read_text(encoding="utf-8"))
    validate(result, schema)
    return result


def main(argv=None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("project", type=Path); p.add_argument("--knowledge-root", type=Path, default=Path("knowledge"))
    p.add_argument("--uri", required=True); p.add_argument("--license", default="unknown"); p.add_argument("--retrieval", choices=["user-supplied", "local-copy", "downloaded", "unknown"], default="unknown")
    p.add_argument("--source-revision"); p.add_argument("--published-at")
    p.add_argument("--output", type=Path, required=True)
    a = p.parse_args(argv)
    try:
        out = a.output.expanduser().resolve()
        if out.drive.upper() not in {"D:", "F:"}: raise ValueError("output must be on D: or F:")
        if a.output.exists(): raise ValueError("refusing to overwrite output")
        project_path = _d_or_f(a.project)
        if out.is_relative_to(project_path): raise ValueError("intake output cannot be inside source project")
        result = intake(a.knowledge_root.resolve(), project_path, a.uri, a.license, a.retrieval, a.source_revision, a.published_at)
        if out.drive.upper() not in {"D:", "F:"}: raise ValueError("output must be on D: or F:")
        out.parent.mkdir(parents=True, exist_ok=True); out.write_text(json.dumps(result, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(json.dumps({"ok": False, "error": type(exc).__name__, "message": str(exc)}, ensure_ascii=False), file=sys.stderr); return 1


if __name__ == "__main__": raise SystemExit(main())
