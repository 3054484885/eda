"""Run, archive and reconstruct datasheet model proposals without EDA writes."""
from __future__ import annotations

import argparse
from dataclasses import asdict
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace

from jsonschema import Draft202012Validator, ValidationError

import evidence_base as eb
import kb
import llm_provider as lp
import model_datasheet_candidates as candidates
from native_stat_candidates import project_path, limited_bytes, strict_json

ADAPTER = "model-candidate-run-v1"
MAX_RUN_BYTES = 8 * 1024 * 1024
SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/model-candidate-run-v1.schema.json"


def _eligible(root, structure_id, allow_historical=False):
    records = eb.verified_records(root)
    if structure_id in kb.evaluation_record_ids(records):
        raise ValueError("Evaluation data cannot be used as datasheet evidence")
    if not allow_historical and structure_id not in {r["record_id"] for r in eb.active_records(records)}:
        raise ValueError("Source structure or ancestor is no longer active")
    return eb.load_structure(root, structure_id)


def generate(root, structure_id, *, endpoint, model, api_key=None, allow_remote=False,
             max_context_chars=24000, max_evidence_items=128, timeout_seconds=60, provider=None):
    root = project_path(root)
    with eb.verification_scope(root):
        _eligible(root, structure_id)
    exchange = None

    def capture(request):
        nonlocal exchange
        result = (provider or lp.complete_json)(request)
        if not isinstance(result, lp.ChatCompletionResult):
            raise ValueError("Run provider must return ChatCompletionResult")
        exchange = {"messages": list(request.messages), "json_schema": request.json_schema,
                    "response": asdict(result)}
        return result

    proposal = candidates.propose(root, structure_id, endpoint=endpoint, model=model, api_key=api_key,
        allow_remote=allow_remote, max_context_chars=max_context_chars, max_evidence_items=max_evidence_items,
        timeout_seconds=timeout_seconds, provider=capture)
    bundle = {"schema_version": 1, "adapter": ADAPTER,
              "execution": "injected-provider" if provider else "compatible-service",
              "proposal": proposal, "exchange": exchange}
    verify_bundle(root, bundle)
    return bundle


def verify_bundle(root, bundle, allow_historical=False):
    """Reconstruct deterministically; never call a service or approve a field."""
    root = project_path(root)
    if type(allow_historical) is not bool:
        raise ValueError("Historical flag must be boolean")
    if len(eb.encode(bundle)) > MAX_RUN_BYTES:
        raise ValueError("Run exceeds byte budget")
    Draft202012Validator(eb.read_json(SCHEMA)).validate(bundle)
    proposal, exchange = bundle["proposal"], bundle["exchange"]
    Draft202012Validator(eb.read_json(candidates.SCHEMA_PATH)).validate(proposal)
    config = proposal["run"]
    with eb.verification_scope(root):
        _eligible(root, proposal["source"]["structure_record_id"], allow_historical)
        if config["invoked"] != (exchange is not None):
            raise ValueError("Invocation/exchange mismatch")
        if exchange is not None:
            if candidates._digest(exchange["messages"]) != config["messages_sha256"]:
                raise ValueError("Model messages fingerprint mismatch")
            if candidates._digest(exchange["json_schema"]) != config["output_schema_sha256"]:
                raise ValueError("Model output schema fingerprint mismatch")
            if candidates._digest(exchange["response"]["content"]) != config["response_sha256"]:
                raise ValueError("Model response fingerprint mismatch")

        def replay(request):
            if exchange is None or request.messages != exchange["messages"] or request.json_schema != exchange["json_schema"]:
                raise ValueError("Reconstructed model request mismatch")
            return SimpleNamespace(**exchange["response"])

        expected = candidates.propose(root, proposal["source"]["structure_record_id"],
            endpoint="http://localhost/replay", model=config["requested_model"],
            allow_remote=config["allow_remote"], max_context_chars=config["max_source_chars"],
            max_evidence_items=config["max_evidence_items"], timeout_seconds=config["timeout_seconds"], provider=replay)
        if eb.encode(expected) != eb.encode(proposal):
            raise ValueError("Proposal reconstruction mismatch; original implementation versions are required")
    return {"ok": True, "reconstructed": True, "status": proposal["status"],
            "proposal_id": proposal["proposal_id"], "fields": len(proposal["fields"]),
            "engineering_verified": False, "historical": allow_historical}


def archive(root, bundle):
    root = project_path(root)
    eb.require_write_scope(root)
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            result = verify_bundle(root, bundle)
            parent_id = bundle["proposal"]["source"]["structure_record_id"]
            parent = eb.load_record(root, parent_id)[0]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "model-candidate-run.json"
            path.write_bytes(eb.encode(bundle))
            record_id = kb._add(root, path, f"run://{ADAPTER}/{eb.identity(bundle)}", kind="pipeline-run",
                derived_from=parent_id, license=parent["license"], metadata={"adapter": ADAPTER})
    return {**result, "run_record_id": record_id, "searchable_fields_created": 0}


def show(root, record_id, allow_historical=False):
    root = project_path(root)
    with eb.verification_scope(root):
        record, path = eb.load_record(root, record_id)
        if record["kind"] != "pipeline-run" or record.get("metadata", {}).get("adapter") != ADAPTER:
            raise ValueError("Expected model candidate run record")
        bundle = strict_json(limited_bytes(path, MAX_RUN_BYTES))
        result = verify_bundle(root, bundle, allow_historical)
        parent_id = bundle["proposal"]["source"]["structure_record_id"]
        parent = eb.load_record(root, parent_id)[0]
        if record["derived_from"] != parent_id or record["license"] != parent["license"]:
            raise ValueError("Run parent or license inheritance mismatch")
        if not allow_historical and record_id not in {r["record_id"] for r in eb.active_records(eb.verified_records(root))}:
            raise ValueError("Run or ancestor is no longer active")
        return {**result, "run_record_id": record_id, "bundle": bundle}


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=kb.DEFAULT_ROOT)
    sub = parser.add_subparsers(dest="command", required=True)
    command = sub.add_parser("generate")
    command.add_argument("structure_id")
    command.add_argument("--endpoint", required=True)
    command.add_argument("--model", required=True)
    command.add_argument("--key-env", default="EDA_MODEL_API_KEY")
    command.add_argument("--allow-remote", action="store_true")
    command.add_argument("--max-context-chars", type=int, default=24000)
    command.add_argument("--max-evidence-items", type=int, default=128)
    command.add_argument("--timeout-seconds", type=float, default=60)
    command = sub.add_parser("show")
    command.add_argument("record_id")
    command.add_argument("--allow-historical", action="store_true")
    command.add_argument("--summary", action="store_true")
    args = parser.parse_args()
    try:
        if args.command == "generate":
            bundle = generate(args.root, args.structure_id, endpoint=args.endpoint, model=args.model,
                api_key=os.environ.get(args.key_env), allow_remote=args.allow_remote,
                max_context_chars=args.max_context_chars, max_evidence_items=args.max_evidence_items,
                timeout_seconds=args.timeout_seconds)
            result = archive(args.root, bundle)
        else:
            result = show(args.root, args.record_id, args.allow_historical)
            if args.summary:
                result.pop("bundle")
    except (ValueError, OSError, KeyError, TypeError, ValidationError, lp.ProviderError) as exc:
        # Validation exceptions can contain private source text; never print them.
        result = {"ok": False, "error": type(exc).__name__,
                  "message": "Model run failed; no engineering approval. Check configuration, evidence and implementation versions."}
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
