"""Discover geometric number/name candidates in a complete OCR page.

This is a candidate generator. It does not identify a package, pinout figure,
or electrical meaning. Mutual nearest-neighbour geometry must be validated by
source evidence and is never design authorization.
"""
from __future__ import annotations

from copy import deepcopy
from collections import Counter
import math
import re
from pathlib import Path

import evidence_base as eb
import kb
from verify_jlceda_probe import require

ALGORITHM = "ocr-number-name-mutual-nearest-v1"
ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "knowledge/schemas/ocr-pin-pairing-v1.schema.json"
MAX_WORDS = 20_000
MAX_NUMBERS = 512
MAX_EDGES = 8_192
MAX_RETAINED_PER_NUMBER = 16
NUMBER = re.compile(r"[0-9]{1,3}")
NAME = re.compile(r"[A-Z][A-Z0-9/_+#.-]{0,15}")


def discover(items: list[dict]) -> dict:
    """Return bounded mutual-nearest number/name candidates with original IDs."""
    require(isinstance(items, list) and len(items) <= MAX_WORDS,
            "OCR word budget exceeded for spatial pin pairing")
    numeric = []
    names = []
    seen_ids = set()
    for item in items:
        text = item.get("text")
        box = item.get("bbox")
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id or item_id in seen_ids:
            raise ValueError("OCR item IDs must be unique nonempty strings")
        seen_ids.add(item_id)
        if not isinstance(text, str) or not text or not isinstance(box, list) or len(box) != 4:
            raise ValueError("OCR item text and bounding box required")
        x0, y0, x1, y1 = box
        if (any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v)
                for v in box) or x1 <= x0 or y1 <= y0):
            raise ValueError("OCR item bounding box must be finite and nonempty")
        row = dict(id=item_id, text=text, bbox=deepcopy(box),
                   cx=(x0 + x1) / 2, cy=(y0 + y1) / 2, height=y1 - y0)
        if NUMBER.fullmatch(text):
            numeric.append(row)
        elif NAME.fullmatch(text):
            names.append(row)
    require(len(numeric) <= MAX_NUMBERS, "OCR numeric token budget exceeded")

    # Scale-relative, symmetric reading geometry. Keep every bounded edge for
    # review; selection below only marks a unique mutual nearest neighbour.
    by_number = {}
    by_name = {}
    edge_count = 0
    for number in numeric:
        edges = []
        for name in names:
            scale = max(number["height"], name["height"])
            vertical = abs(number["cy"] - name["cy"])
            horizontal = max(0.0, name["bbox"][0] - number["bbox"][2],
                             number["bbox"][0] - name["bbox"][2])
            if vertical <= 1.5 * scale and horizontal <= 8 * scale:
                score = vertical / scale + horizontal / scale
                edges.append((score, name))
        edges.sort(key=lambda pair: (pair[0], str(pair[1]["id"])))
        by_number[number["id"]] = edges
        edge_count += len(edges)
        require(edge_count <= MAX_EDGES, "OCR spatial candidate edge budget exceeded")
        for score, name in edges:
            by_name.setdefault(name["id"], []).append((score, number))
    for edges in by_name.values():
        edges.sort(key=lambda pair: (pair[0], str(pair[1]["id"])))

    rows = []
    number_counts = Counter(number["text"] for number in numeric)
    for number in numeric:
        edges = by_number[number["id"]]
        nearest = edges[0] if edges else None
        tie = bool(nearest and len(edges) > 1 and abs(edges[1][0] - nearest[0]) <= 0.1)
        name_edges = by_name.get(nearest[1]["id"], []) if nearest else []
        name_tie = bool(name_edges and len(name_edges) > 1 and
                        abs(name_edges[1][0] - name_edges[0][0]) <= 0.1)
        mutual = bool(nearest and name_edges and name_edges[0][1]["id"] == number["id"])
        state = ("no-nearby-name" if not nearest else "ambiguous-number-neighbor" if tie
                 else "ambiguous-name-neighbor" if name_tie else
                 "mutual-nearest-candidate" if mutual else "non-mutual-nearest")
        rows.append(dict(number_id=number["id"], number=number["text"],
            nearest_name_id=nearest[1]["id"] if nearest else None,
            nearest_name=nearest[1]["text"] if nearest else None,
            nearest_score=round(nearest[0], 6) if nearest else None,
            nearby_name_candidates=[dict(item_id=name["id"], text=name["text"], score=round(score, 6))
                for score, name in edges[:MAX_RETAINED_PER_NUMBER]],
            nearby_name_count=len(edges), state=state,
            number_occurrence_count=number_counts[number["text"]], bbox=deepcopy(number["bbox"])))
    result = dict(schema_version=1, algorithm=ALGORITHM, rows=rows,
        counts=dict(number_tokens=len(numeric), name_tokens=len(names), candidate_edges=edge_count,
                    mutual_nearest=sum(row["state"] == "mutual-nearest-candidate" for row in rows),
                    unresolved=sum(row["state"] != "mutual-nearest-candidate" for row in rows)),
        assessment="candidate-unreviewed", pin_identity="not-proven",
        package_applicability="not-proven", design_use="not-authorized",
        implementation=dict(provider_sha256=kb.file_digest(Path(__file__)),
                            schema_sha256=kb.file_digest(SCHEMA)),
        limitations=["Full-page proximity can pair captions, tables, footnotes or different package figures.",
            "Only one-token ASCII integers and uppercase labels are considered; split names, lowercase OCR, rotations and multi-line labels remain unsupported.",
            "A mutual nearest-neighbour is geometric evidence only; duplicate package drawings and pin tables need source reconciliation.",
            "No target ENET pin names, MPN answers or user crop/bands are used."])
    eb.configuration_validator(SCHEMA).validate(result)
    return result
