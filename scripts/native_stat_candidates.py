"""Optional native PDF geometry proposals; never field assertions or design approval.

Uses the existing immutable store. Archived pipeline runs are deliberately not
searchable parameter evidence. Readback reconstructs from original PDF bytes.
"""
from __future__ import annotations

import argparse
from collections import Counter
import json
import os
from pathlib import Path
import tempfile

from jsonschema import Draft202012Validator, ValidationError
from referencing import Registry, Resource

import evidence_base as eb
import kb
import native_stat_geometry as geometry

ADAPTER = "native-stat-proposal-v1"
SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/native-stat-proposal-v1.schema.json"
MAX_PDF_BYTES = MAX_STRUCTURE_BYTES = 32 * 1024 * 1024
MAX_REPORT_BYTES = 64 * 1024 * 1024
MAX_PAGES, MAX_TABLES = 200, 2000
MAX_WORDS_PER_PAGE, MAX_TOTAL_WORDS = 20000, 500000
COORDINATES = "PDF points; unrotated page; top-left origin; page is 1-based"
LIMITATIONS = [
    "Geometry proposals only; no parameter, unit, category or condition inference and no field v3 output",
    "Grid consistency is a parser observation, not independent proof of statistic assignment",
    "Missing or unreliable grid leaves inferred-unverified suggestions; never engineering approval",
    "Extracted word UTF-8 is not the original PDF glyph stream; original PDF remains authoritative",
    "No OCR, model, circuit topology or independent recognition accuracy evaluation",
    "Input budgets are not an OS sandbox; PDF native parsing has no process time or memory isolation",
]


def project_path(value):
    path = Path(value).resolve()
    if os.name == "nt" and path.drive.upper() != "D:":
        raise ValueError("Project path must resolve on D:")
    return path


def limited_bytes(path, budget):
    with path.open("rb") as stream:
        data = stream.read(budget + 1)
    if len(data) > budget:
        raise ValueError("Input exceeds byte budget")
    return data


def strict_json(data):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError("Duplicate JSON key")
            result[key] = value
        return result

    def constant(_value):
        raise ValueError("Non-finite JSON value")

    return json.loads(data, object_pairs_hook=pairs, parse_constant=constant)


def validate_report(report):
    # Registry has only this checked-in schema. No filesystem or network resolver.
    core = geometry.schema()
    registry = Registry().with_resource("urn:eda:native-stat-geometry-v1", Resource.from_contents(core))
    Draft202012Validator(eb.read_json(SCHEMA), registry=registry).validate(report)
    encoded = eb.encode(report)
    if len(encoded) > MAX_REPORT_BYTES:
        raise ValueError("Report exceeds byte budget")
    for table in report["tables"]:
        geometry.validate_result(table["geometry"])
    if report["counts"] != count_cells(report["tables"], report["counts"]["pages"]):
        raise ValueError("Proposal counts disagree with actual geometry cells")


def count_cells(tables, pages):
    stats = [c for t in tables for r in t["geometry"]["rows"]
             for label, c in r["columns"].items() if label != "UNIT"]
    counts = Counter(c["state"] for c in stats)
    return {"pages": pages, "tables": len(tables),
            "selected_tables": sum(t["geometry"]["state"] == "candidate-geometry-only" for t in tables),
            "candidate_stat_cells": counts["candidate"], "unknown_stat_cells": counts["unknown"],
            "inferred_stat_cells": sum(c["state"] == "candidate" and c["assignment_basis"] == "inferred-unverified" for c in stats),
            "grid_consistent_stat_cells": sum(c["state"] == "candidate" and c["assignment_basis"] == "grid-consistent" for c in stats)}


def implementation():
    return {key: kb.file_digest(path) for key, path in {
        "provider": Path(__file__), "geometry": Path(geometry.__file__),
        "provider_schema": SCHEMA, "geometry_schema": geometry.SCHEMA,
        "store_reader": Path(eb.__file__), "store_core": Path(kb.__file__),
    }.items()}


def _build(root, structure_id, allow_historical=False):
    import pymupdf as fitz
    record, structure_path = eb.load_record(root, structure_id)
    limited_bytes(structure_path, MAX_STRUCTURE_BYTES)
    document, source = eb.load_structure(root, structure_id)
    if record["license"] != source["license"]:
        raise ValueError("Structure/source license inheritance mismatch")
    if document["schema_version"] != 2 or document.get("coordinates") != COORDINATES:
        raise ValueError("Requires structure v2 with supported coordinate convention")
    if document.get("pipeline", {}).get("pymupdf") != fitz.VersionBind:
        raise ValueError("Original structure PyMuPDF version required for native-word alignment")
    if not allow_historical and structure_id not in {r["record_id"] for r in eb.active_records(eb.verified_records(root))}:
        raise ValueError("Structure or source revision is no longer active")
    _, source_path = eb.load_record(root, source["record_id"])
    source_bytes = limited_bytes(source_path, MAX_PDF_BYTES)
    if not source_bytes.startswith(b"%PDF"):
        raise ValueError("Source must be original PDF bytes")
    if not 0 < len(document["pages"]) <= MAX_PAGES:
        raise ValueError("Page count exceeds supported budget")
    if sum(len(p["tables"]) for p in document["pages"]) > MAX_TABLES:
        raise ValueError("Table count exceeds supported budget")
    before = implementation()
    tables, total_words = [], 0
    with fitz.open(stream=source_bytes, filetype="pdf") as pdf:
        if pdf.needs_pass:
            raise ValueError("Encrypted PDFs are unsupported")
        if len(pdf) != len(document["pages"]):
            raise ValueError("Structure/PDF page coverage mismatch")
        for entry in document["pages"]:
            page = pdf[entry["page"] - 1]
            if page.rotation != entry.get("original_rotation"):
                raise ValueError("Structure/PDF rotation mismatch")
            page.set_rotation(0)
            if page.rect.width != entry["width"] or page.rect.height != entry["height"]:
                raise ValueError("Structure/PDF dimensions mismatch")
            raw_words = page.get_text("words")
            total_words += len(raw_words)
            if len(raw_words) > MAX_WORDS_PER_PAGE or total_words > MAX_TOTAL_WORDS:
                raise ValueError("Native word count exceeds budget")
            words = [geometry.word(w) for w in raw_words]
            for table in entry["tables"]:
                box = table["bbox"]
                if not (0 <= box[0] < box[2] <= page.rect.width and 0 <= box[1] < box[3] <= page.rect.height):
                    raise ValueError("Table coordinates outside source page")
                tables.append({"page": entry["page"], "geometry": geometry.process_table(table, words)})
                # Check incremental output as well as final serialized bytes.
                if len(eb.encode(tables)) > MAX_REPORT_BYTES:
                    raise ValueError("Table proposals exceed report budget")
    if before != implementation():
        raise ValueError("Implementation changed during proposal")
    config = {"pymupdf": fitz.VersionBind, "coordinates": COORDINATES, "ocr": "not-run",
              "max_pdf_bytes": MAX_PDF_BYTES, "max_structure_bytes": MAX_STRUCTURE_BYTES,
              "max_report_bytes": MAX_REPORT_BYTES, "max_pages": MAX_PAGES, "max_tables": MAX_TABLES,
              "max_words_per_page": MAX_WORDS_PER_PAGE, "max_total_words": MAX_TOTAL_WORDS}
    report = {"schema_version": 1, "adapter": ADAPTER,
              "structure_record_id": structure_id, "structure_sha256": record["sha256"],
              "source_record_id": source["record_id"], "source_sha256": source["sha256"],
              "implementation": before, "configuration": config,
              "counts": count_cells(tables, len(document["pages"])),
              "tables": tables, "limitations": LIMITATIONS.copy()}
    validate_report(report)
    return report


def build_report(root, structure_id, allow_historical=False):
    root = project_path(root)
    if type(allow_historical) is not bool:
        raise ValueError("Historical flag must be boolean")
    with eb.verification_scope(root):
        return _build(root, structure_id, allow_historical)


def propose(root, structure_id, output):
    root, output = project_path(root), project_path(output)
    eb.require_write_scope(root)
    if output.exists() or output.is_relative_to(root) or root.is_relative_to(output):
        raise ValueError("Output must be a new file outside the store")
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            report = _build(root, structure_id)
        # Store first; an output I/O failure may leave a valid run. Retry is
        # content-idempotent. No existing authority or output is overwritten.
        with tempfile.TemporaryDirectory() as directory:
            artifact = Path(directory) / "native-stat-proposal.json"
            artifact.write_bytes(eb.encode(report))
            parent = eb.load_record(root, structure_id)[0]
            record_id = kb._add(root, artifact, f"run://{ADAPTER}/{eb.identity(report)}",
                                kind="pipeline-run", derived_from=structure_id, license=parent["license"])
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("xb") as stream:
            stream.write(eb.encode(report))
            stream.flush()
            os.fsync(stream.fileno())
    return {"ok": True, "run_record_id": record_id, "report_sha256": eb.identity(report),
            "counts": report["counts"], "output": str(output), "semantic_fields_created": 0}


def show(root, record_id, allow_historical=False):
    root = project_path(root)
    if type(allow_historical) is not bool:
        raise ValueError("Historical flag must be boolean")
    with eb.verification_scope(root):
        record, path = eb.load_record(root, record_id)
        if record["kind"] != "pipeline-run":
            raise ValueError("Expected native statistic pipeline-run")
        data = limited_bytes(path, MAX_REPORT_BYTES)
        report = strict_json(data)
        validate_report(report)
        if record["derived_from"] != report["structure_record_id"]:
            raise ValueError("Proposal/structure parent mismatch")
        parent = eb.load_record(root, report["structure_record_id"])[0]
        if record["license"] != parent["license"]:
            raise ValueError("Proposal/structure license inheritance mismatch")
        if not allow_historical and record_id not in {r["record_id"] for r in eb.active_records(eb.verified_records(root))}:
            raise ValueError("Proposal or ancestor revision is no longer active")
        expected = _build(root, report["structure_record_id"], allow_historical)
        if eb.encode(report) != eb.encode(expected):
            raise ValueError("Proposal reconstruction mismatch; original tool versions are required")
        return {"ok": True, "run_record_id": record_id, "historical": allow_historical,
                "reconstructed": True, "report": report}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("knowledge"))
    sub = parser.add_subparsers(dest="command", required=True)
    command = sub.add_parser("propose")
    command.add_argument("structure_id")
    command.add_argument("--output", type=Path, required=True)
    command = sub.add_parser("show")
    command.add_argument("record_id")
    command.add_argument("--allow-historical", action="store_true")
    args = parser.parse_args()
    try:
        result = propose(args.root, args.structure_id, args.output) if args.command == "propose" else show(
            args.root, args.record_id, args.allow_historical)
    except (ValueError, OSError, KeyError, TypeError, ImportError, ValidationError) as exc:
        result = {"ok": False, "error": type(exc).__name__, "message": str(exc)}
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))
    raise SystemExit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
