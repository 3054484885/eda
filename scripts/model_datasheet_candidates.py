"""Model-backed datasheet claim candidates, separate from importable assertions."""

from __future__ import annotations

from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re
from typing import Any, Callable, Mapping

from jsonschema import Draft202012Validator

import evidence_base as eb
import field_semantics as fs
import structure_chunks as sc
from llm_provider import ChatCompletionRequest, build_untrusted_evidence_messages, complete_json
import llm_provider


ADAPTER = "model-datasheet-candidate-v1"
SCHEMA_PATH = Path(__file__).resolve().parents[1] / "knowledge/schemas/model-datasheet-proposal-v1.schema.json"
MODEL_OUTPUT_SCHEMA: dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object", "additionalProperties": False, "required": ["fields"],
    "properties": {"fields": {"type": "array", "maxItems": 256, "items": {
        "type": "object", "additionalProperties": False,
        "required": ["field", "category", "value_state", "value", "unit", "conditions", "evidence_refs"],
        "properties": {
            "field": {"type": "string", "minLength": 1, "maxLength": 160},
            "category": {"enum": ["absolute-maximum", "recommended", "typical", "pin", "package", "reference-circuit", "other"]},
            "value_state": {"enum": ["candidate", "unknown", "conflict"]},
            "value": {"type": ["string", "null"], "maxLength": 512},
            "unit": {"type": ["string", "null"], "maxLength": 32},
            "conditions": {"type": "object", "maxProperties": 32, "additionalProperties": {"type": ["string", "number", "boolean"]}},
            "evidence_refs": {"type": "array", "maxItems": 16, "uniqueItems": True, "items": {"type": "string", "pattern": "^E[0-9]{4}$"}}
        },
        "allOf": [
            {"if": {"properties": {"value_state": {"const": "candidate"}}}, "then": {"properties": {"value": {"type": "string"}, "unit": {"type": "string"}, "evidence_refs": {"minItems": 1}}}},
            {"if": {"properties": {"value_state": {"enum": ["unknown", "conflict"]}}}, "then": {"properties": {"value": {"type": "null"}, "unit": {"type": "null"}}}}
        ]
    }}}
}
LIMITATIONS = [
    "Model output is an unverified candidate, not engineering truth or an importable field-assertions set",
    "No OCR, image understanding, circuit recognition, cross-page reasoning, unit conversion, or EDA action",
    "Schema validation and source quote anchoring do not establish semantic correctness or model accuracy",
    "Only exact source metadata is used for manufacturer, MPN, package, and revision; missing identity remains null",
]


def _bounded_evidence(document: Mapping[str, Any], structure_id: str, max_chars: int, max_items: int):
    evidence, anchors, omitted, used, sequence = [], {}, [], 0, 0
    for page in document["pages"]:
        blocks = [*page["blocks"], *page["tables"]]
        for block in blocks:
            quote = sc.block_text(block)
            if not isinstance(quote, str) or not quote.strip():
                continue
            sequence += 1
            ref = f"E{sequence:04d}"
            if len(evidence) >= max_items or used + len(quote) > max_chars:
                omitted.append(ref)
                continue
            entry = {"evidence_ref": ref, "page": page["page"], "block_id": block["id"], "text": quote}
            evidence.append(entry)
            anchors[ref] = {"structure_record_id": structure_id, "page": page["page"],
                            "block_id": block["id"], "quote": quote, "role": "model-cited-source"}
            used += len(quote)
    return evidence, anchors, omitted


def _norm_text(value: str) -> str:
    return " ".join(value.split()).casefold()


def _exact_literal(value: str, quote: str) -> bool:
    # Keep case (mV != MV) and prevent 3.6 matching 13.6 or V matching VDD.
    literal = " ".join(value.split())
    return bool(literal and re.search(r"(?<![\w.])" + re.escape(literal) + r"(?![\w.])",
                                     " ".join(quote.split())))


def _digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    allow_nan=False, separators=(",", ":")).encode()).hexdigest()


def _check_model_content(content: Mapping[str, Any], anchors: Mapping[str, Mapping[str, Any]]):
    Draft202012Validator(MODEL_OUTPUT_SCHEMA).validate(content)
    prepared = []
    for item in content["fields"]:
        if not item["field"].strip():
            raise ValueError("Field name must not be blank")
        refs = item["evidence_refs"]
        if any(ref not in anchors for ref in refs):
            raise ValueError("Model cited an unknown or out-of-request evidence reference")
        state, value, unit = item["value_state"], item["value"], item["unit"]
        conditions = item["conditions"]
        if any(not key.strip() or not isinstance(v, (str, int, float, bool)) for key, v in conditions.items()):
            raise ValueError("Model conditions contain unsupported values")
        if state == "candidate":
            if unit not in fs.UNITS and unit != "":
                raise ValueError("Model proposed a unit outside the supported exact unit vocabulary")
            quotes = [anchors[ref]["quote"] for ref in refs]
            if not any(_exact_literal(str(value), quote) for quote in quotes):
                raise ValueError("Claimed candidate value is not present in a cited source block")
            if unit and not any(_exact_literal(unit, quote) for quote in quotes):
                raise ValueError("Claimed unit is not present in a cited source block")
            if item["category"] == "pin" and not refs:
                raise ValueError("Pin candidate requires source evidence")
        elif state == "unknown":
            if refs:
                raise ValueError("Unknown must not imply evidence of absence or non-connect")
        elif state == "conflict":
            if len(refs) < 2:
                raise ValueError("Conflict requires at least two distinct cited source blocks")
        if state == "candidate" and item["category"] == "pin" and str(value).strip().casefold() in {"nc", "n/c", "no connect", "no-connect", "not connected"}:
            source_text = " ".join(_norm_text(anchors[ref]["quote"]) for ref in refs)
            if not re.search(r"\bn/?c\b|\bno[ -]+connect(?:ion)?\b|\bnot[ -]+connected\b", source_text, re.I):
                raise ValueError("NC requires explicit source wording in cited evidence")
        for key, condition_value in conditions.items():
            if not isinstance(condition_value, str):
                raise ValueError("Condition values must remain exact source text")
            normalized_pair = _norm_text(f"{key}: {condition_value}")
            if not refs or not any(normalized_pair in _norm_text(anchors[ref]["quote"]) for ref in refs):
                raise ValueError("Condition must be explicitly present in cited source text")
        prepared.append(item)
    return prepared


def propose(root, structure_id: str, *, endpoint: str, model: str, api_key: str | None = None,
            allow_remote: bool = False, max_context_chars: int = 24_000, max_evidence_items: int = 128,
            timeout_seconds: float = 60, provider: Callable[[ChatCompletionRequest], Any] | None = None):
    """Return a candidate proposal. Never imports assertions or writes EDA/store data."""
    if not isinstance(max_context_chars, int) or not 256 <= max_context_chars <= 100_000:
        raise ValueError("max_context_chars must be in [256, 100000]")
    if not isinstance(max_evidence_items, int) or not 1 <= max_evidence_items <= 512:
        raise ValueError("max_evidence_items must be in [1, 512]")
    document, source = eb.load_structure(Path(root), structure_id)
    structure_record, structure_path = eb.load_record(Path(root), structure_id)
    evidence, anchors, omitted = _bounded_evidence(document, structure_id, max_context_chars, max_evidence_items)
    messages = []
    if not evidence:
        content = {"fields": []}
        model_name, usage, request_id = None, None, None
    else:
        metadata = source.get("metadata", {})
        task = (
            "提取数据手册中可直接由所给文本支持的参数/引脚/封装/参考电路候选。"
            "只输出符合 JSON Schema 的对象。只能填写 evidence_refs，不得输出页码、块ID、引文、"
            "MPN、封装或修订的猜测；来源未提供的身份字段由系统保留为 null。"
            "candidate 必须逐字可在所引用块中找到数值和单位；缺失信息用 unknown，不得由遗漏推断 absent/NC；"
            "NC 仅可在来源有明确 NC/no-connect 文本时作为普通待审候选并引用它。"
            "冲突必须列为 conflict 并引用至少两个来源块。不得合并 typical、recommended 和 absolute maximum。"
            "不得输出置信度，不得声称已验证、可用于计算或已编辑 EDA。"
        )
        payload_evidence = {"document_metadata_exact": {k: metadata.get(src_key) for k, src_key in
            (("manufacturer", "manufacturer"), ("mpn", "mpn"), ("package", "package"), ("document_revision", "revision"))},
            "evidence": evidence}
        messages = build_untrusted_evidence_messages(task, [payload_evidence])
        request = ChatCompletionRequest(endpoint=endpoint, model=model, messages=messages,
            json_schema=MODEL_OUTPUT_SCHEMA, timeout_seconds=timeout_seconds, api_key=api_key, allow_remote=allow_remote)
        result = (provider or complete_json)(request)
        content = result.content if hasattr(result, "content") else result
        model_name = getattr(result, "model", None)
        usage = getattr(result, "usage", None)
        request_id = getattr(result, "request_id", None)
    fields = _check_model_content(content, anchors)
    # Merge duplicate claims only as an explicit conflict; never pick a winner.
    grouped = defaultdict(list)
    for item in fields:
        grouped[(item["field"].strip().casefold(), item["category"],
                 json.dumps(item["conditions"], sort_keys=True, ensure_ascii=False))].append(item)
    merged = []
    source_metadata = source.get("metadata", {})
    entity = {"manufacturer": source_metadata.get("manufacturer") or None,
              "mpn": source_metadata.get("mpn") or None, "package": source_metadata.get("package") or None,
              "document_revision": source_metadata.get("revision") or None}
    identity_status = eb.assertion_identity({"entity": entity}, source, 3)
    for group in grouped.values():
        if len(group) == 1:
            item = group[0]
            mapped_evidence = [dict(anchors[ref], role="context") for ref in item["evidence_refs"]]
            first_evidence = mapped_evidence[0] if mapped_evidence else None
            semantic_field = {"field": item["field"], "category": item["category"], "value": item["value"],
                "unit": item["unit"], "conditions": item["conditions"], "assessment": "extracted",
                "value_state": "unknown" if item["value_state"] == "unknown" else "known",
                "evidence": first_evidence, "supporting_evidence": mapped_evidence[1:], "semantic_binding": None}
            semantic_diagnostics = fs.check(semantic_field, 3, document, identity_status)
            if semantic_diagnostics["state"] == "contradicted":
                raise ValueError("Candidate contradicts source support rules")
            merged.append({"field": item["field"], "category": item["category"], "value_state": item["value_state"],
                "value": item["value"], "unit": item["unit"], "conditions": item["conditions"],
                "assessment": "extracted", "review_state": "requires-review",
                "evidence": [dict(anchors[ref]) for ref in item["evidence_refs"]],
                "semantic_diagnostics": semantic_diagnostics})
        else:
            refs = list(dict.fromkeys(ref for item in group for ref in item["evidence_refs"]))
            values = {(item["value_state"], item["value"], item["unit"]) for item in group}
            if len(values) > 1 and refs:
                first = group[0]
                merged.append({"field": first["field"], "category": first["category"], "value_state": "conflict",
                    "value": None, "unit": None, "conditions": first["conditions"], "assessment": "extracted", "review_state": "requires-review",
                    "evidence": [dict(anchors[ref]) for ref in refs],
                    "semantic_diagnostics": {"state": "conflict", "reason": "Multiple model claims disagree; no value selected",
                                             "alternatives": group}})
            else:
                raise ValueError("Duplicate model field claims are ambiguous; request must be revised")
    raw_metadata = source.get("metadata", {})
    identity = {"manufacturer": raw_metadata.get("manufacturer") or None, "mpn": raw_metadata.get("mpn") or None,
                "package": raw_metadata.get("package") or None, "document_revision": raw_metadata.get("revision") or None}
    structure_bytes = structure_path.read_bytes()
    run = {"invoked": bool(evidence), "requested_model": model, "reported_model": model_name,
           "request_id": request_id, "usage": usage,
           "max_source_chars": max_context_chars, "max_evidence_items": max_evidence_items,
           "source_chars_sent": sum(len(item["text"]) for item in evidence),
           "timeout_seconds": timeout_seconds, "allow_remote": allow_remote,
           "messages_sha256": _digest(messages), "evidence_sha256": _digest(evidence),
           "output_schema_sha256": _digest(MODEL_OUTPUT_SCHEMA), "response_sha256": _digest(content),
           "implementation_sha256": {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in
               (("candidate", Path(__file__)), ("provider", Path(llm_provider.__file__)),
                ("semantics", Path(fs.__file__)), ("proposal_schema", SCHEMA_PATH))}}
    proposal = {"schema_version": 1, "proposal_id": ADAPTER + "/" + eb.identity({"structure": structure_id, "fields": merged,
                "run": run}),
        "status": "unsupported" if not merged and not evidence else "conflict" if any(x["value_state"] == "conflict" for x in merged) else "candidates" if any(x["value_state"] == "candidate" for x in merged) else "unknown",
        "source": {"structure_record_id": structure_id, "structure_sha256": hashlib.sha256(structure_bytes).hexdigest(),
                   "source_record_id": source["record_id"], "source_sha256": source["sha256"]},
        "identity": identity, "fields": merged, "omissions": omitted, "run": run,
        "limitations": [*LIMITATIONS, "Context budget counts source quote characters only, not prompt/schema/JSON overhead or tokens"]}
    Draft202012Validator(eb.read_json(SCHEMA_PATH)).validate(proposal)
    return proposal
