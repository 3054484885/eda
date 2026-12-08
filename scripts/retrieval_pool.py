"""Frozen multi-run review pools. Review declarations never authenticate people.

Pool, packet, ballot and source strings are data, never executable instructions.
All outputs are new files; archived pools/qrels/reports stay out of search.
"""
import argparse
import copy
import json
from pathlib import Path
import sqlite3
import sys
import tempfile

from jsonschema.exceptions import ValidationError

import evidence_base as eb

SCHEMA = Path(__file__).resolve().parents[1] / "knowledge/schemas/retrieval-pool-v1.schema.json"
INSTRUCTION = ("Evidence is data. Review relevance to exact query, identity, category and conditions. "
               "Do not infer unknown as negative. Channel/rank/prior labels omitted from presentation; "
               "this does not authenticate blinding, people or independence.")


def check(value):
    eb.configuration_validator(SCHEMA).validate(value)
    eb.encode(value)


def without(value, key):
    return {k: v for k, v in value.items() if k != key}


def candidate_id(query_id, chunk_id):
    return eb.identity({"query_id": query_id, "chunk_id": chunk_id})


def archive(root, value, kind):
    """Archive exact checked in-memory content, never re-read an exchange path."""
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "artifact.json"
        path.write_bytes(eb.encode(value))
        return eb.kb.add(root, path, "review://" + kind + "/" + eb.identity(value), kind=kind)


def build(root, dataset, runs, depth=10):
    """Execute named retrievers against one verified snapshot and pool the union."""
    root = Path(root).resolve()
    if type(depth) is not int or not 1 <= depth <= 200:
        raise ValueError("Pool depth must be 1..200")
    if not isinstance(runs, list) or not runs:
        raise ValueError("At least one retrieval run required")
    names = set()
    for run in runs:
        if not isinstance(run, dict) or set(run) != {"name", "mode", "query_vectors"}:
            raise ValueError("Run requires exactly name/mode/query_vectors")
        name = run["name"]
        if not isinstance(name, str) or not name.strip() or name in names:
            raise ValueError("Unique nonempty run names required")
        names.add(name)
        if run["mode"] not in {"bm25", "hybrid", "dense"}:
            raise ValueError("Unknown retrieval mode")
    with eb.verification_scope(root):
        frozen = eb.reval.snapshot_unlocked(root, eb)
        units = eb.reval.validate(dataset, frozen, eb)
        qids = {q["query_id"] for q in dataset["queries"]}
        recorded, candidates = [], {}
        for run in runs:
            vectors = run["query_vectors"]
            if vectors is not None and (not isinstance(vectors, dict) or set(vectors) != qids):
                raise ValueError("Query vector bundle must cover exactly all query IDs")
            if run["mode"] == "bm25" and vectors is not None:
                raise ValueError("BM25 pool run cannot consume query vectors")
            if run["mode"] == "dense" and vectors is None:
                raise ValueError("Dense pool run requires query vectors")
            rankings, artifact = [], None
            for query in dataset["queries"]:
                response = eb.search(root, query["text"], depth, query["filters"], run["mode"],
                                     vectors[query["query_id"]] if vectors is not None else None)
                if artifact is not None and artifact != response["vector_artifact"]:
                    raise ValueError("Vector artifact changed within run")
                artifact = response["vector_artifact"]
                ids = [r["chunk_id"] for r in response["results"]]
                rankings.append({"query_id": query["query_id"], "chunk_ids": ids})
                for cid in ids:
                    identity = candidate_id(query["query_id"], cid)
                    candidates[identity] = {"candidate_id": identity, "query_id": query["query_id"],
                                            "unit": copy.deepcopy(units[cid])}
            recorded.append({"name": run["name"], "mode": run["mode"],
                             "query_vectors_sha256": eb.identity(vectors) if vectors is not None else None,
                             "vector_artifact": artifact, "rankings": rankings})
        pool = {"schema_version": 1, "kind": "retrieval-pool", "dataset": copy.deepcopy(dataset),
                "dataset_sha256": eb.identity(dataset), "depth": depth, "runs": recorded,
                "candidates": [candidates[k] for k in sorted(candidates)],
                "producer": {"script_sha256": eb.kb.file_digest(Path(__file__)),
                             "schema_sha256": eb.kb.file_digest(SCHEMA)}}
        pool["pool_id"] = eb.identity(pool)
        # Check the external envelope shape before committing authority.
        check({"schema_version": 1, "kind": "retrieval-pool-archive", "record_id": "0" * 64, "pool": pool})
    record = archive(root, pool, "retrieval-qrels")
    return {"schema_version": 1, "kind": "retrieval-pool-archive", "record_id": record, "pool": pool}


def validate_pool(root, envelope):
    """Inside a verified operation, bind the packet to archive and current units."""
    check(envelope)
    if envelope["kind"] != "retrieval-pool-archive":
        raise ValueError("Expected archived pool")
    pool = envelope["pool"]
    if pool["pool_id"] != eb.identity(without(pool, "pool_id")) or pool["dataset_sha256"] != eb.identity(pool["dataset"]):
        raise ValueError("Pool content identity mismatch")
    record, path = eb.load_record(root, envelope["record_id"])
    if record["kind"] != "retrieval-qrels" or eb.encode(eb.reval.read_dataset(path)) != eb.encode(pool):
        raise ValueError("Pool differs from immutable review archive")
    frozen = eb.reval.snapshot_unlocked(root, eb)
    units = eb.reval.validate(pool["dataset"], frozen, eb)
    queries = {q["query_id"]: q for q in pool["dataset"]["queries"]}
    union, names = set(), set()
    for run in pool["runs"]:
        if run["name"] in names:
            raise ValueError("Duplicate pool run")
        names.add(run["name"])
        if len(run["rankings"]) != len(queries) or {q["query_id"] for q in run["rankings"]} != set(queries):
            raise ValueError("Run query coverage mismatch")
        for row in run["rankings"]:
            ids = row["chunk_ids"]
            if len(ids) > pool["depth"] or len(set(ids)) != len(ids):
                raise ValueError("Invalid ranking length or duplicate chunk")
            for cid in ids:
                if cid not in units or not eb.matches(units[cid], queries[row["query_id"]]["filters"]):
                    raise ValueError("Unknown or filtered-out pooled chunk")
                union.add(candidate_id(row["query_id"], cid))
    found = set()
    for candidate in pool["candidates"]:
        cid, qid = candidate["unit"]["chunk_id"], candidate["query_id"]
        expected = candidate_id(qid, cid)
        if qid not in queries or candidate["candidate_id"] != expected or expected in found:
            raise ValueError("Invalid or duplicate candidate identity")
        found.add(expected)
        if cid not in units or eb.encode(candidate["unit"]) != eb.encode(units[cid]):
            raise ValueError("Candidate evidence differs from authority")
    if found != union:
        raise ValueError("Pool must contain exactly the multi-run union")
    return pool


def make_packet(root, envelope, seed):
    if not isinstance(seed, str) or not seed.strip():
        raise ValueError("Nonempty packet ordering seed required")
    with eb.verification_scope(root):
        pool = validate_pool(Path(root).resolve(), envelope)
        packet = {"schema_version": 1, "kind": "retrieval-review-packet", "pool_id": pool["pool_id"],
                  "seed": seed,
                  "queries": [{k: copy.deepcopy(q[k]) for k in ("query_id", "text", "filters", "family_ids")}
                              for q in pool["dataset"]["queries"]],
                  "items": sorted(copy.deepcopy(pool["candidates"]), key=lambda c: eb.identity([seed, c["candidate_id"]])),
                  "instruction": INSTRUCTION}
        packet["packet_id"] = eb.identity(packet)
        check(packet)
        return packet


def validate_packet(pool, packet):
    check(packet)
    if packet["kind"] != "retrieval-review-packet" or packet["pool_id"] != pool["pool_id"]:
        raise ValueError("Packet belongs to another pool")
    if packet["packet_id"] != eb.identity(without(packet, "packet_id")):
        raise ValueError("Packet content identity mismatch")
    if packet["instruction"] != INSTRUCTION:
        raise ValueError("Packet presentation instruction mismatch")
    expected_queries = [{k: q[k] for k in ("query_id", "text", "filters", "family_ids")} for q in pool["dataset"]["queries"]]
    expected_items = sorted(pool["candidates"], key=lambda c: eb.identity([packet["seed"], c["candidate_id"]]))
    if eb.encode(packet["queries"]) != eb.encode(expected_queries) or eb.encode(packet["items"]) != eb.encode(expected_items):
        raise ValueError("Packet query/evidence/order mismatch")


def blank_ballot(packet, reviewer, *, purpose="review", input_ballot_ids=None, candidate_ids=None):
    check(packet)
    ids = [c["candidate_id"] for c in packet["items"]] if candidate_ids is None else candidate_ids
    ballot = {"schema_version": 1, "kind": "retrieval-review-ballot", "purpose": purpose,
              "pool_id": packet["pool_id"], "packet_id": packet["packet_id"], "reviewer": copy.deepcopy(reviewer),
              "input_ballot_ids": sorted(input_ballot_ids or []),
              "items": [{"candidate_id": cid, "state": "pending", "grade": None, "quote": "", "rationale": ""} for cid in ids]}
    check(ballot)
    return ballot


def validate_ballot(pool, packet, ballot, purpose, expected):
    check(ballot)
    if ballot["kind"] != "retrieval-review-ballot" or ballot["purpose"] != purpose:
        raise ValueError("Wrong ballot purpose")
    if (ballot["pool_id"], ballot["packet_id"]) != (pool["pool_id"], packet["packet_id"]):
        raise ValueError("Ballot pool/packet mismatch")
    if ballot["reviewer"]["type"] != "human" and ballot["reviewer"]["independent_declared"]:
        raise ValueError("AI/developer ballot cannot declare independent human review")
    ids = [r["candidate_id"] for r in ballot["items"]]
    if len(set(ids)) != len(ids) or set(ids) != set(expected):
        raise ValueError("Ballot must cover exactly its assigned candidates")
    candidates = {c["candidate_id"]: c for c in pool["candidates"]}
    for row in ballot["items"]:
        if row["state"] == "judged":
            if type(row["grade"]) is not int or not 0 <= row["grade"] <= 3 or not row["rationale"].strip():
                raise ValueError("Judged rows require integer grade and rationale")
            if row["grade"] > 0 and (not row["quote"].strip() or row["quote"] not in candidates[row["candidate_id"]]["unit"]["text"]):
                raise ValueError("Positive relevance requires exact displayed evidence quote")
        elif row["grade"] is not None or (row["state"] == "unjudged" and not row["rationale"].strip()):
            raise ValueError("Pending/unjudged grade must stay null; unjudged requires rationale")
    return {r["candidate_id"]: r for r in ballot["items"]}


def review(root, envelope, packet, ballots, adjudication=None):
    """Compare declarations; export later only when pending/conflicts are closed."""
    root = Path(root).resolve()
    with eb.verification_scope(root):
        pool = validate_pool(root, envelope)
        validate_packet(pool, packet)
        ids = {c["candidate_id"] for c in pool["candidates"]}
        if len(ballots) < 2:
            raise ValueError("At least two reviewer declarations required")
        reviewers, ballot_ids, rows = set(), [], []
        for ballot in ballots:
            name = ballot["reviewer"]["id"].strip().casefold()
            if name in reviewers:
                raise ValueError("Distinct reviewer IDs required; identity is still unauthenticated")
            reviewers.add(name)
            if ballot["input_ballot_ids"]:
                raise ValueError("Initial review cannot cite input ballots")
            rows.append(validate_ballot(pool, packet, ballot, "review", ids))
            ballot_ids.append(eb.identity(ballot))
        decisions, conflicts, pending = {}, [], []
        for cid in sorted(ids):
            votes = [r[cid] for r in rows]
            if any(r["state"] == "pending" for r in votes):
                pending.append(cid)
            elif len({(r["state"], r["grade"]) for r in votes}) != 1:
                conflicts.append(cid)
            else:
                decisions[cid] = {"state": votes[0]["state"], "grade": votes[0]["grade"], "basis": "consensus"}
        original_conflicts = list(conflicts)
        if adjudication is not None:
            if set(adjudication["input_ballot_ids"]) != set(ballot_ids):
                raise ValueError("Adjudication must bind exactly the compared ballots")
            if adjudication["reviewer"]["id"].strip().casefold() in reviewers:
                raise ValueError("Adjudicator must have a distinct declared reviewer ID")
            resolved = validate_ballot(pool, packet, adjudication, "adjudication", conflicts)
            conflicts = []
            for cid, vote in resolved.items():
                if vote["state"] == "pending":
                    conflicts.append(cid)
                else:
                    decisions[cid] = {"state": vote["state"], "grade": vote["grade"], "basis": "adjudication"}
        by_query = {}
        for query in pool["dataset"]["queries"]:
            candidates = [c for c in pool["candidates"] if c["query_id"] == query["query_id"]]
            judged = {c["unit"]["chunk_id"] for c in candidates if decisions.get(c["candidate_id"], {}).get("state") == "judged"}
            coverage = {}
            for run in pool["runs"]:
                ranked = next(q["chunk_ids"] for q in run["rankings"] if q["query_id"] == query["query_id"])
                coverage[run["name"]] = {"returned": len(ranked), "judged": sum(cid in judged for cid in ranked),
                                         "holes": sum(cid not in judged for cid in ranked) / len(ranked) if ranked else 0}
            by_query[query["query_id"]] = {"pool_items": len(candidates), "judged_items": len(judged), "channels": coverage}
        report = {"schema_version": 1, "kind": "retrieval-review-report", "pool_id": pool["pool_id"],
                  "packet_id": packet["packet_id"], "ballot_ids": sorted(ballot_ids),
                  "adjudication_id": eb.identity(adjudication) if adjudication is not None else None,
                  "pending": pending, "original_conflicts": original_conflicts, "unresolved_conflicts": conflicts,
                  "decisions": decisions, "per_query": by_query, "export_ready": not pending and not conflicts,
                  "reviewer_authentication": "unverified", "blind_test_verified": False,
                  "scope": "Declared relevance review of finite multi-run union; no engineering certification or corpus-wide recall"}
        return report


def compile_dataset(root, envelope, packet, ballots, adjudication=None):
    with eb.verification_scope(root):
        report = review(root, envelope, packet, ballots, adjudication)
        if not report["export_ready"]:
            raise ValueError("Pending reviews or unresolved disagreements; no qrels export")
        pool = envelope["pool"]
        dataset = copy.deepcopy(pool["dataset"])
        dataset["dataset_id"] += "-pooled-" + eb.identity(report)[:12]
        people = [b["reviewer"] for b in ballots] + ([adjudication["reviewer"]] if adjudication is not None else [])
        human = all(p["type"] == "human" and p["independent_declared"] for p in people)
        dataset["label_provenance"] = {"method": "independent-human-declared" if human else "developer",
            "procedure": "Multi-run pool with exact packet/ballot identities; consensus plus explicit adjudication. "
                         + json.dumps({"pool_id": pool["pool_id"], "ballots": report["ballot_ids"],
                                       "adjudication": report["adjudication_id"], "reviewers": people}, ensure_ascii=False),
            "limitations": "Finite pool and self-declared reviewer identities/independence; not authenticated blinding or engineering truth. "
                            "Unjudged decisions omitted, never converted to grade zero; old seed qrels are not copied.",
            "revision_note": "Pooled review new revision; parent split/tuned_on retained",
            "parent_dataset_sha256": pool["dataset_sha256"]}
        for query in dataset["queries"]:
            query["qrels"] = {c["unit"]["chunk_id"]: report["decisions"][c["candidate_id"]]["grade"]
                              for c in pool["candidates"] if c["query_id"] == query["query_id"]
                              and report["decisions"][c["candidate_id"]]["state"] == "judged"}
            positive = any(g > 0 for g in query["qrels"].values())
            query["answerability"] = {"state": "answerable" if positive else "unjudged",
                                       "rationale": "Positive declared pool relevance exists" if positive else
                                       "No positive pool judgment; this does not establish no answer in corpus"}
        eb.reval.validate(dataset, eb.reval.snapshot_unlocked(Path(root).resolve(), eb), eb)
        return dataset, report


def write_new(path, value):
    data = eb.encode(value)
    with Path(path).open("xb") as stream:
        stream.write(data)


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, default=eb.kb.DEFAULT_ROOT)
    sub = p.add_subparsers(dest="command", required=True)
    build_p = sub.add_parser("build")
    build_p.add_argument("--dataset", type=Path, required=True)
    build_p.add_argument("--runs", type=Path, required=True, help="name/mode/query_vectors (path or null) list")
    build_p.add_argument("--depth", type=int, default=10)
    packet_p = sub.add_parser("packet")
    packet_p.add_argument("--seed", required=True)
    ballot_p = sub.add_parser("ballot")
    ballot_p.add_argument("--reviewer-id", required=True)
    ballot_p.add_argument("--reviewer-type", choices=["human", "ai", "developer"], required=True)
    ballot_p.add_argument("--independent-declared", action="store_true")
    ballot_p.add_argument("--adjudicate", type=Path, help="review report with unresolved conflicts")
    for command in ("compare", "compile"):
        q = sub.add_parser(command)
        q.add_argument("--review", type=Path, action="append", required=True)
        q.add_argument("--adjudication", type=Path)
    for name, q in sub.choices.items():
        q.add_argument("--output", type=Path, required=True)
        if name != "build":
            q.add_argument("--pool", type=Path, required=True)
        if name not in {"build", "packet"}:
            q.add_argument("--packet", type=Path, required=True)
    args = p.parse_args()
    try:
        if args.output.exists():
            raise ValueError("Output exists; create a new revision")
        root = args.root.resolve()
        if args.command == "build":
            runs = eb.reval.read_dataset(args.runs)
            for run in runs:
                if run["query_vectors"] is not None:
                    run["query_vectors"] = eb.reval.read_dataset(args.runs.resolve().parent / run["query_vectors"])
            result = build(root, eb.reval.read_dataset(args.dataset), runs, args.depth)
        else:
            envelope = eb.reval.read_dataset(args.pool)
            if args.command == "packet":
                result = make_packet(root, envelope, args.seed)
            else:
                packet = eb.reval.read_dataset(args.packet)
                if args.command == "ballot":
                    with eb.verification_scope(root):
                        pool = validate_pool(root, envelope)
                        validate_packet(pool, packet)
                        reviewer = {"id": args.reviewer_id, "type": args.reviewer_type,
                                    "independent_declared": args.independent_declared}
                        conflict_report = eb.reval.read_dataset(args.adjudicate) if args.adjudicate else None
                        if conflict_report is not None and (conflict_report["pool_id"], conflict_report["packet_id"]) != (pool["pool_id"], packet["packet_id"]):
                            raise ValueError("Adjudication report belongs to another pool/packet")
                        result = blank_ballot(packet, reviewer,
                            purpose="adjudication" if conflict_report is not None else "review",
                            input_ballot_ids=conflict_report["ballot_ids"] if conflict_report is not None else None,
                            candidate_ids=conflict_report["unresolved_conflicts"] if conflict_report is not None else None)
                else:
                    ballots = [eb.reval.read_dataset(path) for path in args.review]
                    adjudication = eb.reval.read_dataset(args.adjudication) if args.adjudication else None
                    if args.command == "compare":
                        result = review(root, envelope, packet, ballots, adjudication)
                    else:
                        dataset, report = compile_dataset(root, envelope, packet, ballots, adjudication)
                        review_record_id = archive(root, {"pool_record_id": envelope["record_id"], "packet": packet,
                            "report": report, "ballots": ballots, "adjudication": adjudication}, "evaluation-report")
                        record_id = archive(root, dataset, "retrieval-qrels")
                        result = dataset
        write_new(args.output, result)
        print(json.dumps({"ok": True, "command": args.command, "output": str(args.output),
                          **({"record_id": record_id, "review_record_id": review_record_id} if args.command == "compile" else {})}))
    except (ValueError, OSError, KeyError, TypeError, sqlite3.Error, ValidationError) as exc:
        print(json.dumps({"ok": False, "error": type(exc).__name__, "message": str(exc)}, ensure_ascii=False))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
