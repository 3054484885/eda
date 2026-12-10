"""Receive source-position candidates into existing v3 assertions, never approval.

Task definitions are trusted caller selections, not inferred semantic truth.
All external content remains inert. No model output is repaired or executed.
"""
import argparse
import copy
from pathlib import Path
import re
import sys
import tempfile

from jsonschema import Draft202012Validator

import evidence_base as eb
import field_semantics as fs
import kb
import structure_chunks as sc

VERSION = "model-field-candidates-v1"
SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/model-field-candidates-v1.schema.json"
MAX_BYTES = 1024 * 1024
COMPOUND = "+-−＋﹣－‐‑‒–—―±∓,/⁄∕’'×⋅·^:"
LIMITS = [
    "Exact source positions and literal values do not prove category, pin ownership or conditions",
    "Task field/category/unit/pin are caller hypotheses; source metadata identity is not authenticated",
    "Conditions remain unresolved; no unit conversion, ranges, NC inference or circuit topology",
    "Extracted candidates only; no authorization for component selection or EDA modification",
]


def read_input(path):
    with Path(path).open("rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Candidate input exceeds byte limit")
    return kb.read_json_from_bytes(data)


def validate_contract(value, kind):
    schema = eb.read_json(SCHEMA)
    # Only local fragment references in this repository-owned schema.
    validator = Draft202012Validator({"$ref": "#/$defs/" + kind, "$defs": schema["$defs"]})
    validator.validate(value)
    if len(eb.encode(value)) > MAX_BYTES:
        raise ValueError("Candidate input exceeds byte limit")
    # jsonschema integer accepts 1.0; positions must be actual JSON integers.
    if type(value["schema_version"]) is not int:
        raise ValueError("Version must be an integer")


def prepare(root, task, response):
    """Read-only conversion; caller owns snapshot/locking and currentness check."""
    task, response = copy.deepcopy(task), copy.deepcopy(response)
    validate_contract(task, "task")
    original_response = copy.deepcopy(response)
    locator = None
    if isinstance(response, dict) and response.get("kind") == "model-field-quotes":
        import model_field_quotes
        response, locator = model_field_quotes.locate(root, task, response)
    validate_contract(response, "response")
    if response["task_sha256"] != eb.identity(task):
        raise ValueError("Response/task identity mismatch")
    ids = [f["id"] for f in task["fields"]]
    received = [f["id"] for f in response["fields"]]
    descriptors = [(f["field"], f["category"], f["pin"]) for f in task["fields"]]
    if len(set(ids)) != len(ids) or len(set(descriptors)) != len(descriptors):
        raise ValueError("Duplicate task field")
    if len(set(received)) != len(received) or set(received) != set(ids):
        raise ValueError("Response must cover each requested field exactly once")
    sid = task["structure_record_id"]
    doc, source = eb.load_structure(root, sid)
    if source["sha256"] != task["source_sha256"]:
        raise ValueError("Task/source hash mismatch")
    metadata = source.get("metadata", {})
    entity = {k: metadata.get("revision" if k == "document_revision" else k) or None
              for k in ("manufacturer", "mpn", "package", "document_revision")}
    answers = {f["id"]: f for f in response["fields"]}
    fields = []
    for spec in task["fields"]:
        if (spec["category"] == "pin") != (spec["pin"] is not None):
            raise ValueError("Pin identity is required only for pin fields")
        if (spec["value_kind"] == "decimal" and spec["unit"] not in fs.UNITS or
                spec["value_kind"] == "text" and spec["unit"] != ""):
            raise ValueError("Unsupported task unit")
        answer = answers[spec["id"]]
        if not answer["reason"].strip():
            raise ValueError("Blank response reason")
        anchor = None
        if answer["state"] == "known":
            span = answer["evidence"]
            if any(type(span[k]) is not int for k in ("page", "start", "end", "value_start", "value_end")):
                raise ValueError("Source positions must be integers")
            page = next((p for p in doc["pages"] if p["page"] == span["page"]), None)
            block = next((b for b in page["blocks"] + page["tables"] if b["id"] == span["block_id"]), None) if page else None
            if block is None:
                raise ValueError("Missing source page or block")
            text = sc.block_text(block)
            a, b, va, vb = (span[k] for k in ("start", "end", "value_start", "value_end"))
            if not 0 <= a <= va < vb <= b <= len(text) or b - a > 12000:
                raise ValueError("Invalid source span bounds")
            value = answer["value"]
            if value != text[va:vb] or value != value.strip():
                raise ValueError("Value must equal the exact source span")
            if spec["value_kind"] == "decimal":
                if fs.decimal(value) is None or not re.fullmatch(fs.NUMBER, value, flags=re.ASCII):
                    raise ValueError("Expected finite decimal scalar")
                boundary = r"[\w." + re.escape(COMPOUND) + "]"
                tokens = {(m.start(), m.end()) for m in re.finditer(
                    r"(?<!" + boundary + ")" + fs.NUMBER + r"(?!" + boundary + ")", text)}
                if (va, vb) not in tokens:
                    raise ValueError("Value is a partial numeric token")
                if (re.search(r"\d\s+$", text[:va]) or re.match(r"^\s+\d", text[vb:])):
                    raise ValueError("Ambiguous whitespace-separated numeric group")
                if (re.search("[" + re.escape(COMPOUND) + r"]\s+$", text[:va]) or
                        re.match(r"^\s+[" + re.escape(COMPOUND) + "]", text[vb:])):
                    raise ValueError("Ambiguous separated sign or compound number")
                if not re.search(r"(?<!\w)" + re.escape(spec["unit"]) + r"(?!\w)", text[a:b]):
                    raise ValueError("Unit not present in quoted context")
            elif (va and (text[va-1].isalnum() or text[va-1] == "_") or
                  vb < len(text) and (text[vb].isalnum() or text[vb] == "_")):
                raise ValueError("Value is a partial text token")
            anchor = {"structure_record_id": sid, "page": span["page"],
                      "block_id": span["block_id"], "quote": text[a:b]}
        field_entity = dict(entity)
        if spec["pin"] is not None:
            field_entity["pin"] = spec["pin"]
        fields.append({"entity": field_entity, "field": spec["field"], "category": spec["category"],
                       "value": answer["value"], "unit": spec["unit"] if anchor else None,
                       "conditions": {}, "evidence": anchor, "assessment": "extracted",
                       "value_state": answer["state"], "reason": "Model candidate; conditions and semantic ownership unresolved. " + answer["reason"],
                       "supporting_evidence": [], "semantic_binding": None})
    payload = {"schema_version": 3, "set_id": VERSION + "/" + eb.identity({"task": task, "response": original_response}),
               "structure_record_id": sid, "source_sha256": source["sha256"], "fields": fields}
    eb.validate_assertions(root, payload)
    report = {"adapter": VERSION, "task_sha256": eb.identity(task), "response_sha256": eb.identity(original_response),
              "assertions_sha256": eb.identity(payload), "implementation_sha256": kb.file_digest(Path(__file__)),
              "contract_sha256": kb.file_digest(SCHEMA), "structure_record_id": sid,
              "structure_sha256": eb.load_record(root, sid)[0]["sha256"],
              "semantic_checks": eb.assertion_semantics(root, payload), "limitations": LIMITS}
    if locator is not None:
        report["quote_locator"] = locator
    return payload, report


def receive(root, task, response):
    """Check current ancestry and write under one lock; invalid inputs write no records.

    Two immutable records, not a transaction: interruption may leave an inert run
    without assertions. Retrying identical content is content-addressed/idempotent.
    """
    root = Path(root).resolve()
    if sys.platform == "win32" and (root.drive.upper() != "D:" or Path(tempfile.gettempdir()).drive.upper() != "D:"):
        raise ValueError("Store and temporary directory must be on D:; load project-env.ps1")
    eb.require_write_scope(root)
    task, response = copy.deepcopy(task), copy.deepcopy(response)
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            payload, report = prepare(root, task, response)
            visible = {r["record_id"] for r in eb.active_records(eb.verified_records(root))}
            if task["structure_record_id"] not in visible:
                raise ValueError("Source structure or ancestor is no longer current")
            parent = eb.load_record(root, task["structure_record_id"])[0]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "receipt.json"
            path.write_bytes(eb.encode({"task": task, "response": response, "report": report}))
            run_id = kb._add(root, path, "run://" + payload["set_id"], kind="pipeline-run",
                             derived_from=parent["record_id"], license=parent["license"])
            path.write_bytes(eb.encode(payload))
            record_id = kb._add(root, path, "assertions://" + payload["set_id"], kind="field-assertions",
                                derived_from=parent["record_id"], license=parent["license"],
                                metadata={"dependency_record_ids": [run_id]})
    return {"ok": True, "record_id": record_id, "run_record_id": run_id,
            "assessment": "extracted", "semantic_checks": report["semantic_checks"], "limitations": LIMITS}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=kb.DEFAULT_ROOT)
    parser.add_argument("--task", type=Path, required=True)
    parser.add_argument("--response", type=Path, required=True)
    args = parser.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        result = receive(args.root, read_input(args.task), read_input(args.response))
    except Exception as exc:
        print(eb.encode({"ok": False, "error": type(exc).__name__, "message": str(exc)}).decode())
        return 1
    print(eb.encode(result).decode())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
