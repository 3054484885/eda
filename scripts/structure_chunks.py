"""Deterministic layout evidence, not semantic table/footnote recognition."""
import json

VERSION = "structure-chunks-v1"


def cell_text(value):
    return "" if value is None else str(value)


def rows_text(rows):
    return "\n".join(" | ".join(cell_text(c) for c in row) for row in rows)


def same_cells(left, right):
    return json.dumps(left, ensure_ascii=False, allow_nan=False) == json.dumps(right, ensure_ascii=False, allow_nan=False)


def block_text(block):
    if "rows" not in block:
        return block.get("text", "")
    header = block.get("header")
    prefix = rows_text([header["names"]]) + "\n" if header and header.get("external") else ""
    return prefix + rows_text(block["rows"])


def contains(outer, inner):
    return outer[0] <= inner[0] and outer[1] <= inner[1] and outer[2] >= inner[2] and outer[3] >= inner[3]


def usable_header(table):
    header, rows = table.get("header"), table["rows"]
    if not header or not rows or not header.get("names") or not any(cell_text(x).strip() for x in header["names"]):
        return False
    width = len(header["names"])
    if any(len(row) != width for row in rows):
        return False
    return bool(header["external"] or same_cells(rows[0], header["names"]))


def table_specs(document, max_chars=1400):
    """Yield complete rows plus headers/context; lengths are targets, never cuts."""
    tables = {(p["page"], t["id"]): (p, t) for p in document["pages"] for t in p["tables"]}
    edges = []
    neighbors = {key: set() for key in tables}
    for key, (page, table) in tables.items():
        if not usable_header(table) or table["bbox"][3] < page["height"] * .55:
            continue
        for other, (next_page, next_table) in tables.items():
            if other[0] != key[0] + 1 or not usable_header(next_table):
                continue
            if next_table["bbox"][1] > next_page["height"] * .45:
                continue
            if not same_cells(table["header"]["names"], next_table["header"]["names"]):
                continue
            edge = {"from": {"page": key[0], "block_id": key[1]},
                    "to": {"page": other[0], "block_id": other[1]},
                    "state": "candidate", "reason": "adjacent-pages-same-header-and-boundary-position"}
            edges.append(edge)
            neighbors[key].add(other)
            neighbors[other].add(key)
    for key, (page, table) in tables.items():
        component, todo = set(), [key]
        while todo:
            current = todo.pop()
            if current not in component:
                component.add(current)
                todo.extend(neighbors[current] - component)
        pages = sorted({k[0] for k in component})
        context = []
        for number in pages:
            p = document["pages"][number - 1]
            for block in p["blocks"]:
                if not any(contains(t["bbox"], block["bbox"]) for t in p["tables"]):
                    context.append({"page": number, "block_id": block["id"], "bbox": block["bbox"],
                                    "text": block["text"], "relation": "page-context-unclassified"})
        known = usable_header(table)
        geometry = table.get("row_cells")
        geometry_shape = geometry is not None and len(geometry) == len(table["rows"]) and all(
            len(boxes) == len(row) for boxes, row in zip(geometry, table["rows"]))
        complete_geometry = geometry_shape and all(
            len(boxes) == len(row) and any(box is not None for box in boxes) and all(
                box is not None or cell is None or cell == "" for box, cell in zip(boxes, row))
            for boxes, row in zip(geometry, table["rows"]))
        boundaries = []
        if not known:
            boundaries.append("header-unresolved-whole-table")
        if not complete_geometry:
            boundaries.append("row-geometry-unresolved-whole-table")
        start = 0 if not known or table["header"]["external"] else 1
        indices = list(range(start, len(table["rows"])))
        groups = []
        if boundaries or not indices:
            groups = [list(range(len(table["rows"])))]
        else:
            group, used = [], 0
            for index in indices:
                size = len(json.dumps(table["rows"][index], ensure_ascii=False))
                if group and used + size > max_chars:
                    groups.append(group)
                    group, used = [], 0
                group.append(index)
                used += size
            if group:
                groups.append(group)
        for indices in groups:
            selected = [table["rows"][i] for i in indices]
            payload = {"schema_version": 1, "header_status": "parser-detected" if known else "unknown",
                       "header": table.get("header"),
                       "table": {"page": page["page"], "block_id": table["id"], "bbox": table["bbox"],
                                 "row_indices": indices, "rows": selected,
                                 "row_cells": [geometry[i] for i in indices] if geometry_shape else None},
                       "context": context,
                       "continuation_candidates": [e for e in edges if (e["from"]["page"], e["from"]["block_id"]) in component],
                       "boundaries": boundaries,
                       "semantic_status": "layout-candidate-not-parameter-verification"}
            anchors = [{"page": page["page"], "block_id": table["id"], "quote": rows_text(selected),
                        "role": "value-rows", "row_indices": indices}]
            for member in sorted(component):
                p, t = tables[member]
                if usable_header(t):
                    anchors.append({"page": p["page"], "block_id": t["id"],
                                    "quote": rows_text([t["header"]["names"]]), "role": "header"})
            anchors.extend({"page": c["page"], "block_id": c["block_id"], "quote": c["text"],
                            "role": "page-context-unclassified"} for c in context)
            # Completely empty rows are not quotations. The structured table
            # still retains their exact positions/nulls and is byte-verified.
            anchors = [a for a in anchors if a["quote"].strip()]
            yield payload, anchors
