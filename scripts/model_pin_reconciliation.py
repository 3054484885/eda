"""Read-only reconciliation of model pin/name candidates against explicit source rows."""
from __future__ import annotations

import copy
from pathlib import Path
from jsonschema import Draft202012Validator

import evidence_base as eb
import kb
import model_field_candidates as mf
import pin_candidates as pc
import structure_chunks as sc
from enet_module_store import d_path

ADAPTER = "model-pin-reconciliation-v1"
SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/model-pin-reconciliation-v1.schema.json"
LIMITATIONS = [
    "Only deterministic explicit PIN/NAME tables are used; unsupported, duplicate or ambiguous tables remain unresolved.",
    "A source-supported value requires an exact name-cell position; a matching value elsewhere is unresolved, not proof of model row ownership.",
    "A same-row match does not prove package applicability, electrical function or completeness; contradictions compare source declarations only.",
    "This adapter is read-only and never imports assertions, authorizes selection or writes an EDA project.",
]


def reconcile(root, task: dict, response: dict) -> dict:
    """Validate a model response, then compare pin fields to deterministic rows."""
    root = d_path(root)
    with eb.verification_scope(root):
        return copy.deepcopy(_reconcile(root, copy.deepcopy(task), copy.deepcopy(response)))


def _reconcile(root, task, response):
    payload, receipt = mf.prepare(root, task, response)
    # Use the normalized, validated payload's anchors even for the quote interface.
    model_fields = {f['id']: field for f, field in zip(task['fields'], payload['fields'], strict=True)}
    positional = response
    if response.get('kind') == 'model-field-quotes':
        import model_field_quotes
        positional, _ = model_field_quotes.locate(root, task, response)
    spans = {f['id']: f['evidence'] for f in positional['fields']}
    structure_id = task["structure_record_id"]
    structure, source = eb.load_structure(root, structure_id)
    records = eb.verified_records(root)
    if structure_id in kb.evaluation_record_ids(records):
        raise ValueError('Evaluation-excluded source')
    if structure_id not in {r['record_id'] for r in eb.active_records(records)}:
        raise ValueError('Superseded source structure')
    pin_tasks = [f for f in task["fields"] if f["field"] == "pin_name" and f["category"] == "pin" and f["pin"] is not None]
    requested = [f["pin"] for f in pin_tasks]
    if not requested:
        raise ValueError('At least one pin_name field is required')
    deterministic, report = pc.propose(root, structure_id, requested)
    deterministic_by_pin = {}
    if deterministic is not None:
        for field in deterministic["fields"]:
            pin = field["entity"].get("pin")
            if pin is not None:
                deterministic_by_pin.setdefault(pin, []).append(field)
    output = []
    for spec in pin_tasks:
        answer = model_fields[spec['id']]
        candidates = deterministic_by_pin.get(spec["pin"], [])
        known = [f for f in candidates if f["value_state"] == "known"]
        if len(known) == 1:
            det = known[0]
            det_state, det_value, det_evidence = "known", det["value"], det["evidence"]
        elif len(known) > 1:
            det_state, det_value, det_evidence = "ambiguous", None, None
        elif candidates:
            det_state, det_value, det_evidence = "unknown", None, candidates[0].get("evidence")
        else:
            det_state, det_value, det_evidence = "unsupported", None, None
        model_state = answer['value_state']
        model_value = answer["value"] if model_state == "known" else None
        # A matching name elsewhere on the page is insufficient. Require a table
        # anchor or a native text block wholly inside the same deterministic table.
        same_scope = False
        exact_cell = False
        row_location = None
        anchor = answer['evidence']
        if det_state == 'known' and anchor and anchor['page'] == det_evidence['page']:
            page = structure['pages'][anchor['page']-1]
            table = next(t for t in page['tables'] if t['id'] == det_evidence['block_id'])
            block = next(b for b in page['blocks']+page['tables'] if b['id'] == anchor['block_id'])
            same_scope = block['id'] == table['id'] or ('rows' not in block and sc.contains(table['bbox'], block['bbox']))
            names = [pc.header_name(n) for n in table['header']['names']]
            pin_col = next(i for i,n in enumerate(names) if n in pc.PIN_HEADERS)
            name_col = next(i for i,n in enumerate(names) if n in pc.NAME_HEADERS)
            row_index = next(i for i,row in enumerate(table['rows']) if i and row[pin_col] == spec['pin'])
            row_location = dict(page=anchor['page'], block_id=table['id'], row=row_index,
                                pin_column=pin_col, name_column=name_col)
            span = spans[spec['id']]
            if block['id'] == table['id']:
                prefix = sum(len(sc.rows_text([row]))+1 for row in table['rows'][:row_index])
                prefix += sum(len(sc.cell_text(c))+3 for c in table['rows'][row_index][:name_col])
                exact_cell = (span['value_start'],span['value_end']) == (prefix,prefix+len(det_value))
            elif same_scope:
                # Native text offsets lack per-word coordinates in the structure.
                # A whole-block name wholly inside its cell is the bounded case.
                box = table['row_cells'][row_index][name_col]
                exact_cell = (sc.contains(box,block['bbox']) and sc.block_text(block) == det_value
                              and span['value_start'] == 0 and span['value_end'] == len(det_value))
        if det_state == "known" and model_state == "known" and model_value == det_value and exact_cell:
            status, reason = "source-supported", "Model value exactly matches one deterministic source row for the requested pin."
        elif det_state == "known" and model_state == "known" and model_value != det_value and same_scope:
            status, reason = "contradicted", "Deterministic source row for the requested pin has a different name."
        else:
            status, reason = "unresolved", "Unknown model, unavailable unique row or no exact source name-cell location."
        output.append({"id": spec["id"], "pin": spec["pin"], "model_value": model_value,
                       "model_state": model_state, "deterministic_state": det_state,
                       "deterministic_value": det_value, "status": status, "reason": reason,
                       "model_evidence": answer.get("evidence"), "deterministic_evidence": det_evidence,
                       'row_location':row_location, 'model_name_cell_exact':exact_cell})
    result = {"schema_version": 1, "kind": "model-pin-reconciliation", "adapter": ADAPTER,
              "task_sha256": eb.identity(task), "structure_record_id": structure_id,
              "source_sha256": source["sha256"], "fields": output, "limitations": LIMITATIONS,
              "deterministic_report": report, 'response_sha256':eb.identity(response),
              'implementation_sha256':kb.file_digest(Path(__file__)),
              'contract_sha256':kb.file_digest(SCHEMA), 'receiver_receipt':receipt}
    Draft202012Validator(eb.read_json(SCHEMA)).validate(result)
    return result


def main():
    import argparse, json
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--task", type=Path, required=True)
    parser.add_argument("--response", type=Path, required=True)
    args = parser.parse_args()
    try:
        task = mf.read_input(d_path(args.task)); response = mf.read_input(d_path(args.response))
        print(json.dumps(reconcile(args.root, task, response), ensure_ascii=True, indent=2))
    except Exception as exc:
        print(json.dumps({'ok':False,'error':type(exc).__name__,'message':str(exc)},ensure_ascii=True))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
