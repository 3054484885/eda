"""Derive geometric line-intersection candidates from native PDF vectors.

The report preserves geometric observations only. It never identifies wires,
junction markers, electrical connectivity, nets, symbols, or EDA coordinates.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
from fractions import Fraction
import json
import math
from pathlib import Path
import tempfile

from jsonschema.exceptions import ValidationError

import evidence_base as eb
import kb
import library_page_store as common
import reference_vector_primitives as primitives
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "knowledge/schemas/reference-vector-relations-v1.schema.json"
ROLE = "reference-vector-relations-v1"
METHOD = "native-stroked-line-segment-intersections-decimal-exact-v1"
MAX_REPORT_BYTES = 32 * 1024 * 1024
MAX_LINE_SEGMENTS = 65_536
MAX_BROADPHASE_PAIRS = 2_000_000
MAX_SWEEP_COMPARISONS = 2_000_000
MAX_RELATIONS = 131_072


def _temporary_root():
    path = ROOT / ".runtime" / "temporary"
    path.mkdir(parents=True, exist_ok=True)
    return path

LIMITATIONS = [
    "A line command is only a PDF geometry observation; it is not classified as a wire.",
    "Only line commands in stroked or fill-and-stroke drawing paths enter pair analysis.",
    "Curves, rectangles, quads, fill-only paths, clipping, groups, visibility, stroke width, gaps and near contacts are not resolved.",
    "Intersection arithmetic treats the captured JSON decimal coordinates as exact; this is not a physical clearance or snapping tolerance.",
    "A missing relation means this method did not emit a centerline intersection; it does not prove an open circuit or absence of a connection.",
    "All relations remain geometric candidates; no symbols, pins, junction marks, nets, topology or design authorization are produced.",
]


def _q(value):
    require(type(value) in (int, float), "Finite coordinate number required")
    try:
        finite = math.isfinite(value)
    except OverflowError:
        finite = False
    require(finite, "Finite coordinate number required")
    return Fraction(str(value))


def _cross(a, b):
    return a[0] * b[1] - a[1] * b[0]


def _sub(a, b):
    return a[0] - b[0], a[1] - b[1]


def _add_scaled(a, v, scale):
    return a[0] + v[0] * scale, a[1] + v[1] * scale


def _point_json(point):
    return [float(point[0]), float(point[1])]


def _point_exact(point):
    return [[str(value.numerator), str(value.denominator)] for value in point]


def _on_segment(point, segment):
    a, b = segment
    return (_cross(_sub(point, a), _sub(b, a)) == 0
            and min(a[0], b[0]) <= point[0] <= max(a[0], b[0])
            and min(a[1], b[1]) <= point[1] <= max(a[1], b[1]))


def _intersection(a, b):
    """Return an exact-decimal centerline relation, or None if disjoint."""
    p, p2 = a
    q, q2 = b
    r, s = _sub(p2, p), _sub(q2, q)
    r_zero = r == (0, 0)
    s_zero = s == (0, 0)

    if r_zero and s_zero:
        return {"kind": "coincident-degenerate-points", "point": _point_json(p), "point_exact": _point_exact(p), "overlap": None, "overlap_exact": None} if p == q else None
    if r_zero:
        return {"kind": "degenerate-point-on-segment", "point": _point_json(p), "point_exact": _point_exact(p), "overlap": None, "overlap_exact": None} if _on_segment(p, b) else None
    if s_zero:
        return {"kind": "degenerate-point-on-segment", "point": _point_json(q), "point_exact": _point_exact(q), "overlap": None, "overlap_exact": None} if _on_segment(q, a) else None

    qmp = _sub(q, p)
    rxs = _cross(r, s)
    qmpxr = _cross(qmp, r)
    if rxs == 0:
        if qmpxr != 0:
            return None
        use_x = abs(r[0]) >= abs(r[1])
        axis = 0 if use_x else 1
        denom = r[axis]
        t0 = (q[axis] - p[axis]) / denom
        t1 = (q2[axis] - p[axis]) / denom
        low, high = max(Fraction(0), min(t0, t1)), min(Fraction(1), max(t0, t1))
        if low > high:
            return None
        first, last = _add_scaled(p, r, low), _add_scaled(p, r, high)
        if low == high:
            a_end = low in (0, 1)
            b_end = first in (q, q2)
            kind = "collinear-endpoint-touch" if a_end and b_end else "collinear-endpoint-interior-touch"
            return {"kind": kind, "point": _point_json(first), "point_exact": _point_exact(first), "overlap": None, "overlap_exact": None}
        return {"kind": "collinear-overlap", "point": None,
                "point_exact": None, "overlap": [_point_json(first), _point_json(last)],
                "overlap_exact": [_point_exact(first), _point_exact(last)]}

    t = _cross(qmp, s) / rxs
    u = _cross(qmp, r) / rxs
    if not (0 <= t <= 1 and 0 <= u <= 1):
        return None
    point = _add_scaled(p, r, t)
    a_end, b_end = t in (0, 1), u in (0, 1)
    if a_end and b_end:
        kind = "endpoint-endpoint-intersection"
    elif a_end or b_end:
        kind = "endpoint-interior-intersection"
    else:
        kind = "interior-interior-crossing"
    return {"kind": kind, "point": _point_json(point), "point_exact": _point_exact(point),
            "overlap": None, "overlap_exact": None}


def _bbox(segment):
    (x0, y0), (x1, y1) = segment
    return min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)


def _public_segment(segment):
    return {key: ([float(value) for value in segment[key]] if key == "bbox" else segment[key])
            for key in ("id", "path_id", "item_index", "path_type", "command_sequence",
                        "stroke_width", "points", "bbox")}


def _collect_segments(report):
    paths = report["paths"]
    require(len(paths) <= primitives.MAX_PATHS, "Vector path budget exceeded")
    segments = []
    counts = {"paths": 0, "items": 0, "line_commands": 0,
              "included_line_commands": 0, "excluded_by_path_type": 0,
              "non_line_commands": 0}
    for path in paths:
        counts["paths"] += 1
        counts["items"] += len(path["items"])
        include = path["type"] in ("s", "fs")
        for item_index, item in enumerate(path["items"]):
            if item["command"] != "line":
                counts["non_line_commands"] += 1
                continue
            counts["line_commands"] += 1
            if not include:
                counts["excluded_by_path_type"] += 1
                continue
            counts["included_line_commands"] += 1
            require(len(segments) < MAX_LINE_SEGMENTS, "Line primitive budget exceeded")
            points = item["points"]
            segment = ((_q(points[0][0]), _q(points[0][1])),
                       (_q(points[1][0]), _q(points[1][1])))
            segments.append({
                "id": f"{path['id']}-i{item_index}",
                "path_id": path["id"],
                "item_index": item_index,
                "path_type": path["type"],
                "command_sequence": path["command_sequence"],
                "stroke_width": path["style"]["width"],
                "points": [_point_json(segment[0]), _point_json(segment[1])],
                "exact": segment,
                "bbox": _bbox(segment),
            })
    return segments, counts


def _discover(report):
    segments, counts = _collect_segments(report)
    ordered = sorted(segments, key=lambda s: (s["bbox"][0], s["bbox"][1], s["id"]))
    active = []
    relations = []
    broadphase = 0
    sweep_comparisons = 0
    for current in ordered:
        x0, y0, x1, y1 = current["bbox"]
        retained = []
        for entry in active:
            sweep_comparisons += 1
            require(sweep_comparisons <= MAX_SWEEP_COMPARISONS,
                    "Vector relation sweep comparison budget exceeded")
            if entry[0] >= x0:
                retained.append(entry)
        active = retained
        for _, _, _, other in active:
            sweep_comparisons += 1
            require(sweep_comparisons <= MAX_SWEEP_COMPARISONS,
                    "Vector relation sweep comparison budget exceeded")
            ox0, oy0, ox1, oy1 = other["bbox"]
            if oy0 > y1 or y0 > oy1:
                continue
            broadphase += 1
            require(broadphase <= MAX_BROADPHASE_PAIRS, "Vector relation broadphase budget exceeded")
            relation = _intersection(current["exact"], other["exact"])
            if relation is None:
                continue
            require(len(relations) < MAX_RELATIONS, "Vector relation output budget exceeded")
            first, second = sorted((current, other), key=lambda s: (s["path_id"], s["item_index"]))
            relations.append({
                "id": f"r{len(relations)}",
                "primitive_ids": [first["id"], second["id"]],
                "path_ids": [first["path_id"], second["path_id"]],
                "item_indices": [first["item_index"], second["item_index"]],
                "geometry_kind": relation["kind"],
                "point_pdf": relation["point"],
                "point_exact": relation["point_exact"],
                "overlap_pdf": relation["overlap"],
                "overlap_exact": relation["overlap_exact"],
                "electrical_connection": "unknown",
                "junction_marker_state": "not-assessed",
            })
        active.append((x1, y0, y1, current))
    relations.sort(key=lambda r: (r["primitive_ids"], r["geometry_kind"], r["point_pdf"] or []))
    for index, relation in enumerate(relations):
        relation["id"] = f"r{index}"
    return [_public_segment(segment) for segment in segments], relations, counts, broadphase, sweep_comparisons


def propose(vector_report):
    """Pure candidate producer for already validated R142 report contents."""
    segments, relations, counts, broadphase, sweep_comparisons = _discover(vector_report)
    return {
        "schema_version": 1,
        "kind": ROLE,
        "method": METHOD,
        "assessment": "candidate-unreviewed",
        "source": deepcopy(vector_report["source"]),
        "vector_record_identity": eb.identity(vector_report),
        "page": vector_report["page"],
        "page_bbox": deepcopy(vector_report["page_bbox"]),
        "coordinates": vector_report["coordinates"],
        "producer": {"provider": "python-fractions", "version": "stdlib", "arithmetic": "exact-decimal-rational"},
        "line_segments": segments,
        "relations": relations,
        "counts": {**counts, "broadphase_pairs": broadphase,
                   "sweep_comparisons": sweep_comparisons, "relations": len(relations)},
        "states": {"semantic_type": "unknown", "electrical_connection": "unknown",
                   "topology": "not-extracted", "design_use": "not-authorized"},
        "implementation": {"provider_sha256": kb.file_digest(Path(__file__)),
                           "schema_sha256": kb.file_digest(SCHEMA)},
        "limitations": list(LIMITATIONS),
    }


def _validate(value, vector_report):
    eb.configuration_validator(SCHEMA).validate(value)
    require(value["page"] == vector_report["page"]
            and value["source"] == vector_report["source"]
            and value["vector_record_identity"] == eb.identity(vector_report),
            "Vector relation source identity mismatch")
    segments, relations, counts, broadphase, sweep_comparisons = _discover(vector_report)
    require(value["line_segments"] == segments and value["relations"] == relations
            and value["counts"] == {**counts, "broadphase_pairs": broadphase,
                                     "sweep_comparisons": sweep_comparisons,
                                     "relations": len(relations)},
            "Vector relation observations differ from deterministic reconstruction")
    require(value["implementation"]["provider_sha256"] == kb.file_digest(Path(__file__))
            and value["implementation"]["schema_sha256"] == kb.file_digest(SCHEMA),
            "Vector relation implementation fingerprint mismatch")


def derive(root, vector_record_id):
    root = d_path(root)
    eb.require_write_scope(root)
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            vector_report = primitives.resolve(root, vector_record_id)
            value = propose(vector_report)
            value["vector_record_id"] = vector_record_id
            _validate(value, vector_report)
            require(len(eb.encode(value)) <= MAX_REPORT_BYTES, "Vector relation report byte budget exceeded")
        parent_record, _ = eb.load_record(root, vector_record_id)
        with tempfile.TemporaryDirectory(dir=_temporary_root()) as temporary:
            report_path = d_path(Path(temporary) / f"{ROLE}.json")
            report_path.write_bytes(eb.encode(value))
            record_id = kb._add(root, report_path,
                f"run://{ROLE}/{eb.identity(value)}/{vector_record_id}",
                kind="pipeline-run", derived_from=vector_record_id,
                license=parent_record["license"], metadata={"role": ROLE})
    return {"record_id": record_id, "vector_record_id": vector_record_id,
            "counts": deepcopy(value["counts"]), "topology": "not-extracted",
            "design_use": "not-authorized", "indexes": "rebuild-required",
            "license": parent_record["license"]}


def resolve(root, record_id, *, require_active=True):
    root = d_path(root)
    kb.checked_id(record_id)
    with eb.verification_scope(root):
        records = eb.verified_records(root)
        by_id = {item["record_id"]: item for item in records}
        active_ids = {item["record_id"] for item in eb.active_records(records)}
        require(record_id in by_id and (not require_active or record_id in active_ids),
                "Active vector relation record required")
        record, path = eb.load_record(root, record_id)
        require(record["kind"] == "pipeline-run" and record.get("metadata") == {"role": ROLE},
                "Wrong vector relation record role")
        value = common.parse_json(limited_bytes(path, MAX_REPORT_BYTES), MAX_REPORT_BYTES)
        vector_id = value.get("vector_record_id")
        require(record.get("derived_from") == vector_id, "Vector relation parent mismatch")
        vector_report = primitives.resolve(root, vector_id, require_active=require_active)
        _validate(value, vector_report)
        parent, _ = eb.load_record(root, vector_id)
        require(record["license"] == parent["license"] == vector_report["source"]["license"],
                "Vector relation license propagation mismatch")
        expected = propose(vector_report)
        expected["vector_record_id"] = vector_id
        _validate(expected, vector_report)
        require(eb.encode(value) == eb.encode(expected), "Vector relation replay differs")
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
    derive_parser = commands.add_parser("derive")
    derive_parser.add_argument("--vectors", required=True)
    resolve_parser = commands.add_parser("resolve")
    resolve_parser.add_argument("--record", required=True)
    resolve_parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        if args.command == "derive":
            result = derive(args.root, args.vectors)
            print(json.dumps({"ok": True, **result}, ensure_ascii=False))
        else:
            result = export_report(args.root, args.record, args.out)
            print(json.dumps({"ok": True, **result}, ensure_ascii=False))
        return 0
    except (ValidationError, ValueError, OSError, KeyError, TypeError, RuntimeError, RecursionError, OverflowError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
