"""Interpret a bounded two-row pin header without rewriting source structure."""
from pathlib import Path
import re

import kb
import structure_chunks as sc

SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/pin-header-interpretation-v1.schema.json"
ADAPTER = "two-row-pin-header-v1"
LIMITATIONS = [
    "Header interpretation only; no pin-name fields, package selection or physical pin inference",
    "Only first two internal rows with an explicit PIN group and unique NAME/NO. leaves",
    "Footnote suffix remains raw evidence; its presence does not prove footnote applicability",
    "No OCR, external/cross-page header recovery, model or engineering verification",
    "Unnumbered pads and all body rows are retained, not silently removed or numbered",
]


def norm(value):
    return " ".join(value.split()).casefold() if isinstance(value, str) else ""


def group_name(value):
    # Recognize only a PIN group and an optional numeric footnote marker.
    return re.fullmatch(r"pin(?:\([0-9]+\))?", norm(value)) is not None


def box_valid(box, outer):
    return box is not None and box[0] < box[2] and box[1] < box[3] and sc.contains(outer, box)


def near(a, b):
    return abs(a - b) <= 0.5


def interpret(table):
    """Return column roles referencing raw rows; never repair or mutate a table."""
    if not sc.usable_header(table) or table["header"]["external"] or len(table["rows"]) < 3:
        return None, "unsupported-header"
    rows, geometry = table["rows"], table.get("row_cells")
    if any(value is not None and not isinstance(value, str) for row in rows[:2] for value in row):
        return None, "unsupported-header"
    if not geometry:
        return None, "missing-geometry"
    first, second = rows[:2]
    leaves = {"name": "pin-name", "pin name": "pin-name", "no.": "pin-number", "no": "pin-number",
              "number": "pin-number", "pin number": "pin-number"}
    name_cols = [i for i, v in enumerate(second) if leaves.get(norm(v)) == "pin-name"]
    number_cols = [i for i, v in enumerate(second) if leaves.get(norm(v)) == "pin-number"]
    groups = [i for i, v in enumerate(first) if group_name(v)]
    if len(name_cols) != 1 or len(number_cols) != 1 or len(groups) != 1:
        return None, "ambiguous-columns"
    pair = sorted([name_cols[0], number_cols[0]])
    if pair[1] != pair[0] + 1 or groups[0] != pair[0] or norm(first[pair[1]]):
        return None, "ambiguous-group"
    outer = table["bbox"]
    # Both parser-split group cells and a single real spanning group are supported.
    lower = [geometry[1][i] for i in pair]
    if any(not box_valid(box, outer) for box in lower):
        return None, "ambiguous-geometry"
    if not (near(lower[0][1], lower[1][1]) and near(lower[0][3], lower[1][3]) and near(lower[0][2], lower[1][0])):
        return None, "ambiguous-geometry"
    top = geometry[0][pair[0]]
    other = geometry[0][pair[1]]
    if not box_valid(top, outer) or not near(top[0], lower[0][0]) or not near(top[3], lower[0][1]):
        return None, "ambiguous-geometry"
    if other is None:
        if not near(top[2], lower[1][2]):
            return None, "ambiguous-geometry"
    elif not (box_valid(other, outer) and near(top[2], lower[0][2]) and near(other[0], lower[1][0])
              and near(other[2], lower[1][2]) and near(other[1], top[1]) and near(other[3], top[3])):
        return None, "ambiguous-geometry"
    allowed = {"i/o", "description", "function", "comments", "type"}
    columns = []
    for col, value in enumerate(first):
        if col in pair:
            columns.append({"column": col, "role": leaves[norm(second[col])], "label_row": 1})
            continue
        box = geometry[0][col]
        if norm(value) not in allowed or second[col] not in (None, "") or geometry[1][col] is not None:
            return None, "ambiguous-columns"
        if not box_valid(box, outer) or not near(box[1], top[1]) or not near(box[3], lower[0][3]):
            return None, "ambiguous-geometry"
        columns.append({"column": col, "role": "auxiliary", "label_row": 0})
    # Reject any overlapping column bands, including auxiliary columns.
    bands = [geometry[1][i] if i in pair else geometry[0][i] for i in range(len(first))]
    if any(min(a[2], b[2]) - max(a[0], b[0]) > 0.5 for i, a in enumerate(bands) for b in bands[i + 1:]):
        return None, "ambiguous-geometry"
    # Header footprint must be above every body cell: no latent vertical merge.
    if any(box is not None and box[1] < lower[0][3] - 0.5 for row in geometry[2:] for box in row):
        return None, "ambiguous-geometry"
    return {"header_rows": [0, 1], "body_start_row": 2, "columns": columns}, "interpreted"


def propose(root, structure_id):
    import evidence_base as eb
    doc, source = eb.load_structure(root, structure_id)
    structure, _ = eb.load_record(root, structure_id)
    tables = []
    for page in doc["pages"]:
        for table in page["tables"]:
            mapping, code = interpret(table)
            tables.append({"page": page["page"], "block_id": table["id"], "table_sha256": eb.identity(table),
                           "status": "candidate" if mapping else "unsupported", "code": code,
                           "mapping": mapping, "header_evidence": {
                               "structure_record_id": structure_id, "page": page["page"], "block_id": table["id"],
                               "quote": sc.rows_text(table["rows"][:2])} if mapping else None})
    value = {"schema_version": 1, "adapter": ADAPTER, "assessment": "extracted",
             "implementation_sha256": kb.file_digest(Path(__file__)),
             "structure_rules_sha256": kb.file_digest(Path(sc.__file__)),
             "structure_record_id": structure_id, "structure_sha256": structure["sha256"],
             "source_record_id": source["record_id"], "source_sha256": source["sha256"],
             "tables": tables, "limitations": LIMITATIONS}
    eb.configuration_validator(SCHEMA).validate(value)
    for item in tables:
        if item["header_evidence"]:
            eb.resolve_anchor(root, item["header_evidence"])
    return value


def derive(root, structure_id):
    import evidence_base as eb
    if __import__("sys").platform == "win32" and Path(root).resolve().drive.upper() != "D:":
        raise ValueError("Pin header evidence must stay on D:")
    report = propose(root, structure_id)
    record_id = eb.save_artifact(root, report, f"run://{ADAPTER}/{eb.identity(report)}", "pipeline-run",
                                 structure_id, "pin-header-interpretation.json")
    return {"ok": True, "record_id": record_id, "report_sha256": eb.identity(report),
            "candidate_tables": sum(t["status"] == "candidate" for t in report["tables"]),
            "tables": len(report["tables"]), "assessment": "extracted"}
