"""Versioned vector exchange checks. Does not run models or trust cache claims."""
import json
from pathlib import Path

SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/semantic-artifact-v2.schema.json"


def text_hash(text, api):
    return api.hashlib.sha256(text.encode("utf-8")).hexdigest()


def encoder_identity(data, api):
    if data["encoder_id"] != api.identity(data["encoder"]):
        raise ValueError("Encoder configuration identity mismatch")


def validate_corpus(data, metadata, units, api):
    version = data.get("schema_version", 1)
    if type(version) is not int or version not in {1, 2}:
        raise ValueError("Unsupported vector artifact version")
    if version == 2:
        api.configuration_validator(SCHEMA).validate(data)
        if data["kind"] != "corpus-vectors":
            raise ValueError("Expected corpus vectors")
        encoder_identity(data, api)
    keys = ("corpus_id", "units_id", "units_content_id", "config_id") if version == 2 else ("corpus_id", "units_id")
    for key in keys:
        if data.get(key) != metadata[key]:
            raise ValueError("Vectors belong to a different " + key + " snapshot")
    if not isinstance(data.get("model"), str) or not data["model"] or not data.get("model_revision"):
        raise ValueError("Embedding model and immutable revision required")
    if version == 2 and (data["model"], data["model_revision"]) != (data["encoder"]["model"], data["encoder"]["model_revision"]):
        raise ValueError("Vector model and encoder identity disagree")
    dimension = data["dimension"]
    if type(dimension) is not int or not 1 <= dimension <= 16384:
        raise ValueError("Invalid embedding dimension")
    if version == 2 and dimension != data["encoder"]["dimension"]:
        raise ValueError("Encoder dimension mismatch")
    seen = set()
    for row in data["vectors"]:
        cid = row["chunk_id"]
        if cid not in units or cid in seen:
            raise ValueError("Unknown or duplicate vector chunk ID")
        seen.add(cid)
        api.checked_vector(row["vector"], dimension)
        if version == 2 and row["input_sha256"] != text_hash(units[cid]["text"], api):
            raise ValueError("Vector input text identity mismatch")
    if not seen:
        raise ValueError("Empty embedding artifact")
    if version == 2 and seen != set(units):
        raise ValueError("Complete vector coverage required")
    return seen


def validate_query(query, text, corpus, api):
    if corpus.get("schema_version", 1) == 2:
        api.configuration_validator(SCHEMA).validate(query)
        if query["kind"] != "query-vector":
            raise ValueError("Expected query vector")
        encoder_identity(query, api)
        if query["encoder_id"] != corpus["encoder_id"] or api.encode(query["encoder"]) != api.encode(corpus["encoder"]):
            raise ValueError("Incompatible query encoder configuration")
        if query["input_sha256"] != text_hash(text, api):
            raise ValueError("Query text identity mismatch")
    elif query.get("schema_version", 1) != 1:
        raise ValueError("Cannot use v2 query with legacy vectors")
    if (query.get("model"), query.get("model_revision")) != (corpus["model"], corpus["model_revision"]):
        raise ValueError("Stale vectors or incompatible query model revision")
    return api.checked_vector(query["vector"], corpus["dimension"])


def load_verified(root, conn, metadata, api):
    data = api.reval.read_dataset(root / "index/vectors.json")
    payload_id = api.identity(data)
    # Archived bytes, not a self-declared digest, authorize this disposable cache.
    record_id = None
    for record in api.active_records(api.verified_records(root)):
        if record["kind"] != "vector-artifact":
            continue
        declared = record.get("metadata", {}).get("vector_payload_sha256")
        if declared is not None and declared != payload_id:
            continue
        _, path = api.load_record(root, record["record_id"])
        if api.encode(api.reval.read_dataset(path)) == api.encode(data):
            record_id = record["record_id"]
            break
    if record_id is None:
        raise ValueError("Vector cache does not match immutable vector artifact; reimport")
    units = {u["chunk_id"]: u for u in api.checked_cache(root, conn)}
    seen = validate_corpus(data, metadata, units, api)
    return data, units, {"record_id": record_id, "payload_sha256": payload_id,
                         "encoder_id": data.get("encoder_id"), "vectors": len(seen),
                         "total_units": len(units), "coverage": len(seen) / len(units),
                         "contract": "v2" if data.get("schema_version") == 2 else "legacy-v1"}
