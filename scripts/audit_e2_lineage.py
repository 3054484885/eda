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
from typing import Any


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _inventory(root: Path) -> list[dict[str, Any]]:
    source = read_json(root / "pre-launch-source-inventory.json")
    return list(source.get("original") or [])


def _find_disk_file(project: Path, relative: str) -> Path | None:
    candidate = project / Path(relative.replace("/", "\\"))
    return candidate if candidate.is_file() else None


def build_report(run_root: Path, capture_dir: Path | None = None) -> dict[str, Any]:
    """Return a JSON-serialisable, non-authoritative E2/E3 lineage report."""
    run_root = run_root.resolve()
    capture_dir = (capture_dir or run_root / "formatted").resolve()
    result_files = sorted(capture_dir.glob("cold-*/supervisor-result.json"))
    if not result_files:
        raise ValueError(f"no supervisor results under {capture_dir}")

    disk_inventory = _inventory(run_root)
    disk_map = {entry["path"]: entry for entry in disk_inventory if entry.get("path")}
    project = capture_dir / "project"
    project_files = {
        str(path.relative_to(project)).replace("\\", "/"): path
        for path in project.rglob("*") if path.is_file()
    } if project.is_dir() else {}

    runs: list[dict[str, Any]] = []
    for result_file in result_files:
        result = read_json(result_file)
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


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("run_root", type=Path)
    parser.add_argument("--capture-dir", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    report = build_report(args.run_root, args.capture_dir)
    payload = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.write_text(payload, encoding="utf-8", newline="\n")
    else:
        print(payload, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
