"""Visual PDF reference circuit candidates; never an EDA write or approval.

The model may describe observed symbols/pins without physical pin numbers.
Local IDs are graph handles, never inferred library or package identities.
"""
from __future__ import annotations

import copy
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import sys
from typing import Any, Callable

from jsonschema import Draft202012Validator

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts import llm_provider as lp
from scripts import visual_evidence as ve

SCHEMA_PATH = Path(__file__).resolve().parents[1] / "knowledge/schemas/model-circuit-output-v1.schema.json"
TASK = (
    "识别所给数据手册原图中明确可见的参考电路，输出符合Schema的候选图。"
    "排除仅封装引脚图、时序图和框图；无法确定则unknown，无法处理则unsupported，并说明unresolved。"
    "id仅是本次图内句柄；原图未标位号、值、引脚编号或名称时用null，不得按常识补编号或器件库UUID。"
    "每个器件、引脚、电路和网络都须引用P页ID与未旋转PDF points区域bbox[x0,y0,x1,y1]。"
    "连接仅记录原图明确支持的候选，交叉不等于连接；每脚最多一个网络。"
    "看不清的连接用unknown，不得把遗漏当NC；nc仅在原图明确标注时提出，unconnected仅在图中明确不接线时提出。"
    "不合并不同电路或仅同名的网络；不输出审核者、置信度、工程通过或EDA动作。"
    "所有电路均为局部候选，不能宣称完整；列出未决事项、未覆盖边界和识别限制。"
)


def digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                     separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def validate_graph(content: Any, manifest: dict[str, Any], schema: dict[str, Any]):
    """Validate references and graph consistency, NOT the image's meaning."""
    Draft202012Validator(schema).validate(content)
    if content["status"] == "candidates":
        if not content["circuits"]:
            raise ValueError("candidates requires a nonempty circuit list")
    elif content["circuits"] or not content["unresolved"]:
        raise ValueError("unknown/unsupported requires no circuits and an explanation")
    pages = {page["evidence_id"]: page for page in manifest["pages"]}

    def evidence(rows):
        seen = set()
        for row in rows:
            if row["page_ref"] not in pages:
                raise ValueError("Model cited a page that was not supplied")
            box = row["bbox"]
            bounds = pages[row["page_ref"]]["bbox"]
            if any(type(x) not in (int, float) or not math.isfinite(x) for x in box):
                raise ValueError("Nonfinite or nonnumeric evidence coordinates")
            if not (bounds[0] <= box[0] < box[2] <= bounds[2]
                    and bounds[1] <= box[1] < box[3] <= bounds[3]):
                raise ValueError("Evidence region is empty, reversed or outside supplied page")
            key = (row["page_ref"], *box)
            if key in seen:
                raise ValueError("Duplicate evidence region")
            seen.add(key)

    circuit_ids = set()
    for circuit in content["circuits"]:
        if circuit["id"] in circuit_ids:
            raise ValueError("Duplicate circuit ID")
        circuit_ids.add(circuit["id"])
        evidence(circuit["evidence"])
        components, refs, pins = set(), set(), {}
        for component in circuit["components"]:
            if component["id"] in components:
                raise ValueError("Duplicate component ID")
            components.add(component["id"])
            if component["refdes"] is not None:
                if component["refdes"] in refs:
                    raise ValueError("Duplicate observed component reference")
                refs.add(component["refdes"])
            evidence(component["evidence"])
            numbers = set()
            for pin in component["pins"]:
                key = (component["id"], pin["id"])
                if key in pins:
                    raise ValueError("Duplicate local pin ID")
                if pin["number"] is not None:
                    if pin["number"] in numbers:
                        raise ValueError("Duplicate observed pin number")
                    numbers.add(pin["number"])
                pins[key] = pin
                evidence(pin["evidence"])
        nets, membership = set(), set()
        for net in circuit["nets"]:
            if net["id"] in nets:
                raise ValueError("Duplicate net ID")
            nets.add(net["id"])
            evidence(net["evidence"])
            for member in net["members"]:
                key = (member["component_id"], member["pin_id"])
                if key not in pins:
                    raise ValueError("Net endpoint references an unknown component or pin")
                if key in membership:
                    raise ValueError("Pin occurs more than once in net membership")
                if pins[key]["connection_state"] != "connected":
                    raise ValueError("Unknown/NC/unconnected pin cannot belong to a net")
                membership.add(key)
        if any((pin["connection_state"] == "connected") != (key in membership)
               for key, pin in pins.items()):
            raise ValueError("Connected pin is missing explicit net membership")
    # Blank labels are missing information, not legitimate exact identities.
    def nonblank(value):
        if isinstance(value, str) and not value.strip():
            raise ValueError("Blank model strings must be null or explained as unknown")
        if isinstance(value, dict):
            for item in value.values():
                nonblank(item)
        elif isinstance(value, list):
            for item in value:
                nonblank(item)
    nonblank(content)


def propose(pdf_bytes: bytes, pages: list[int], *, endpoint: str, model: str,
            api_key: str | None = None, allow_remote: bool = False,
            dpi: int = 120, timeout_seconds: float = 60,
            provider: Callable | None = None) -> dict[str, Any]:
    """Call one vision provider; return private runtime candidate data in memory.

    Caller-injected providers are trusted code but their result is still checked.
    No store mutation and no implicit component library/pin mapping is performed.
    """
    schema_bytes = SCHEMA_PATH.read_bytes()
    schema = json.loads(schema_bytes)
    messages, manifest = ve.build_visual_messages(pdf_bytes, pages, task=TASK, dpi=dpi)
    request = lp.ChatCompletionRequest(endpoint=endpoint, model=model, messages=messages,
        json_schema=schema, api_key=api_key, allow_remote=allow_remote,
        timeout_seconds=timeout_seconds)
    # Validate even when a provider is injected. No network call occurs here.
    lp._validate_request(request)
    result = (provider or lp.complete_json)(request)
    if not isinstance(result, lp.ChatCompletionResult):
        raise ValueError("Circuit provider must return ChatCompletionResult")
    # Isolate the proposal from a provider retaining mutable references.
    content = copy.deepcopy(result.content)
    validate_graph(content, manifest, schema)
    run = {"execution": "injected-provider" if provider else "compatible-service",
        "requested_model": model, "reported_model": result.model,
        "request_id": result.request_id, "usage": copy.deepcopy(result.usage),
        "allow_remote": allow_remote, "timeout_seconds": timeout_seconds,
        "messages_sha256": digest(messages), "manifest_sha256": digest(manifest),
        "schema_sha256": hashlib.sha256(schema_bytes).hexdigest(),
        "response_sha256": digest(content),
        "implementation_sha256": {name: hashlib.sha256(Path(module.__file__).read_bytes()).hexdigest()
            for name, module in (("provider", lp), ("visual", ve))}}
    run["implementation_sha256"]["candidate"] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    bundle = {"schema_version": 1, "adapter": "model-circuit-candidate-v1",
        "assessment": "extracted", "review_state": "requires-review",
        "engineering_verified": False, "coverage": "partial-unverified",
        "source": manifest, "proposal": content, "run": run,
        "limitations": [
            "Graph/schema/bbox checks do not establish visual, electrical or source identity correctness",
            "No OCR accuracy, independent labels, physical pin mapping, library binding, EDA write or simulation acceptance",
            "NC and unconnected are model claims requiring source review; all unresolved boundaries remain unverified",
            "Private runtime proposal, not an importable authoritative record or an approved drawing input",
        ]}
    bundle["proposal_id"] = "model-circuit-candidate-v1/" + digest(bundle)
    return bundle


def main():
    """Explicit service invocation; private output is restricted to fresh runtime dirs."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, required=True)
    parser.add_argument("--pages", type=int, nargs="+", required=True)
    parser.add_argument("--endpoint", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--key-env", default="EDA_MODEL_API_KEY")
    parser.add_argument("--allow-remote", action="store_true")
    parser.add_argument("--dpi", type=int, default=120)
    parser.add_argument("--timeout-seconds", type=float, default=60)
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    run, source = args.run_dir.resolve(), args.pdf.resolve()
    checkout = Path(__file__).resolve().parents[1]
    if (not run.is_relative_to(checkout / ".runtime") or run == checkout / ".runtime"
            or run.exists() or (sys.platform == "win32" and
                (run.drive.upper() != "D:" or source.drive.upper() != "D:"))):
        parser.error("Use a D: source PDF and a fresh directory inside checkout .runtime")
    # Claim the destination before a model call. Never accidentally repeat a paid
    # call merely because an output directory already exists.
    run.mkdir(parents=True, exist_ok=False)
    try:
        with source.open("rb") as stream:
            pdf_bytes = stream.read(ve.MAX_PDF_BYTES + 1)
        proposal = propose(pdf_bytes, args.pages, endpoint=args.endpoint, model=args.model,
            api_key=os.environ.get(args.key_env), allow_remote=args.allow_remote,
            dpi=args.dpi, timeout_seconds=args.timeout_seconds)
        (run / "proposal.json").write_text(json.dumps(proposal, ensure_ascii=False, indent=2,
                                                      allow_nan=False), encoding="utf-8")
        receipt = {"ok": True, "proposal_id": proposal["proposal_id"],
            "status": proposal["proposal"]["status"], "circuits": len(proposal["proposal"]["circuits"]),
            "source_sha256": proposal["source"]["source_sha256"],
            "engineering_verified": False, "store_mutated": False, "eda_write": "not-run"}
    except Exception as exc:
        # Neither provider bodies, source contents, endpoint nor credentials are
        # exposed in errors. Failed calls are not retried or recorded as unknown.
        receipt = {"ok": False, "error": type(exc).__name__,
            "message": "Circuit candidate run failed; not retried. No engineering approval or EDA write."}
    (run / "receipt.json").write_text(json.dumps(receipt, indent=2), encoding="utf-8")
    print(json.dumps(receipt, ensure_ascii=False, indent=2))
    return 0 if receipt["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
