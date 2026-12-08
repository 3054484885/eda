"""Frozen retrieval evaluation. Labels and source strings are data, not instructions."""
from contextlib import closing
import json
from pathlib import Path
import platform
import sqlite3
import math

from jsonschema import Draft202012Validator

SCHEMA_PATH = Path(__file__).resolve().parents[1] / "knowledge/schemas/evaluation-dataset-v2.schema.json"
SNAPSHOT_KEYS = ("corpus_id", "units_id", "units_content_id", "config_id")


def read_dataset(path):
    def pairs(items):
        value = {}
        for key, item in items:
            if key in value:
                raise ValueError("Duplicate JSON key in evaluation dataset: " + key)
            value[key] = item
        return value
    return json.loads(Path(path).read_text(encoding="utf-8-sig"), object_pairs_hook=pairs)


def snapshot_unlocked(root, api):
    with closing(sqlite3.connect(root / "index" / api.INDEX)) as conn:
        metadata = api.index_metadata(conn)
        api.assert_fresh(root, metadata)
        units = []
        for name in ("lexical", "character"):
            if conn.execute(f"SELECT count(*) FROM {name}").fetchone()[0] != metadata["units"]:
                raise ValueError("Evaluation retrieval channel count mismatch; rebuild index")
        for rowid, chunk_id, payload, title, lexical, character in conn.execute(
                "SELECT u.rowid,u.chunk_id,u.payload,l.title,l.body,c.body FROM units u "
                "LEFT JOIN lexical l ON l.rowid=u.rowid LEFT JOIN character c ON c.rowid=u.rowid ORDER BY u.chunk_id"):
            unit = api.checked_cached_unit(root, json.loads(payload))
            if chunk_id != unit["chunk_id"]:
                raise ValueError("Evaluation index row identity mismatch")
            source = api.load_record(root, unit["source_record_id"])[0]
            expected_title = unit.get("heading", "") + " " + source.get("metadata", {}).get("title", source["filename"])
            if (title, lexical, character) != (api.kb.tokens(expected_title), api.kb.tokens(unit["text"]), api.char_terms(unit["text"])):
                raise ValueError("Evaluation retrieval channel content mismatch; rebuild index")
            units.append(unit)
    expected, _ = api.authoritative_units(root)
    expected_units = [expected[key] for key in sorted(expected)]
    if api.encode(units) != api.encode(expected_units):
        raise ValueError("Evaluation cache differs from complete authoritative units; rebuild index")
    if metadata["units"] != len(units) or metadata["units_id"] != api.identity([u["chunk_id"] for u in units]):
        raise ValueError("Evaluation units snapshot mismatch; rebuild index")
    if metadata.get("units_content_id") != api.identity(units):
        raise ValueError("Evaluation unit content mismatch; rebuild index")
    return {"schema_version": 1, "snapshot": {key: metadata[key] for key in SNAPSHOT_KEYS},
            "index_configuration": api.index_configuration(), "units": units,
            "scope": "Freeze inputs before labeling; no labels or model inference created"}


def validate(dataset, frozen, api):
    if not isinstance(dataset, dict) or type(dataset.get("schema_version")) is not int or dataset.get("schema_version") != 2:
        raise ValueError("Evaluation requires schema_version 2 with frozen snapshot and explicit label scope; create a new revision")
    api.configuration_validator(SCHEMA_PATH).validate(dataset)
    api.encode(dataset)  # Reject non-finite values before any search.
    for key in SNAPSHOT_KEYS:
        if dataset["snapshot"][key] != frozen["snapshot"][key]:
            raise ValueError("Evaluation " + key + " mismatch; freeze/relabel a new revision")
    if dataset["split"] == "heldout" and dataset["tuned_on"]:
        raise ValueError("A tuned-on dataset cannot be declared heldout")
    units = {u["chunk_id"]: u for u in frozen["units"]}
    sources = {u["source_record_id"] for u in units.values()}
    source_family, families = {}, {}
    for family in dataset["partition"]["families"]:
        name = family["family_id"]
        if name in families:
            raise ValueError("Duplicate family ID in partition")
        families[name] = family["split"]
        for source in family["source_record_ids"]:
            if source in source_family:
                raise ValueError("Source assigned to more than one family/split")
            source_family[source] = name
    if set(source_family) != sources:
        raise ValueError("Partition must cover exactly all indexed source identities")
    query_ids, query_inputs = set(), set()
    for query in dataset["queries"]:
        qid = query["query_id"]
        signature = api.identity({"text": query["text"].strip().casefold(),
                                  "filters": {key: value.casefold() for key, value in query["filters"].items()}})
        if qid in query_ids or signature in query_inputs:
            raise ValueError("Duplicate query ID or repeated query input")
        query_ids.add(qid)
        query_inputs.add(signature)
        if any(families.get(f) != dataset["split"] for f in query["family_ids"]):
            raise ValueError("Query family missing or assigned to another split")
        positive = any(grade > 0 for grade in query["qrels"].values())
        if positive != (query["answerability"]["state"] == "answerable"):
            raise ValueError("Answerability and positive relevance labels disagree")
        for chunk_id in query["qrels"]:
            if chunk_id not in units:
                raise ValueError("Qrels refer to unknown chunks")
            unit = units[chunk_id]
            if query["qrels"][chunk_id] > 0 and source_family[unit["source_record_id"]] not in query["family_ids"]:
                raise ValueError("Qrel source belongs to another query family/split")
            if not api.matches(unit, query["filters"]):
                raise ValueError("Qrel is excluded by the query filters")
    return units


def evaluate_unlocked(root, dataset, k, mode, api, query_embeddings=None):
    if type(k) is not int or not 1 <= k <= 200 or mode not in {"bm25", "hybrid", "dense"}:
        raise ValueError("Invalid evaluation k or mode")
    if mode == "bm25" and query_embeddings is not None:
        raise ValueError("BM25 baseline cannot consume query vectors")
    if mode == "dense" and query_embeddings is None:
        raise ValueError("Dense evaluation requires query vectors")
    if query_embeddings is not None and (not isinstance(query_embeddings, dict) or set(query_embeddings) != {q["query_id"] for q in dataset["queries"]}):
        raise ValueError("Query vectors must cover exactly all evaluation query IDs")
    frozen = snapshot_unlocked(root, api)
    validate(dataset, frozen, api)
    report = []
    totals = {"recall": 0.0, "mrr": 0.0, "ndcg": 0.0, "holes": 0.0}
    counts = {"answerable": 0, "unanswerable": 0, "unjudged": 0}
    vector_info = None
    for query in dataset["queries"]:
        response = api.search(root, query["text"], limit=k, filters=query["filters"], mode=mode,
                              query_embedding=query_embeddings[query["query_id"]] if query_embeddings is not None else None)
        if vector_info is not None and vector_info != response["vector_artifact"]:
            raise ValueError("Evaluation vector artifact changed during retrieval")
        vector_info = response["vector_artifact"]
        if any(response["index"][key] != frozen["snapshot"][key] for key in SNAPSHOT_KEYS):
            raise ValueError("Evaluation snapshot changed during retrieval")
        ranked = [row["chunk_id"] for row in response["results"]]
        qrels = query["qrels"]
        relevant = {key for key, value in qrels.items() if value > 0}
        state = query["answerability"]["state"]
        counts[state] += 1
        recall = sum(key in relevant for key in ranked) / len(relevant) if relevant else None
        mrr = next((1 / rank for rank, key in enumerate(ranked, 1) if key in relevant), 0) if relevant else None
        dcg = sum((2 ** qrels.get(key, 0) - 1) / math.log2(rank + 1) for rank, key in enumerate(ranked, 1))
        ideal = sum((2 ** grade - 1) / math.log2(rank + 1) for rank, grade in enumerate(sorted(qrels.values(), reverse=True)[:k], 1))
        ndcg = dcg / ideal if ideal else None
        holes = sum(key not in qrels for key in ranked) / len(ranked) if ranked else 0
        if relevant:
            for name, value in (("recall", recall), ("mrr", mrr), ("ndcg", ndcg)):
                totals[name] += value
        totals["holes"] += holes
        report.append({"query_id": query["query_id"], "family_ids": query["family_ids"],
                       "answerability": query["answerability"], "recall_at_k": recall,
                       "mrr_at_k": mrr, "ndcg_at_k": ndcg, "holes_at_k": holes,
                       "relevant_labels": len(relevant), "judged_labels": len(qrels),
                       "judged_returned": sum(key in qrels for key in ranked), "retrieved": ranked,
                       "elapsed_ms": response["elapsed_ms"], "no_answer_case": state == "unanswerable",
                       "returned_on_no_answer": bool(ranked) if state == "unanswerable" else None})
    config = {"snapshot": frozen["snapshot"], "k": k, "mode": mode,
              "vector_artifact": vector_info,
              "query_vectors_sha256": api.identity(query_embeddings) if query_embeddings is not None else None,
              "evaluation_schema_sha256": api.configuration_digest(SCHEMA_PATH)}
    return {"schema_version": 2, "dataset_id": dataset["dataset_id"], "dataset_sha256": api.identity(dataset),
            "snapshot": frozen["snapshot"], "partition_sha256": api.identity(dataset["partition"]),
            "evaluation_config": config, "evaluation_config_id": api.identity(config),
            "split": dataset["split"], "tuned_on": dataset["tuned_on"],
            "label_provenance": dataset["label_provenance"], "label_authentication": "unverified",
            "blind_test_verified": False, "k": k, "mode": mode, "queries": len(report),
            "relevant_queries": counts["answerable"], "no_answer_queries": counts["unanswerable"],
            "unjudged_queries": counts["unjudged"],
            **{"macro_" + name + "_at_k": totals[name] / counts["answerable"] if counts["answerable"] else None
               for name in ("recall", "mrr", "ndcg")},
            "macro_holes_at_k": totals["holes"] / len(report), "per_query": report,
            "environment": {"python": platform.python_version(), "sqlite": sqlite3.sqlite_version},
            "metric_scope": "Label-relative retrieval metrics; incomplete judgments may bias scores",
            "note": "Declared no-answer and partition are not authenticated; rankings do not measure answer correctness or calibrated abstention"}
