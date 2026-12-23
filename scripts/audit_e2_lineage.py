"""Build an auditable E2/E3 lineage report from a saved host observation.

This is deliberately an offline report generator.  It never opens an EDA host and
does not promote a host response to an engineering revision.  Missing independent
revision evidence is represented explicitly as ``unknown``.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from pathlib import PureWindowsPath
import re
from typing import Any


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _inventory(path: Path) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    source = read_json(path)
    if not isinstance(source, dict):
        raise ValueError("inventory must be an object")
    if isinstance(source.get("original"), list):
        entries = source["original"]
        authority = "caller-prelaunch-inventory"
        revision = None
    elif isinstance(source.get("files"), list):
        entries = source["files"]
        authority = source.get("authority", "unknown")
        revision = source.get("revision")
    else:
        raise ValueError("inventory requires explicit original or files list")
    if not entries:
        raise ValueError("inventory original must not be empty")
    seen: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("inventory entry must be an object")
        relative = entry.get("path")
        if not isinstance(relative, str) or not relative or "\\" in relative or ":" in relative:
            raise ValueError("inventory path must be a non-empty relative slash path")
        if any(part in {"", ".", ".."} for part in relative.split("/")):
            raise ValueError("inventory path contains an unsafe segment")
        folded = relative.casefold()
        if folded in seen:
            raise ValueError("inventory paths must be unique case-insensitively")
        seen.add(folded)
        if type(entry.get("bytes")) is not int or entry["bytes"] < 0:
            raise ValueError("inventory byte count must be a non-negative integer")
        if not isinstance(entry.get("sha256"), str) or re.fullmatch(r"[0-9a-fA-F]{64}", entry["sha256"]) is None:
            raise ValueError("inventory sha256 is invalid")
    return entries, {"path": str(path), "authority": authority, "revision": revision}


def _find_disk_file(project: Path, relative: str) -> Path | None:
    candidate = project / Path(relative.replace("/", "\\"))
    return candidate if candidate.is_file() else None


def build_report(run_root: Path, capture_dir: Path | None = None, inventory_path: Path | None = None) -> dict[str, Any]:
    """Return a JSON-serialisable, non-authoritative E2/E3 lineage report."""
    run_root = run_root.resolve()
    capture_dir = (capture_dir or run_root / "formatted").resolve()
    result_files = sorted(capture_dir.glob("cold-*/supervisor-result.json"))
    if not result_files:
        raise ValueError(f"no supervisor results under {capture_dir}")

    disk_inventory, source_inventory = _inventory(inventory_path or (run_root / "pre-launch-source-inventory.json"))
    disk_map = {entry["path"]: entry for entry in disk_inventory if entry.get("path")}
    project = capture_dir / "project"
    project_files = {
        str(path.relative_to(project)).replace("\\", "/"): path
        for path in project.rglob("*") if path.is_file()
    } if project.is_dir() else {}

    runs: list[dict[str, Any]] = []
    for result_file in result_files:
        result = read_json(result_file)
        if not isinstance(result, dict):
            raise ValueError(f"supervisor result must be an object: {result_file}")
        run_name = result_file.parent.name
        artifacts: list[dict[str, Any]] = []

        def artifact(kind: str, source: str, authority: str, *, digest: str | None,
                     bytes_: int | None, locator: str | None, status: str,
                     notes: list[str] | None = None) -> None:
            artifacts.append({
                "kind": kind, "source": source, "revision_authority": authority,
                "sha256": digest, "bytes": bytes_, "locator": locator,
                "status": status, "notes": notes or [],
            })

        archive = result_file.parent / "project-archive.epro2"
        enet = result_file.parent / "project-netlist.enet"
        artifact("project-archive", "host-returned archive", result.get("revision_authority", "unknown"),
                 digest=result.get("archive_sha256"), bytes_=result.get("archive_bytes"),
                 locator=str(archive), status="present" if archive.is_file() else "missing",
                 notes=["archive scope is project-export", "host result is not an independent revision witness"])
        artifact("active-page-source", "host-returned page read", result.get("revision_authority", "unknown"),
                 digest=result.get("page_source_sha256"), bytes_=result.get("page_source_bytes"),
                 locator=f"page:{result.get('page_uuid', 'unknown')}", status="reported",
                 notes=["page scope is activity-dependent", "source file identity is separately listed when available"])
        artifact("enet", "host-returned ENET", result.get("revision_authority", "unknown"),
                 digest=result.get("enet_sha256"), bytes_=result.get("enet_bytes"),
                 locator=result.get("enet_context_tab_id"), status="present" if enet.is_file() else "missing",
                 notes=["enet_page_scope is unknown", "component count is an observation, not a netlist correctness proof"])
        artifact("manifest-binding", "caller-frozen inventory", "caller",
                 digest=result.get("inventory_sha256"), bytes_=None, locator="pre-launch-source-inventory.json",
                 status="bound" if result.get("inventory_sha256") else "unknown",
                 notes=["caller identity cannot serve as host revision witness"])

        mismatches: list[str] = []
        disk_rows: list[dict[str, Any]] = []
        for relative, expected in sorted(disk_map.items()):
            actual = project_files.get(relative)
            row = {"path": relative, "source": "disk-snapshot", "revision_authority": "unknown",
                   "expected_sha256": expected.get("sha256"), "expected_bytes": expected.get("bytes"),
                   "status": "missing" if actual is None else "present"}
            if actual is not None:
                row["actual_sha256"] = sha256_file(actual)
                row["actual_bytes"] = actual.stat().st_size
                if row["actual_sha256"] != row["expected_sha256"] or row["actual_bytes"] != row["expected_bytes"]:
                    row["status"] = "changed"
                    mismatches.append(relative)
            disk_rows.append(row)

        runs.append({
            "run": run_name,
            "supervisor_run_id": result.get("supervisor_run_id"),
            "project_uuid": result.get("project_uuid", "unknown"),
            "page_uuid": result.get("page_uuid", "unknown"),
            "board_uuid": result.get("board_uuid", "unknown"),
            "revision_authority": result.get("revision_authority", "unknown"),
            "engineering_verified": bool(result.get("engineering_verified", False)),
            "atomic_snapshot": bool(result.get("atomic_snapshot", False)),
            "artifacts": artifacts,
            "disk_documents": disk_rows,
            "checks": {
                "disk_inventory_count": len(disk_rows),
                "disk_inventory_mismatches": mismatches,
                "project_bytes_unchanged": result.get("project_bytes_unchanged", "unknown"),
                "independent_revision_witness": False,
            },
            "gaps": [
                "revision authority is unknown for host-returned archive, page and ENET",
                "caller inventory and supervisor/session IDs are correlation only",
                "atomic snapshot is false or unproven",
                "save-close-independent-reopen evidence is absent",
                "engineering verification is false",
            ],
        })

    return {
        "schema_version": 1,
        "kind": "jlceda-e2-e3-lineage-audit",
        "input_run_root": str(run_root),
        "capture_dir": str(capture_dir),
        "source_inventory_count": len(disk_inventory),
        "source_inventory": source_inventory,
        "project_file_count": len(project_files),
        "revision_policy": {"unknown_is_explicit": True, "caller_is_not_witness": True},
        "runs": runs,
        "summary": {
            "run_count": len(runs),
            "all_revision_authority_unknown": all(r["revision_authority"] == "unknown" for r in runs),
            "independent_revision_witness_count": 0,
            "engineering_verified_count": sum(r["engineering_verified"] for r in runs),
            "atomic_snapshot_count": sum(r["atomic_snapshot"] for r in runs),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("run_root", type=Path)
    parser.add_argument("--capture-dir", type=Path)
    parser.add_argument("--source-inventory", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args(argv)
    try:
        for path in (args.run_root, args.capture_dir, args.source_inventory):
            if path is None:
                continue
            if PureWindowsPath(str(path.resolve())).drive.upper() != "D:":
                raise ValueError("audit inputs must be on D:")
        if args.output:
            if PureWindowsPath(str(args.output.resolve())).drive.upper() != "D:":
                raise ValueError("audit output must be on D:")
            if args.output.exists() or args.output.is_symlink():
                raise ValueError("refusing to overwrite output")
        report = build_report(args.run_root, args.capture_dir, args.source_inventory)
        payload = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            with args.output.open("x", encoding="utf-8", newline="\n") as stream:
                stream.write(payload)
        else:
            print(payload, end="")
    except (OSError, ValueError, TypeError, json.JSONDecodeError) as exc:
        print(json.dumps({"ok": False, "error": type(exc).__name__, "message": str(exc)}, ensure_ascii=False))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
