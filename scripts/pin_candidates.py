"""Bounded native pin-table candidates; never physical connectivity or verification."""
from collections import Counter
from pathlib import Path
import os
import re
import sys

from jsonschema import Draft202012Validator

import kb
import structure_chunks as sc

ADAPTER = "explicit-pin-table-v1"
SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/pin-proposal-v1.schema.json"
PIN_HEADERS = {"pin", "pin no", "pin no.", "pin number", "pin #", "引脚", "引脚编号", "引脚号"}
NAME_HEADERS = {"name", "pin name", "symbol", "名称", "引脚名称", "符号"}
AUX_HEADERS = {"description", "function", "type", "i/o", "comments", "comment", "说明", "描述", "功能", "类型", "备注"}
LIMITATIONS = [
    "Native explicit tables only; no OCR, diagram, cross-page header repair or LLM",
    "Exact single decimal/grid pin identifiers only; no lists, ranges or inferred exposed-pad numbers",
    "Duplicate pin identifiers across recognized tables are withheld, including identical repeated rows",
    "Source identity is unauthenticated metadata; no package applicability or full pin coverage proof",
    "Names including NC remain literal known names, never connectivity or no-connect declarations",
    "Field v2 remains extracted/requires-review; no engineering verification or function inference",
    "Full-height sidecar cells are preserved as uninterpreted context, never pinout diagram recognition",
    "Any unsupported pin identifier withholds its entire recognized table; unsupported tables are not semantically reconciled",
]


def pin_identifier(value):
    return isinstance(value, str) and re.fullmatch(r"(?:[0-9]+|[A-Z]{1,3}[0-9]+)", value) is not None


def header_name(value):
    return " ".join(str(value).split()).casefold()


def isolated_sidecar(table, column):
    """A full-height auxiliary cell cannot silently act as another pin column."""
    geometry = table.get("row_cells")
    if not geometry or any(len(row) <= column for row in geometry):
        return False
    box = geometry[0][column]
    if box is None or not sc.contains(table["bbox"], box) or box[0] >= box[2]:
        return False
    if any(abs(box[edge] - table["bbox"][edge]) > 0.5 for edge in (1, 3)):
        return False
    if any(row[column] not in (None, "") or geometry[i][column] is not None
           for i, row in enumerate(table["rows"][1:], 1)):
        return False
    return all(other is None or col == column or min(box[2], other[2]) - max(box[0], other[0]) <= 0.5
               for boxes in geometry for col, other in enumerate(boxes))


def clear_geometry(table, row_index, columns):
    geometry = table.get("row_cells")
    if not geometry:
        return False
    for index in (0, row_index):
        boxes = geometry[index]
        for col in columns:
            box = boxes[col]
            if box is None or box[0] >= box[2] or box[1] >= box[3] or not sc.contains(table["bbox"], box):
                return False
            if any(other is not None and i != col and min(box[2], other[2]) - max(box[0], other[0]) > 0.5
                   for i, other in enumerate(boxes)):
                return False
        if any(abs(boxes[columns[0]][edge] - boxes[columns[1]][edge]) > 0.5 for edge in (1, 3)):
            return False
    for col in columns:
        box = geometry[row_index][col]
        if any(abs(box[edge] - geometry[0][col][edge]) > 0.5 for edge in (0, 2)):
            return False
        if any(other[col] is not None and i != row_index and
               min(box[3], other[col][3]) - max(box[1], other[col][1]) > 0.5
               for i, other in enumerate(geometry) if len(other) > col):
            return False
    return True


def propose(root, structure_id, requested_pins=()):
    import evidence_base as eb
    requested = list(requested_pins)
    if any(not pin_identifier(pin) for pin in requested) or len(requested) != len(set(requested)):
        raise ValueError("Requested pins must be unique exact single decimal/grid strings")
    doc, source = eb.load_structure(root, structure_id)
    structure, _ = eb.load_record(root, structure_id)
    metadata = source.get("metadata", {})
    entity = {key: metadata.get("revision" if key == "document_revision" else key) or None
              for key in ("manufacturer", "mpn", "package", "document_revision")}
    diagnostics, candidates, occurrences = [], [], Counter()
    blocked_tables = set()
    tables = 0

    def anchor(page, table, quote, role=None):
        value = {"structure_record_id": structure_id, "page": page["page"],
                 "block_id": table["id"], "quote": quote}
        return {**value, "role": role} if role else value

    for page in doc["pages"]:
        for table in page["tables"]:
            tables += 1
            location = {"page": page["page"], "block_id": table["id"]}
            def note(code, row=None):
                diagnostics.append({**location, "row": row, "code": code})
            if not sc.usable_header(table) or table["header"]["external"]:
                note("unsupported-header")
                continue
            names = [header_name(n) for n in table["header"]["names"]]
            pins = [i for i, n in enumerate(names) if n in PIN_HEADERS]
            labels = [i for i, n in enumerate(names) if n in NAME_HEADERS]
            extra = [i for i, n in enumerate(names) if n not in PIN_HEADERS | NAME_HEADERS | AUX_HEADERS]
            if len(pins) != 1 or len(labels) != 1 or any(not isolated_sidecar(table, i) for i in extra):
                note("ambiguous-columns")
                continue
            if extra:
                note("uninterpreted-sidecar")
            pin_col, name_col = pins[0], labels[0]
            supports = [anchor(page, table, sc.rows_text([table["rows"][0]]), "header")]
            supports += [anchor(page, block, block["text"], "context") for block in page["blocks"]
                         if block["text"].strip() and not any(sc.contains(t["bbox"], block["bbox"]) for t in page["tables"])]
            for row_index, row in enumerate(table["rows"][1:], 1):
                pin, name = row[pin_col], row[name_col]
                if not pin_identifier(pin):
                    note("unsupported-pin-identifier", row_index)
                    blocked_tables.add((page["page"], table["id"]))
                    continue
                # Count before name/geometry checks: an invalid conflicting row cannot hide a duplicate.
                occurrences[pin] += 1
                if not isinstance(name, str) or not name.strip() or "\n" in name or "\r" in name:
                    note("missing-or-multiline-name", row_index)
                    continue
                if not clear_geometry(table, row_index, (pin_col, name_col)):
                    note("ambiguous-cell-geometry", row_index)
                    continue
                field = {"entity": {**entity, "pin": pin}, "field": "pin_name", "category": "pin",
                         "value": name, "unit": "", "conditions": {
                             f"raw_column_{i}": sc.cell_text(cell) for i, cell in enumerate(row)
                             if i not in (pin_col, name_col) and cell is not None and sc.cell_text(cell).strip()},
                         "value_state": "known", "assessment": "extracted",
                         "reason": "Explicit native pin/name row candidate; package/function/completeness require review",
                         "evidence": anchor(page, table, sc.rows_text([row])), "supporting_evidence": list(supports)}
                candidates.append((field, {**location, "row": row_index}))
    fields = []
    for field, location in candidates:
        if (location["page"], location["block_id"]) in blocked_tables:
            diagnostics.append({**location, "code": "table-withheld-unsupported-pin"})
            continue
        duplicate = occurrences[field["entity"]["pin"]] > 1
        diagnostics.append({**location, "code": "duplicate-pin" if duplicate else "accepted"})
        if not duplicate:
            fields.append(field)
    found = {f["entity"]["pin"] for f in fields}
    for pin in requested:
        if pin not in found:
            fields.append({"entity": {**entity, "pin": pin}, "field": "pin_name", "category": "pin",
                           "value": None, "unit": None, "conditions": {}, "value_state": "unknown",
                           "assessment": "extracted", "reason": "Requested pin not extracted unambiguously; not evidence of absence or NC",
                           "evidence": None, "supporting_evidence": []})
    payload = {"schema_version": 2, "set_id": ADAPTER + "/" + eb.identity({"structure": structure_id, "requested": requested}),
               "structure_record_id": structure_id, "source_sha256": source["sha256"], "fields": fields} if fields else None
    if payload:
        eb.validate_assertions(root, payload)
    counts = Counter(f["value_state"] for f in fields)
    report = {"schema_version": 1, "adapter": ADAPTER, "implementation_sha256": kb.file_digest(Path(__file__)),
              "structure_rules_sha256": kb.file_digest(Path(sc.__file__)),
              "assertion_schema_sha256": kb.file_digest(SCHEMA.parent / "field-assertions-v2.schema.json"),
              "structure_record_id": structure_id, "structure_sha256": structure["sha256"],
              "source_record_id": source["record_id"], "source_sha256": source["sha256"],
              "assertions_sha256": eb.identity(payload) if payload else None, "requested_pins": requested,
              "status": "candidates" if counts["known"] else "unknown" if fields else "unsupported",
              "counts": {"known": counts["known"], "unknown": counts["unknown"], "tables": tables},
              "diagnostics": diagnostics, "parser_warnings": doc.get("warnings", []), "limitations": LIMITATIONS}
    Draft202012Validator(eb.read_json(SCHEMA)).validate(report)
    return payload, report


def export(root, structure_id, output, report_path, requested_pins=()):
    import evidence_base as eb
    root, output, report_path = (Path(p).resolve() for p in (root, output, report_path))
    if sys.platform == "win32" and any(p.drive.upper() != "D:" for p in (root, output, report_path)):
        raise ValueError("Pin proposal storage and outputs must stay on D:")
    if output == report_path or any(p.exists() or p.is_relative_to(root) for p in (output, report_path)):
        raise ValueError("Pin proposal outputs must be distinct new paths outside the store")
    payload, report = propose(root, structure_id, requested_pins)
    run = eb.save_artifact(root, report, f"run://{ADAPTER}/{eb.identity(report)}", "pipeline-run", structure_id, "pin-proposal.json")
    # Like scalar proposals, two exclusive files are not a cross-file transaction.
    def write_new(path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as stream:
            stream.write(eb.encode(value))
            stream.flush()
            os.fsync(stream.fileno())
    if payload:
        write_new(output, payload)
    write_new(report_path, report)
    return {"ok": True, "status": report["status"], "counts": report["counts"], "run_record_id": run,
            "assertions_sha256": report["assertions_sha256"], "output": str(output) if payload else None,
            "report": str(report_path)}
