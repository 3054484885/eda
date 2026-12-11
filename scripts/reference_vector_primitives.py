"""Source-bound extraction of native PDF vector drawing commands.

This preserves parser observations for later topology research. It does not
classify symbols, infer electrical connections, or authorize EDA design use.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
import math
import os
from pathlib import Path
import tempfile

from jsonschema.exceptions import ValidationError
import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "knowledge/schemas/reference-vector-primitives-v1.schema.json"
ROLE = "reference-vector-primitives-v1"
ALGORITHM = "pymupdf-native-drawing-command-preservation-v1"
MAX_SOURCE_BYTES = 32 * 1024 * 1024
MAX_REPORT_BYTES = 32 * 1024 * 1024
MAX_PAGES = 100_000
MAX_PATHS = 16_384
MAX_ITEMS = 262_144
MAX_ITEMS_PER_PATH = 16_384
MAX_COORDINATE = 1_000_000
MAX_COLOR_COMPONENTS = 4

LIMITATIONS = [
    "Native drawing commands are preserved as parser observations; no semantic or electrical interpretation is performed.",
    "Coordinates are unrotated PDF points with top-left origin; page rotation is refused.",
    "The PyMuPDF parser runs in-process; post-return budgets do not provide OS-level CPU or memory isolation.",
    "Parser behavior is version-bound; replay with a different source, schema, implementation or PyMuPDF version is rejected.",
    "Preserved clip/group paths expose hierarchy but this report does not compute final painted visibility or resolve optional-content visibility.",
]


def _number(value, label):
    require(type(value) in (int, float) and math.isfinite(value), f"Finite {label} required")
    require(abs(value) <= MAX_COORDINATE, f"{label} outside coordinate budget")
    return float(value)


def _point(value):
    if type(value) in (tuple, list):
        require(len(value) == 2, "Two-coordinate point required")
        x, y = value
    else:
        require(hasattr(value, "x") and hasattr(value, "y"), "Two-coordinate point required")
        x, y = value.x, value.y
    return [_number(x, "point coordinate"), _number(y, "point coordinate")]


def _bbox(value):
    require(type(value) in (tuple, list) and len(value) == 4, "Four-coordinate rectangle required")
    x0, y0, x1, y1 = [_number(item, "rectangle coordinate") for item in value]
    require(x0 <= x1 and y0 <= y1, "Ordered rectangle required")
    return [x0, y0, x1, y1]


def _color(value, label):
    if value is None:
        return None
    require(type(value) in (tuple, list) and 1 <= len(value) <= MAX_COLOR_COMPONENTS,
            f"{label} component list required")
    result = [_number(item, f"{label} component") for item in value]
    require(all(0.0 <= item <= 1.0 for item in result), f"{label} component outside 0..1")
    return result


def _rect_like(value):
    if type(value) in (tuple, list):
        return _bbox(value)
    coords = getattr(value, "irect", None)
    if coords is not None:
        return _bbox(tuple(value))
    return _bbox(tuple(value))


def _quad(value):
    # PyMuPDF Quad order is named rather than inferred from winding.
    names = ("ul", "ur", "ll", "lr")
    require(all(hasattr(value, name) for name in names), "PyMuPDF quad fields unavailable")
    return {name: _point(getattr(value, name)) for name in names}


def _item(item):
    require(type(item) in (tuple, list) and item and type(item[0]) is str,
            "Unexpected PyMuPDF drawing command")
    command = item[0]
    if command == "l":
        require(len(item) == 3, "Line drawing command shape mismatch")
        return {"command": "line", "points": [_point(item[1]), _point(item[2])],
                "rect": None, "orientation": None, "quad": None}
    if command == "c":
        require(len(item) == 5, "Cubic drawing command shape mismatch")
        return {"command": "cubic-bezier", "points": [_point(point) for point in item[1:]],
                "rect": None, "orientation": None, "quad": None}
    if command == "re":
        require(len(item) == 3 and type(item[2]) is int and item[2] in (-1, 1),
                "Rectangle drawing command shape mismatch")
        return {"command": "rectangle", "points": [], "rect": _rect_like(item[1]),
                "orientation": item[2], "quad": None}
    if command == "qu":
        require(len(item) == 2, "Quad drawing command shape mismatch")
        return {"command": "quad", "points": [], "rect": None,
                "orientation": None, "quad": _quad(item[1])}
    raise ValueError(f"Unsupported PyMuPDF drawing command: {command!r}")


def _nullable_number(value, label, *, minimum=None, maximum=None):
    if value is None:
        return None
    number = _number(value, label)
    if minimum is not None:
        require(number >= minimum, f"{label} below bound")
    if maximum is not None:
        require(number <= maximum, f"{label} above bound")
    return number


def _nullable_bool(value, label):
    require(value is None or type(value) is bool, f"{label} must be boolean or null")
    return value


def _drawing(path, path_index, item_total):
    require(type(path) is dict, "PyMuPDF path object required")
    kind = path.get("type")
    require(kind in ("f", "s", "fs", "clip", "group"), "Unsupported PyMuPDF path type")
    raw_items = path.get("items", [])
    require(type(raw_items) is list and len(raw_items) <= MAX_ITEMS_PER_PATH,
            "Vector items per path budget exceeded")
    item_total[0] += len(raw_items)
    require(item_total[0] <= MAX_ITEMS, "Vector drawing item budget exceeded")
    items = [_item(item) for item in raw_items]

    rect = path.get("rect")
    bbox = None if rect is None else _rect_like(rect)
    scissor = path.get("scissor")
    scissor_bbox = None if scissor is None else _rect_like(scissor)
    level = path.get("level")
    require(level is None or (type(level) is int and 0 <= level <= 1024),
            "Drawing hierarchy level outside bounds")
    layer = path.get("layer")
    require(layer is None or (type(layer) is str and len(layer) <= 4096),
            "Drawing optional-content layer invalid")
    cap = path.get("lineCap")
    if cap is not None:
        require(type(cap) in (tuple, list) and len(cap) == 3
                and all(type(item) is int and 0 <= item <= 2 for item in cap),
                "Drawing line cap invalid")
        cap = list(cap)
    join = path.get("lineJoin")
    if join is not None:
        join = _nullable_number(join, "line join", minimum=0, maximum=2)
    dashes = path.get("dashes")
    require(dashes is None or (type(dashes) is str and len(dashes) <= 4096),
            "Drawing dash specification invalid")
    blendmode = path.get("blendmode")
    require(blendmode is None or (type(blendmode) is str and len(blendmode) <= 256),
            "Drawing blend mode invalid")
    seqno = path.get("seqno")
    require(seqno is None or (type(seqno) is int and 0 <= seqno <= 10_000_000),
            "Drawing sequence number invalid")

    return {
        "id": f"p{path_index}",
        "source_index": path_index,
        "type": kind,
        "bbox": bbox,
        "items": items,
        "style": {
            "stroke_color": _color(path.get("color"), "Stroke color"),
            "fill_color": _color(path.get("fill"), "Fill color"),
            "stroke_opacity": _nullable_number(path.get("stroke_opacity"), "Stroke opacity", minimum=0, maximum=1),
            "fill_opacity": _nullable_number(path.get("fill_opacity"), "Fill opacity", minimum=0, maximum=1),
            "width": _nullable_number(path.get("width"), "Line width", minimum=0, maximum=MAX_COORDINATE),
            "line_cap": cap,
            "line_join": join,
            "dashes": dashes,
            "close_path": _nullable_bool(path.get("closePath"), "closePath"),
            "even_odd": _nullable_bool(path.get("even_odd"), "even_odd"),
        },
        "hierarchy": {
            "level": level,
            "layer": layer,
            "scissor_bbox": scissor_bbox,
            "isolated": _nullable_bool(path.get("isolated"), "isolated"),
            "knockout": _nullable_bool(path.get("knockout"), "knockout"),
            "blend_mode": blendmode,
            "group_opacity": _nullable_number(path.get("opacity"), "Group opacity", minimum=0, maximum=1),
        },
        "command_sequence": seqno,
    }


def _extract(page):
    drawings = page.get_drawings(extended=True)
    require(type(drawings) is list and len(drawings) <= MAX_PATHS,
            "Vector path budget exceeded")
    item_total = [0]
    paths = [_drawing(item, index, item_total) for index, item in enumerate(drawings)]
    return paths, item_total[0]


def _validate(value):
    eb.configuration_validator(SCHEMA).validate(value)
    require(value["page"] <= value["page_count"], "Physical page exceeds source page count")
    paths = value["paths"]
    require([path["id"] for path in paths] == [f"p{index}" for index in range(len(paths))],
            "Path identities are not complete and ordered")
    require(value["counts"]["paths"] == len(paths)
            and value["counts"]["items"] == sum(len(path["items"]) for path in paths)
            and value["counts"]["clips"] == sum(path["type"] == "clip" for path in paths)
            and value["counts"]["groups"] == sum(path["type"] == "group" for path in paths)
            and value["counts"]["drawing_paths"] == sum(path["type"] in ("f", "s", "fs") for path in paths),
            "Vector primitive counts mismatch")
    implementation = value["implementation"]
    require(implementation["provider_sha256"] == kb.file_digest(Path(__file__))
            and implementation["schema_sha256"] == kb.file_digest(SCHEMA),
            "Vector primitive implementation fingerprint mismatch")


def _build(root, source_record_id, page_number, *, require_active=True):
    import pymupdf

    kb.checked_id(source_record_id)
    require(type(page_number) is int and 1 <= page_number <= MAX_PAGES,
            "Positive physical PDF page number required")
    records = eb.verified_records(root)
    by_id = {record["record_id"]: record for record in records}
    active_ids = {record["record_id"] for record in eb.active_records(records)}
    require(source_record_id in by_id and (not require_active or source_record_id in active_ids),
            "Active datasheet source record required")
    source_record, source_path = eb.load_record(root, source_record_id)
    require(source_record["kind"] == "datasheet" and source_record.get("derived_from") is None,
            "Original datasheet source required")
    raw = limited_bytes(source_path, MAX_SOURCE_BYTES)
    require(raw.startswith(b"%PDF"), "Original PDF source bytes required")
    with pymupdf.open(stream=raw, filetype="pdf") as document:
        require(not document.needs_pass, "Encrypted PDF is unsupported")
        page_count = len(document)
        require(1 <= page_count <= MAX_PAGES and page_number <= page_count,
                "PDF page-count or page-number budget exceeded")
        page = document[page_number - 1]
        require(page.rotation == 0, "Rotated PDF pages are unsupported")
        width, height = float(page.rect.width), float(page.rect.height)
        require(math.isfinite(width) and math.isfinite(height) and 0 < width <= MAX_COORDINATE
                and 0 < height <= MAX_COORDINATE, "Page dimensions outside bounds")
        paths, item_count = _extract(page)
        version = pymupdf.VersionBind

    value = {
        "schema_version": 1,
        "kind": ROLE,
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
        "page_bbox": [0.0, 0.0, width, height],
        "coordinates": "PDF points; unrotated page; top-left origin; physical page is 1-based",
        "producer": {"pymupdf_version": version, "extended_drawings": True},
        "paths": paths,
        "counts": {"paths": len(paths), "items": item_count,
                   "clips": sum(path["type"] == "clip" for path in paths),
                   "groups": sum(path["type"] == "group" for path in paths),
                   "drawing_paths": sum(path["type"] in ("f", "s", "fs") for path in paths)},
        "states": {"assessment": "candidate-unreviewed", "semantic_type": "unknown",
                   "electrical_connection": "unknown", "topology": "not-extracted",
                   "design_use": "not-authorized"},
        "implementation": {"provider_sha256": kb.file_digest(Path(__file__)),
                           "schema_sha256": kb.file_digest(SCHEMA)},
        "limitations": list(LIMITATIONS),
    }
    _validate(value)
    require(len(eb.encode(value)) <= MAX_REPORT_BYTES, "Vector primitive report byte budget exceeded")
    return value


def _temporary_root():
    for name in ("TEMP", "TMP", "TMPDIR"):
        value = os.environ.get(name)
        require(value, "Load scripts/project-env.ps1 before archiving")
        path = d_path(value)
        require(path.is_dir(), "Existing D-drive temporary directory required")
    if tempfile.tempdir is not None:
        d_path(tempfile.tempdir)
    return d_path(os.environ["TEMP"])


def propose(root, source_record_id, page_number, *, require_active=True):
    root = d_path(root)
    with eb.verification_scope(root):
        return deepcopy(_build(root, source_record_id, page_number, require_active=require_active))


def derive(root, source_record_id, page_number):
    root = d_path(root)
    eb.require_write_scope(root)
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            value = _build(root, source_record_id, page_number)
        with tempfile.TemporaryDirectory(dir=_temporary_root()) as temporary:
            report_path = d_path(Path(temporary) / f"{ROLE}.json")
            report_path.write_bytes(eb.encode(value))
            record_id = kb._add(root, report_path,
                f"run://{ROLE}/{eb.identity(value)}/{source_record_id}",
                kind="pipeline-run", derived_from=source_record_id,
                license=value["source"]["license"], metadata={"role": ROLE})
    return {"record_id": record_id, "source_record_id": source_record_id,
            "page": page_number, "counts": deepcopy(value["counts"]),
            "assessment": value["states"]["assessment"],
            "design_use": value["states"]["design_use"], "indexes": "rebuild-required"}


def resolve(root, record_id, *, require_active=True):
    root = d_path(root)
    kb.checked_id(record_id)
    with eb.verification_scope(root):
        records = eb.verified_records(root)
        by_id = {record["record_id"]: record for record in records}
        active_ids = {record["record_id"] for record in eb.active_records(records)}
        require(record_id in by_id and (not require_active or record_id in active_ids),
                "Active vector primitive record required")
        record, path = eb.load_record(root, record_id)
        require(record["kind"] == "pipeline-run" and record.get("metadata") == {"role": ROLE},
                "Wrong vector primitive record role")
        value = kb.read_json_from_bytes(limited_bytes(path, MAX_REPORT_BYTES))
        _validate(value)
        source_id = value["source"]["record_id"]
        require(record.get("derived_from") == source_id, "Vector primitive parent mismatch")
        source_record, _ = eb.load_record(root, source_id)
        require(record["license"] == source_record["license"] == value["source"]["license"],
                "Vector primitive license propagation mismatch")
        expected = _build(root, source_id, value["page"], require_active=require_active)
        require(eb.encode(value) == eb.encode(expected),
                "Vector primitive report differs from current source/implementation replay")
        return deepcopy(expected)


def export_report(root, record_id, output_path):
    root, output_path = d_path(root), d_path(output_path)
    require(not output_path.is_relative_to(root), "Report output must be outside the evidence store")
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
        if args.command == "derive":
            result = derive(args.root, args.source, args.page)
            print(json.dumps({"ok": True, **result}, ensure_ascii=False))
        else:
            result = export_report(args.root, args.record, args.out)
            print(json.dumps({"ok": True, **result}, ensure_ascii=False))
        return 0
    except (ValidationError, ValueError, OSError, KeyError, TypeError, RuntimeError, RecursionError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
