"""Bounded, source-bound PDF graphic-region candidates.

This module preserves geometry and nearby native text. It does not classify
figures, understand circuit topology, or authorize EDA design use.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
import math
import os
from pathlib import Path
import statistics
import tempfile

from jsonschema.exceptions import ValidationError
import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "knowledge/schemas/pdf-graphic-regions-v1.schema.json"
ROLE = "pdf-graphic-regions-v1"
ALGORITHM = "pdf-graphic-neighbor-components-v1"
MAX_SOURCE_BYTES = 32 * 1024 * 1024
MAX_REPORT_BYTES = 32 * 1024 * 1024
MAX_NATIVE_WORDS = 20_000
MAX_PRIMITIVES = 8_192
MAX_PAIR_CHECKS = 65_536
MAX_REGIONS = 4_096
MAX_CONTEXT_CHECKS = 1_000_000
MAX_CONTEXT_LINKS = 200_000
MIN_LINK_GAP = 1.0
MAX_LINK_GAP = 16.0
TEXT_CONTEXT_GAP_MULTIPLIER = 3.0
LIMITS = [
    "Geometry-only grouping of native PDF paths and image instances; no semantic figure classification.",
    "Nearby native text is source context, not a caption or circuit interpretation.",
    "No OCR fallback for scanned pages; a full-page raster remains a page-spanning candidate.",
    "No pin identity, package applicability, component/value extraction, wire topology or design authorization.",
    "Page rotation is unsupported; coordinates are unrotated PDF points with a top-left origin.",
    "Same-parser replay checks reproducibility, not independent correctness or recognition accuracy.",
    "Primitive, pair-check, text-context and byte budgets fail closed; parser APIs may allocate before item-count checks and no OS-level CPU or memory isolation is provided.",
]


def _finite_number(value, label):
    require(type(value) in (int, float) and math.isfinite(value), f"Finite {label} required")
    require(abs(value) <= 1_000_000, f"{label} outside coordinate budget")
    return float(value)


def _bbox(values):
    require(type(values) in (tuple, list) and len(values) == 4, "Four-coordinate bbox required")
    x0, y0, x1, y1 = [_finite_number(v, "bbox coordinate") for v in values]
    require(x0 <= x1 and y0 <= y1, "Ordered bbox required")
    if x0 == x1:
        x1 = x0 + 0.25
    if y0 == y1:
        y1 = y0 + 0.25
    return [x0, y0, x1, y1]


def _axis_gap(a0, a1, b0, b1):
    return max(0.0, b0 - a1, a0 - b1)


def _page_container(box, width, height):
    return (
        box[0] <= 1.0 and box[1] <= 1.0
        and box[2] >= width - 1.0 and box[3] >= height - 1.0
        and (box[2] - box[0]) * (box[3] - box[1]) >= width * height * 0.80
    )


def _union(parent, left, right):
    a, b = left, right
    while parent[a] != a:
        parent[a] = parent[parent[a]]
        a = parent[a]
    while parent[b] != b:
        parent[b] = parent[parent[b]]
        b = parent[b]
    if a != b:
        parent[b] = a


def _find(parent, index):
    while parent[index] != index:
        parent[index] = parent[parent[index]]
        index = parent[index]
    return index


def cluster_primitives(primitives, width, height, link_gap):
    """Group nearby boxes with a bounded x-sweep; retain every input primitive."""
    require(type(primitives) is list and len(primitives) <= MAX_PRIMITIVES,
            "PDF graphic primitive budget exceeded")
    width = _finite_number(width, "page width")
    height = _finite_number(height, "page height")
    link_gap = _finite_number(link_gap, "link gap")
    require(width > 0 and height > 0, "Positive page dimensions required")
    require(MIN_LINK_GAP <= link_gap <= MAX_LINK_GAP, "Link gap outside configured bounds")

    normalized = []
    seen = set()
    for item in primitives:
        require(type(item) is dict and set(item) == {"id", "kind", "bbox", "source_index"},
                "Exact primitive fields required")
        require(type(item["id"]) is str and item["id"] and item["id"] not in seen,
                "Unique nonempty primitive IDs required")
        seen.add(item["id"])
        require(item["kind"] in ("vector-path", "raster-image"), "Unsupported primitive kind")
        require(type(item["source_index"]) is int and item["source_index"] >= 0,
                "Nonnegative primitive source index required")
        normalized.append({**deepcopy(item), "bbox": _bbox(item["bbox"])})

    parent = list(range(len(normalized)))
    containers = {i for i, item in enumerate(normalized)
                  if _page_container(item["bbox"], width, height)}
    ordered = sorted((i for i in range(len(normalized)) if i not in containers),
                     key=lambda i: (normalized[i]["bbox"][0], normalized[i]["bbox"][1],
                                    normalized[i]["id"]))
    active = []
    pair_checks = 0
    for current in ordered:
        box = normalized[current]["bbox"]
        active = [other for other in active
                  if normalized[other]["bbox"][2] + link_gap >= box[0]]
        for other in active:
            pair_checks += 1
            require(pair_checks <= MAX_PAIR_CHECKS, "PDF graphic pair-check budget exceeded")
            other_box = normalized[other]["bbox"]
            if (_axis_gap(box[0], box[2], other_box[0], other_box[2]) <= link_gap
                    and _axis_gap(box[1], box[3], other_box[1], other_box[3]) <= link_gap):
                _union(parent, current, other)
        active.append(current)

    members = {}
    for index in range(len(normalized)):
        root = index if index in containers else _find(parent, index)
        members.setdefault(root, []).append(index)

    regions = []
    for indices in members.values():
        boxes = [normalized[i]["bbox"] for i in indices]
        region_box = [
            min(box[0] for box in boxes), min(box[1] for box in boxes),
            max(box[2] for box in boxes), max(box[3] for box in boxes),
        ]
        if any(i in containers for i in indices):
            role = "page-spanning-container"
        elif len(indices) == 1:
            role = "single-graphic-primitive"
        else:
            role = "connected-graphic-cluster"
        regions.append({
            "bbox": region_box,
            "member_primitive_ids": sorted(normalized[i]["id"] for i in indices),
            "geometry_role": role,
            "assessment": "candidate-unreviewed",
            "semantic_type": "unknown",
        })
    regions.sort(key=lambda item: (item["bbox"][1], item["bbox"][0],
                                   item["member_primitive_ids"]))
    require(len(regions) <= MAX_REGIONS, "PDF graphic region budget exceeded")
    return regions, pair_checks, normalized


def _native_words(page):
    raw = page.get_text("words")
    require(type(raw) is list and len(raw) <= MAX_NATIVE_WORDS,
            "PDF native word budget exceeded")
    words = []
    identities = set()
    for index, item in enumerate(raw):
        require(type(item) in (tuple, list) and len(item) >= 8,
                "Unexpected PyMuPDF word tuple")
        text = item[4]
        require(type(text) is str and text, "Nonempty native word text required")
        block, line, word = item[5:8]
        require(all(type(v) is int and v >= 0 for v in (block, line, word)),
                "Native word locator required")
        identity = (block, line, word)
        require(identity not in identities, "Duplicate native word locator")
        identities.add(identity)
        words.append({
            "id": f"w{index}",
            "text": text,
            "bbox": _bbox(item[:4]),
            "native_block": block,
            "native_line": line,
            "native_word": word,
        })
    return words


def _line_height(words):
    heights = [word["bbox"][3] - word["bbox"][1] for word in words
               if word["bbox"][3] > word["bbox"][1]]
    if not heights:
        return MIN_LINK_GAP
    return min(MAX_LINK_GAP, max(MIN_LINK_GAP, float(statistics.median(heights))))


def _primitives(page):
    drawings = page.get_drawings()
    require(type(drawings) is list and len(drawings) <= MAX_PRIMITIVES,
            "PDF drawing-path budget exceeded")
    result = []
    for index, drawing in enumerate(drawings):
        rect = drawing.get("rect") if type(drawing) is dict else None
        require(rect is not None and len(rect) == 4, "PyMuPDF drawing bbox unavailable")
        result.append({
            "id": f"v{index}",
            "kind": "vector-path",
            "bbox": _bbox(list(rect)),
            "source_index": index,
        })

    image_info = page.get_image_info(xrefs=True)
    require(type(image_info) is list and len(image_info) <= MAX_PRIMITIVES,
            "PDF image-instance budget exceeded")
    for index, info in enumerate(image_info):
        require(type(info) is dict and "bbox" in info, "PyMuPDF image bbox unavailable")
        result.append({
            "id": f"i{index}",
            "kind": "raster-image",
            "bbox": _bbox(list(info["bbox"])),
            "source_index": index,
        })
    require(len(result) <= MAX_PRIMITIVES, "Combined PDF primitive budget exceeded")
    return result, len(drawings), len(image_info)


def _context_word_ids(region, words, page_width, page_height, link_gap, context_counts):
    box = region["bbox"]
    margin = TEXT_CONTEXT_GAP_MULTIPLIER * link_gap
    expanded = [
        max(0.0, box[0] - margin), max(0.0, box[1] - margin),
        min(page_width, box[2] + margin), min(page_height, box[3] + margin),
    ]
    if expanded[0] >= expanded[2] or expanded[1] >= expanded[3]:
        return []
    linked = []
    for word in words:
        context_counts["context_checks"] += 1
        require(context_counts["context_checks"] <= MAX_CONTEXT_CHECKS,
                "PDF graphic text-context check budget exceeded")
        if (word["bbox"][0] < expanded[2] and word["bbox"][2] > expanded[0]
                and word["bbox"][1] < expanded[3] and word["bbox"][3] > expanded[1]):
            context_counts["context_links"] += 1
            require(context_counts["context_links"] <= MAX_CONTEXT_LINKS,
                    "PDF graphic text-context link budget exceeded")
            linked.append(word["id"])
    return linked


def _validate_report(value):
    eb.configuration_validator(SCHEMA).validate(value)
    page_box = value["page_bbox"]
    require(page_box[0] == 0 and page_box[1] == 0
            and page_box[2] > 0 and page_box[3] > 0,
            "PDF page bbox identity mismatch")
    require(value["page"] <= value["page_count"],
            "Physical page exceeds PDF page count")

    words = value["native_words"]
    word_ids = [word["id"] for word in words]
    require(len(word_ids) == len(set(word_ids))
            and word_ids == [f"w{index}" for index in range(len(words))],
            "Native word identities are not complete and ordered")
    primitives = value["primitives"]
    primitive_ids = [item["id"] for item in primitives]
    require(len(primitive_ids) == len(set(primitive_ids)),
            "PDF graphic primitive identity collision")
    primitive_by_id = {item["id"]: item for item in primitives}
    word_id_set = set(word_ids)

    counts = value["counts"]
    require(counts["vector_paths"] == sum(item["kind"] == "vector-path" for item in primitives)
            and counts["raster_image_instances"] == sum(item["kind"] == "raster-image" for item in primitives)
            and counts["native_words"] == len(words)
            and counts["primitives"] == len(primitives)
            and counts["regions"] == len(value["regions"]),
            "PDF graphic-region counts do not match complete report")
    require(counts["context_links"] == sum(
                len(region["context_word_ids"]) for region in value["regions"])
            and counts["context_links"] <= MAX_CONTEXT_LINKS
            and counts["context_checks"] <= MAX_CONTEXT_CHECKS,
            "PDF graphic text-context counts exceed their report or configured budgets")

    member_ids = []
    for region in value["regions"]:
        current = region["member_primitive_ids"]
        require(all(item_id in primitive_by_id for item_id in current),
                "Graphic region references an unknown primitive")
        member_ids.extend(current)
        boxes = [primitive_by_id[item_id]["bbox"] for item_id in current]
        expected_bbox = [
            min(box[0] for box in boxes), min(box[1] for box in boxes),
            max(box[2] for box in boxes), max(box[3] for box in boxes),
        ]
        require(region["bbox"] == expected_bbox,
                "Graphic region bbox differs from its complete primitive set")
        require(all(word_id in word_id_set for word_id in region["context_word_ids"]),
                "Graphic region references an unknown native word")
        expected_role = (
            "page-spanning-container"
            if any(_page_container(box, page_box[2], page_box[3]) for box in boxes)
            else "single-graphic-primitive" if len(current) == 1
            else "connected-graphic-cluster"
        )
        require(region["geometry_role"] == expected_role,
                "Graphic region role differs from geometry-only rule")
        expected_id = hashlib.sha256(eb.encode({
            "algorithm": ALGORITHM,
            "source_sha256": value["source"]["sha256"],
            "page": value["page"],
            "members": current,
            "bbox": region["bbox"],
        })).hexdigest()[:24]
        require(region["id"] == expected_id,
                "Graphic region identity does not match source geometry")
    require(sorted(member_ids) == sorted(primitive_ids)
            and len(member_ids) == len(set(member_ids)),
            "Each PDF primitive must occur in exactly one region")

    implementation = value["implementation"]
    require(implementation["provider_sha256"] == kb.file_digest(Path(__file__))
            and implementation["schema_sha256"] == kb.file_digest(SCHEMA),
            "PDF graphic-region implementation fingerprint mismatch")

def _build(root, source_record_id, page_number):
    import pymupdf

    kb.checked_id(source_record_id)
    require(type(page_number) is int and 1 <= page_number <= 100_000,
            "Positive physical PDF page number required")
    records = eb.verified_records(root)
    by_id = {record["record_id"]: record for record in records}
    active_ids = {record["record_id"] for record in eb.active_records(records)}
    require(source_record_id in by_id and source_record_id in active_ids,
            "Active datasheet source record required")
    source_record, source_path = eb.load_record(root, source_record_id)
    require(source_record["kind"] == "datasheet" and source_record.get("derived_from") is None,
            "Original datasheet source required")
    raw = limited_bytes(source_path, MAX_SOURCE_BYTES)
    require(raw.startswith(b"%PDF"), "Original PDF source bytes required")

    with pymupdf.open(stream=raw, filetype="pdf") as document:
        require(not document.needs_pass, "Encrypted PDF is unsupported")
        page_count = len(document)
        require(1 <= page_count <= 100_000, "PDF page-count budget exceeded")
        require(page_number <= len(document), "Physical page number outside PDF")
        page = document[page_number - 1]
        require(page.rotation == 0, "Rotated PDF pages are unsupported")
        page_width, page_height = float(page.rect.width), float(page.rect.height)
        require(math.isfinite(page_width) and math.isfinite(page_height)
                and page_width > 0 and page_height > 0, "Positive PDF page rectangle required")

        words = _native_words(page)
        link_gap = _line_height(words)
        primitives, vector_count, image_count = _primitives(page)
        regions, pair_checks, primitives = cluster_primitives(
            primitives, page_width, page_height, link_gap)
        context_counts = {"context_checks": 0, "context_links": 0}
        for region in regions:
            region["id"] = hashlib.sha256(eb.encode({
                "algorithm": ALGORITHM,
                "source_sha256": source_record["sha256"],
                "page": page_number,
                "members": region["member_primitive_ids"],
                "bbox": region["bbox"],
            })).hexdigest()[:24]
            region["context_word_ids"] = _context_word_ids(
                region, words, page_width, page_height, link_gap, context_counts)

    value = {
        "schema_version": 1,
        "kind": "pdf-graphic-region-candidates",
        "algorithm": ALGORITHM,
        "source": {
            "record_id": source_record_id,
            "sha256": source_record["sha256"],
            "byte_length": source_record["byte_length"],
            "source_uri": source_record["source_uri"],
            "license": source_record["license"],
            "status": source_record["status"],
        },
        "page": page_number,
        "page_count": page_count,
        "page_bbox": [0.0, 0.0, page_width, page_height],
        "coordinates": "PDF points; unrotated page; top-left origin; physical page is 1-based",
        "producer": {
            "pymupdf_version": pymupdf.VersionBind,
            "link_gap_pdf_points": link_gap,
            "link_gap_basis": "median native PDF word height, clamped to 1..16 points",
            "context_margin_pdf_points": TEXT_CONTEXT_GAP_MULTIPLIER * link_gap,
        },
        "native_words": words,
        "primitives": primitives,
        "regions": regions,
        "counts": {
            "vector_paths": vector_count,
            "raster_image_instances": image_count,
            "native_words": len(words),
            "primitives": len(primitives),
            "pair_checks": pair_checks,
            "regions": len(regions),
            **context_counts,
        },
        "assessment": "candidate-unreviewed",
        "semantic_type": "unknown",
        "pin_identity": "not-proven",
        "topology": "not-extracted",
        "design_use": "not-authorized",
        "implementation": {
            "provider_sha256": kb.file_digest(Path(__file__)),
            "schema_sha256": kb.file_digest(SCHEMA),
        },
        "limitations": list(LIMITS),
    }
    _validate_report(value)
    require(len(eb.encode(value)) <= MAX_REPORT_BYTES, "PDF graphic-region report byte budget exceeded")
    return value


def propose(root, source_record_id, page_number):
    root = d_path(root)
    with eb.verification_scope(root):
        return deepcopy(_build(root, source_record_id, page_number))


def temporary_root():
    paths = []
    for variable in ("TEMP", "TMP", "TMPDIR"):
        require(os.environ.get(variable), "Load scripts/project-env.ps1 before archiving")
        path = d_path(os.environ[variable])
        require(path.is_dir(), "Existing D-drive temporary directory required")
        paths.append(path)
    if tempfile.tempdir is not None:
        d_path(tempfile.tempdir)
    return paths[0]


def derive(root, source_record_id, page_number):
    root = d_path(root)
    eb.require_write_scope(root)
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            value = _build(root, source_record_id, page_number)
        with tempfile.TemporaryDirectory(dir=temporary_root()) as temporary:
            folder = d_path(temporary)
            report_path = folder / "pdf-graphic-region-candidates.json"
            report_path.write_bytes(eb.encode(value))
            record_id = kb._add(
                root,
                report_path,
                f"run://pdf-graphic-regions-v1/{eb.identity(value)}/{value['source']['record_id']}",
                kind="pipeline-run",
                derived_from=value["source"]["record_id"],
                license=value["source"]["license"],
                metadata={"role": ROLE},
            )
    return {
        "record_id": record_id,
        "source_record_id": value["source"]["record_id"],
        "page": value["page"],
        "counts": deepcopy(value["counts"]),
        "assessment": value["assessment"],
        "design_use": value["design_use"],
        "indexes": "rebuild-required",
    }

def resolve(root, record_id):
    root = d_path(root)
    kb.checked_id(record_id)
    with eb.verification_scope(root):
        records = eb.verified_records(root)
        by_id = {record["record_id"]: record for record in records}
        active_ids = {record["record_id"] for record in eb.active_records(records)}
        require(record_id in by_id and record_id in active_ids, "Active graphic-region record required")
        record, path = eb.load_record(root, record_id)
        require(record["kind"] == "pipeline-run" and record["status"] == "unverified"
                and record.get("metadata") == {"role": ROLE},
                "Wrong PDF graphic-region record role")
        value = kb.read_json_from_bytes(limited_bytes(path, MAX_REPORT_BYTES))
        _validate_report(value)
        source_id = value["source"]["record_id"]
        require(record.get("derived_from") == source_id, "PDF graphic-region parent mismatch")
        source_record, _ = eb.load_record(root, source_id)
        require(record["license"] == source_record["license"] == value["source"]["license"],
                "PDF graphic-region license propagation mismatch")
        expected = _build(root, source_id, value["page"])
        require(eb.encode(value) == eb.encode(expected),
                "PDF graphic-region report differs from full current source replay")
        return deepcopy(expected)


def export_report(root, record_id, output_path):
    root, output_path = d_path(root), d_path(output_path)
    require(not output_path.is_relative_to(root), "Report output must stay outside the evidence store")
    require(not output_path.exists(), "Report output must be a new file")
    value = resolve(root, record_id)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("xb") as stream:
        stream.write(eb.encode(value))
    return {"record_id": record_id, "output": str(output_path), "counts": value["counts"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    commands = parser.add_subparsers(dest="command", required=True)
    add = commands.add_parser("derive")
    add.add_argument("--source", required=True)
    add.add_argument("--page", required=True, type=int)
    resolve_command = commands.add_parser("resolve")
    resolve_command.add_argument("--record", required=True)
    resolve_command.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        root = d_path(args.root)
        if args.command == "derive":
            result = derive(root, args.source, args.page)
            print(json.dumps({"ok": True, **result}, ensure_ascii=False))
        else:
            result = export_report(root, args.record, args.out)
            print(json.dumps({"ok": True, **result}, ensure_ascii=False))
        return 0
    except (ValidationError, ValueError, OSError, KeyError, TypeError, RuntimeError, RecursionError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
