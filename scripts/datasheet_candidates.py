"""Finite table rules producing unverified field v3 candidates, never design truth."""
from collections import Counter
from pathlib import Path
import os
import re

from jsonschema import Draft202012Validator

import field_semantics as fs
import kb
import structure_chunks as sc

ADAPTER = "explicit-table-scalars-v1"
SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/datasheet-proposal-v1.schema.json"
PARAMETERS = {"parameter", "characteristic", "characteristics", "参数", "特性"}
LIMITATIONS = [
    "Deterministic scalar candidates only; no model, OCR, pin or circuit recognition",
    "Page context and additional columns retained without condition/footnote completeness proof",
    "Source metadata is not authenticated; missing MPN/package/revision remain unknown",
    "No cross-page inference, unit conversion, merged-cell repair or engineering validation",
]


def unambiguous_cell(boxes, column):
    box = boxes[column]
    return box is not None and all(other is None or i == column or
        min(box[2], other[2]) - max(box[0], other[0]) <= 0.5
        for i, other in enumerate(boxes))


def propose(root, structure_id, requested_fields=()):
    # Lazy import avoids a module cycle with the CLI provider.
    import evidence_base as eb
    requested = list(requested_fields)
    if len(set(requested)) != len(requested) or any(
            not isinstance(f, str) or not re.fullmatch(r".+_(minimum|maximum|typical|value)", f)
            or f != fs.norm(f).replace(" ", "_") for f in requested):
        raise ValueError("Requested fields must be unique canonical parameter_statistic names")
    doc, source = eb.load_structure(root, structure_id)
    structure, _ = eb.load_record(root, structure_id)
    metadata = source.get("metadata", {})
    entity = {key: metadata.get("revision" if key == "document_revision" else key) or None
              for key in ("manufacturer", "mpn", "package", "document_revision")}
    fields, diagnostics = [], []
    table_count = 0

    def anchor(page, block, quote, role=None):
        value = {"structure_record_id": structure_id, "page": page["page"],
                 "block_id": block["id"], "quote": quote}
        return {**value, "role": role} if role else value

    for page in doc["pages"]:
        for table in page["tables"]:
            table_count += 1
            def diagnostic(code, row=None, column=None):
                diagnostics.append({"page": page["page"], "block_id": table["id"],
                                    "row": row, "column": column, "code": code})
            if not sc.usable_header(table) or table["header"]["external"]:
                diagnostic("unsupported-header")
                continue
            names = table["header"]["names"]
            params = [i for i, n in enumerate(names) if fs.norm(n) in PARAMETERS]
            units = [i for i, n in enumerate(names) if fs.norm(n) in {"unit", "units", "单位"}]
            stats = {i: fs.STATISTICS[fs.norm(n).rstrip(".")] for i, n in enumerate(names)
                     if fs.norm(n).rstrip(".") in fs.STATISTICS}
            if len(params) != 1 or len(units) != 1 or not stats or len(set(stats.values())) != len(stats):
                diagnostic("ambiguous-columns")
                continue
            parameter_col, unit_col = params[0], units[0]
            outside = [b for b in page["blocks"] if b["text"].strip() and not any(
                sc.contains(t["bbox"], b["bbox"]) for t in page["tables"])]
            headings = [b for b in outside if b["bbox"][3] <= table["bbox"][1]
                        and fs.norm(b["text"]) in fs.CATEGORIES]
            heading = max(headings, key=lambda b: b["bbox"][3]) if headings else None
            context = [anchor(page, b, b["text"], "header" if b is heading else "context") for b in outside]
            category_support = next((i for i, b in enumerate(outside) if b is heading), None)
            category = fs.CATEGORIES[fs.norm(heading["text"])] if heading else "other"
            start = 0 if table["header"]["external"] else 1
            for row_index in range(start, len(table["rows"])):
                row = table["rows"][row_index]
                parameter, unit = row[parameter_col], row[unit_col]
                if not isinstance(parameter, str) or not parameter.strip():
                    diagnostic("missing-parameter", row_index)
                    continue
                if unit not in fs.UNITS:
                    diagnostic("unsupported-unit", row_index, unit_col)
                    continue
                row_anchor = anchor(page, table, sc.rows_text([row]))
                # Raw auxiliary columns are not semantically interpreted conditions.
                extra = {f"raw_column_{i}": sc.cell_text(cell) for i, cell in enumerate(row)
                         if i not in {parameter_col, unit_col, *stats} and cell is not None and sc.cell_text(cell).strip()}
                supports = list(context)
                condition_supports = {}
                if extra:
                    condition_index = len(supports)
                    supports.append({**row_anchor, "role": "condition"})
                    condition_supports = dict.fromkeys(extra, condition_index)
                for col, stat in stats.items():
                    raw = row[col]
                    if fs.decimal(raw) is None:
                        diagnostic("non-scalar-value", row_index, col)
                        continue
                    # A scalar in a cell spanning Min/Typ/Max is still ambiguous.
                    geometry = table.get("row_cells")
                    selected = (parameter_col, unit_col, col)
                    if not geometry or any(
                            not unambiguous_cell(geometry[0], i) or not unambiguous_cell(geometry[row_index], i) or any(
                                abs(geometry[0][i][edge] - geometry[row_index][i][edge]) > 0.5
                                for edge in (0, 2)) for i in selected):
                        diagnostic("ambiguous-cell-geometry", row_index, col)
                        continue
                    field = {"entity": dict(entity), "field": fs.norm(parameter).replace(" ", "_") + "_" + stat,
                             "category": category, "value": raw, "unit": unit, "conditions": dict(extra),
                             "assessment": "extracted", "value_state": "known",
                             "reason": "Rule scalar candidate; raw page/auxiliary context uninterpreted; not engineering verified",
                             "evidence": row_anchor, "supporting_evidence": supports,
                             "semantic_binding": {"kind": "table-cell", "row": row_index,
                                 "value_column": col, "parameter_column": parameter_col, "unit_column": unit_col,
                                 "category_support": category_support, "condition_supports": condition_supports}}
                    fields.append(field)
                    diagnostic("accepted", row_index, col)
    found = {f["field"] for f in fields}
    for name in requested:
        if name not in found:
            fields.append({"entity": dict(entity), "field": name, "category": "other", "value": None,
                           "unit": None, "conditions": {}, "assessment": "extracted", "value_state": "unknown",
                           "reason": "Requested field not extracted by bounded rules; not evidence of absence",
                           "evidence": None, "supporting_evidence": [], "semantic_binding": None})
    payload = {"schema_version": 3, "set_id": ADAPTER + "/" + eb.identity({"structure": structure_id, "requested": requested}),
               "structure_record_id": structure_id, "source_sha256": source["sha256"], "fields": fields} if fields else None
    if payload:
        eb.validate_assertions(root, payload)
    counts = Counter(f["value_state"] for f in fields)
    report = {"schema_version": 1, "adapter": ADAPTER,
              "implementation_sha256": kb.file_digest(Path(__file__)), "rules_sha256": kb.file_digest(Path(fs.__file__)),
              "structure_record_id": structure_id, "structure_sha256": structure["sha256"],
              "source_record_id": source["record_id"], "source_sha256": source["sha256"],
              "assertions_sha256": eb.identity(payload) if payload else None,
              "status": "candidates" if counts["known"] else "unknown" if fields else "unsupported",
              "requested_fields": requested,
              "counts": {"known": counts["known"], "unknown": counts["unknown"], "tables": table_count,
                         "accepted_cells": sum(d["code"] == "accepted" for d in diagnostics)},
              "diagnostics": diagnostics, "parser_warnings": doc.get("warnings", []), "limitations": LIMITATIONS}
    Draft202012Validator(eb.read_json(SCHEMA)).validate(report)
    return payload, report


def export(root, structure_id, output, report_path, requested_fields=()):
    import evidence_base as eb
    root, output, report_path = Path(root).resolve(), Path(output).resolve(), Path(report_path).resolve()
    if output == report_path or any(p.exists() or p.is_relative_to(root) for p in (output, report_path)):
        raise ValueError("Proposal outputs must be distinct new paths outside the store")
    payload, report = propose(root, structure_id, requested_fields)
    run = eb.save_artifact(root, report, f"run://{ADAPTER}/{eb.identity(report)}", "pipeline-run", structure_id, "proposal.json")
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
