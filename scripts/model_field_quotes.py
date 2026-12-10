"""Strict exact-quote locator; no fuzzy repair or semantic validation."""
import copy
from pathlib import Path

from jsonschema import Draft202012Validator

import evidence_base as eb
import kb
import structure_chunks as sc

SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/model-field-quotes-v1.schema.json"
VERSION = "model-field-quotes-v1"


def unique_start(text, fragment):
    """Reject overlapping duplicates as well as absent text; bounded to 2 finds."""
    start = text.find(fragment)
    if not fragment or start < 0:
        raise ValueError("Exact source fragment not found")
    if text.find(fragment, start + 1) >= 0:
        raise ValueError("Ambiguous source fragment; require a longer unique quote")
    return start


def locate(root, task, response):
    # Task/identity/field coverage and numeric guards are enforced by the caller
    # through model_field_candidates.prepare on the resulting positional form.
    import model_field_candidates as mf
    response = copy.deepcopy(response)
    Draft202012Validator(eb.read_json(SCHEMA)).validate(response)
    if type(response["schema_version"]) is not int or len(eb.encode(response)) > mf.MAX_BYTES:
        raise ValueError("Invalid quote response version or size")
    if response["task_sha256"] != eb.identity(task):
        raise ValueError("Response/task identity mismatch")
    doc, source = eb.load_structure(root, task["structure_record_id"])
    if source["sha256"] != task["source_sha256"]:
        raise ValueError("Task/source hash mismatch")
    result = {**response, "kind": "model-field-response"}
    result["fields"] = []
    for answer in response["fields"]:
        item = copy.deepcopy(answer)
        if answer["state"] == "known":
            evidence = answer["evidence"]
            if type(evidence["page"]) is not int:
                raise ValueError("Source page must be an integer")
            page = next((p for p in doc["pages"] if p["page"] == evidence["page"]), None)
            block = next((b for b in page["blocks"] + page["tables"] if b["id"] == evidence["block_id"]), None) if page else None
            if block is None:
                raise ValueError("Missing source page or block")
            text, quote = sc.block_text(block), evidence["quote"]
            start = unique_start(text, quote)
            offset = unique_start(quote, answer["value"])
            item["evidence"] = {"page": evidence["page"], "block_id": evidence["block_id"],
                                "start": start, "end": start + len(quote),
                                "value_start": start + offset, "value_end": start + offset + len(answer["value"])}
        result["fields"].append(item)
    return result, {"adapter": VERSION, "implementation_sha256": kb.file_digest(Path(__file__)),
                    "contract_sha256": kb.file_digest(SCHEMA), "normalized_response_sha256": eb.identity(result),
                    "normalization": "Unique exact source substring only; no whitespace or semantic repair"}
