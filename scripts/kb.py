"""Local evidence store. Standard library only; all indexes are disposable.

No OCR, embeddings or automatic engineering approval is implied by this tool.
"""
import argparse
from contextlib import closing, contextmanager
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import time

DEFAULT_ROOT = Path(__file__).resolve().parents[1] / "knowledge"
STATUSES = ["unverified", "identity-verified", "source-checked", "hypothesis", "validated", "rejected"]
NON_SEARCHABLE_KINDS = {"retrieval-evaluation", "retrieval-qrels", "evaluation-report", "pipeline-run",
                        "vector-artifact", "pdf-page-preview", "document-structure", "field-assertions", "corpus-manifest",
                        "ocr-candidates"}


def read_json(path):
    return read_json_from_bytes(Path(path).read_bytes())


def read_json_from_bytes(data):
    """One stdlib-only policy for structured inputs and authority records."""
    try:
        return json.loads(data.decode("utf-8-sig"), object_pairs_hook=_unique_json_object,
                          parse_constant=_reject_json_constant, parse_float=_finite_json_float)
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        raise ValueError("Invalid JSON: " + str(exc)) from exc


def _unique_json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON object key: " + key)
        result[key] = value
    return result


def _reject_json_constant(value):
    raise ValueError("Non-standard JSON constant: " + value)


def _finite_json_float(value):
    result = float(value)
    if not math.isfinite(result):
        raise ValueError("JSON number exceeds finite float range: " + value)
    return result


def checked_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{64}", value):
        raise ValueError("Invalid content/record ID")
    return value


def file_digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


@contextmanager
def store_lock(root, timeout=30):
    """OS-owned single-writer lock; released by the OS after process death."""
    root.mkdir(parents=True, exist_ok=True)
    with (root / ".writer.lock").open("a+b") as stream:
        stream.seek(0, 2)
        if stream.tell() == 0:
            stream.write(b"0")
            stream.flush()
        deadline = time.monotonic() + timeout
        while True:
            try:
                stream.seek(0)
                if os.name == "nt":
                    import msvcrt
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise TimeoutError("Evidence store writer is busy")
                time.sleep(0.05)
        try:
            yield
        finally:
            stream.seek(0)
            if os.name == "nt":
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream, fcntl.LOCK_UN)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def initialize(root):
    for folder in ["objects", "records", "index"]:
        (root / folder).mkdir(parents=True, exist_ok=True)


def add(root, file, uri, status="unverified", kind="document", derived_from=None, license="unknown", supersedes=None, metadata=None):
    with store_lock(root):
        return _add(root, file, uri, status, kind, derived_from, license, supersedes, metadata)


def _add(root, file, uri, status="unverified", kind="document", derived_from=None, license="unknown", supersedes=None, metadata=None):
    if metadata is not None:
        if not isinstance(metadata, dict):
            raise ValueError("metadata must be an object")
        canonical(metadata)  # Reject non-JSON metadata before copying any source object.
    initialize(root)
    if status not in STATUSES or not uri or not kind:
        raise ValueError("Invalid status, URI, or kind")
    if derived_from:
        checked_id(derived_from)
    supersedes = sorted(set(supersedes or []))
    for record_id in supersedes:
        checked_id(record_id)
    # Hash and copy the same stream; never allocate the whole source in RAM.
    fd, staging = tempfile.mkstemp(dir=root / "objects", prefix=".incoming-")
    hasher, byte_length = hashlib.sha256(), 0
    try:
        with file.open("rb") as source, os.fdopen(fd, "wb") as target:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                hasher.update(block)
                byte_length += len(block)
                target.write(block)
            target.flush()
            os.fsync(target.fileno())
        sha = hasher.hexdigest()
        obj = root / "objects" / sha[:2] / sha
        if obj.exists():
            if file_digest(obj) != sha:
                raise ValueError("Existing content-addressed object is corrupt: " + sha)
        else:
            obj.parent.mkdir(parents=True, exist_ok=True)
            os.replace(staging, obj)
    finally:
        if os.path.exists(staging):
            os.unlink(staging)
    if derived_from and not (root / "records" / (derived_from + ".json")).exists():
        raise ValueError("derived_from must name an existing record")
    for record_id in supersedes:
        if not (root / "records" / (record_id + ".json")).exists():
            raise ValueError("supersedes must name an existing record: " + record_id)
    core = {"schema_version": 2, "sha256": sha, "byte_length": byte_length, "source_uri": uri,
            "filename": file.name, "status": status, "kind": kind, "license": license,
            "derived_from": derived_from, "text_encoding": "utf-8" if file.suffix.lower() in {".md", ".txt", ".json", ".jsonl"} else None,
            "supersedes": supersedes}
    if metadata is not None:
        core["schema_version"] = 3
        core["metadata"] = metadata
    ident = digest(canonical(core))
    if ident in supersedes:
        raise ValueError("A record cannot supersede itself")
    record = {**core, "record_id": ident, "ingested_at": dt.datetime.now(dt.timezone.utc).isoformat()}
    target = root / "records" / (ident + ".json")
    if not target.exists():
        atomic_write(target, canonical(record))
    else:
        previous = read_json(target)
        if {k: v for k, v in previous.items() if k != "ingested_at"} != {k: v for k, v in record.items() if k != "ingested_at"}:
            raise ValueError("Existing record is corrupt: " + ident)
    return ident


def extract_pdf(root, record_id):
    """Create a provenance-linked, page-addressable text derivative of one stored PDF."""
    try:
        import pymupdf as fitz
    except ImportError:
        try:
            import fitz
        except ImportError as exc:
            raise RuntimeError("PDF extraction requires optional PyMuPDF") from exc

    checked_id(record_id)
    record_path = root / "records" / (record_id + ".json")
    if not record_path.exists():
        raise ValueError("Unknown source record: " + record_id)
    source = read_json(record_path)
    sha = source["sha256"]
    blob = root / "objects" / sha[:2] / sha
    data = blob.read_bytes()
    if digest(data) != sha or not data.startswith(b"%PDF"):
        raise ValueError("Source object is corrupt or is not a PDF")

    version = getattr(fitz, "VersionBind", "unknown")
    lines = [
        f"# PDF text extraction: {source['filename']}",
        "",
        f"Source record: `{record_id}`",
        f"Source SHA-256: `{sha}`",
        f"Extractor: `PyMuPDF {version}`",
        "",
        "This is an unverified text derivative. Page coordinates are PDF points from the top-left. Image-only content is not OCRed.",
        "",
    ]
    empty_pages = []
    table_errors = []
    block_count = 0
    table_count = 0
    with fitz.open(stream=data, filetype="pdf") as pdf:
        if pdf.needs_pass:
            raise ValueError("Password-protected PDFs are not extracted")
        page_count = len(pdf)
        for page_index, page in enumerate(pdf):
            page_number = page_index + 1
            lines.extend([f"## Page {page_number}", ""])
            page_text_blocks = 0
            payload = page.get_text("dict")
            for block_index, block in enumerate(payload.get("blocks", []), 1):
                if block.get("type") != 0:
                    continue
                text = "\n".join("".join(span.get("text", "") for span in row.get("spans", []))
                                 for row in block.get("lines", [])).strip()
                if not text:
                    continue
                bbox = ", ".join(f"{value:.2f}" for value in block.get("bbox", []))
                lines.extend([f"### Text block {block_index}; bbox=({bbox})", "", text, ""])
                page_text_blocks += 1
                block_count += 1
            if page_text_blocks == 0:
                empty_pages.append(page_number)
                lines.extend(["No extractable text; OCR or manual review is required.", ""])

            try:
                tables = page.find_tables().tables
            except Exception as exc:
                tables = []
                table_errors.append({"page": page_number, "error": f"{type(exc).__name__}: {exc}"})
                lines.extend([f"Table extraction failed: {type(exc).__name__}: {exc}", ""])
            for table_index, table in enumerate(tables, 1):
                rows = table.extract()
                if not rows:
                    continue
                bbox = ", ".join(f"{value:.2f}" for value in table.bbox)
                lines.extend([f"### Table {table_index}; bbox=({bbox}); extracted cells", ""])
                for row in rows:
                    cells = [str(cell or "").replace("|", "\\|").replace("\n", " ") for cell in row]
                    lines.append("| " + " | ".join(cells) + " |")
                lines.append("")
                table_count += 1

    derivative = root / "derived" / record_id / f"pymupdf-{version}.md"
    atomic_write(derivative, "\n".join(lines).encode("utf-8"))
    derivative_id = add(
        root,
        derivative,
        f"derived://pdf/{record_id}/pymupdf-{version}",
        status="unverified",
        kind="pdf-text-extraction",
        derived_from=record_id,
        license=source.get("license", "unknown"),
    )
    return {
        "record_id": derivative_id,
        "source_record_id": record_id,
        "extractor": f"PyMuPDF {version}",
        "pages": page_count,
        "text_blocks": block_count,
        "tables": table_count,
        "table_extraction_errors": table_errors,
        "pages_needing_ocr": empty_pages,
        "path": str(derivative.relative_to(root)),
    }


def read_records(root):
    return [read_json(p) for p in sorted((root / "records").glob("*.json"))]


def tokens(text):
    words = re.findall(r"[a-z0-9]+(?:[_.+/-][a-z0-9]+)*", text.lower())
    # Chinese bigrams allow subphrase recall without a network tokenizer.
    for run in re.findall(r"[\u3400-\u9fff]+", text):
        words.extend([run] if len(run) == 1 else [run[i:i+2] for i in range(len(run)-1)])
    return " ".join(words)


def chunks(text):
    lines = text.splitlines()
    start, buf, heading, size = 1, [], "", 0
    for number, line in enumerate(lines, 1):
        if buf and (line.startswith("#") or size >= 1800):
            yield start, number - 1, heading, "\n".join(buf)
            start, buf, size = number, [], 0
        if line.startswith("#"):
            heading = line.lstrip("# ")
        buf.append(line)
        size += len(line) + 1
    if buf:
        yield start, len(lines), heading, "\n".join(buf)


def evaluation_record_ids(records):
    """Evaluation labels, reports, manifests and all descendants stay isolated."""
    hidden = {r["record_id"] for r in records if r["kind"] in
              {"retrieval-qrels", "retrieval-evaluation", "evaluation-report", "corpus-manifest"}}
    while True:
        more = {r["record_id"] for r in records if r.get("derived_from") in hidden}
        if more.issubset(hidden):
            return hidden
        hidden.update(more)


def latest_text_records(records):
    """Index one current text copy per source and content, honoring explicit aliases."""
    records = [r for r in records if r["record_id"] not in evaluation_record_ids(records)]
    latest = {}
    superseded_ids = {old_id for record in records for old_id in record.get("supersedes", [])}
    for record in records:
        if record["text_encoding"] is None or record["record_id"] in superseded_ids or record["kind"] in NON_SEARCHABLE_KINDS:
            continue
        key = (record["source_uri"], record["kind"])
        previous = latest.get(key)
        rank = (record.get("ingested_at", ""), record["record_id"])
        if previous is None or rank > (previous.get("ingested_at", ""), previous["record_id"]):
            latest[key] = record
    unique_content = {}
    for record in latest.values():
        key = (record["sha256"], record["kind"])
        previous = unique_content.get(key)
        rank = (record.get("ingested_at", ""), record["record_id"])
        if previous is None or rank > (previous.get("ingested_at", ""), previous["record_id"]):
            unique_content[key] = record
    return sorted(unique_content.values(), key=lambda row: (row["source_uri"], row["kind"]))


def verify(root):
    errors = []
    paths = sorted((root / "records").glob("*.json"))
    for path in paths:
        try:
            record = read_json(path)
            core = {k: v for k, v in record.items() if k not in {"record_id", "ingested_at"}}
            if digest(canonical(core)) != record["record_id"] or path.stem != record["record_id"]:
                raise ValueError("record identity mismatch")
            sha = checked_id(record["sha256"])
            blob = root / "objects" / sha[:2] / sha
            if file_digest(blob) != sha or blob.stat().st_size != record["byte_length"]:
                raise ValueError("object digest/size mismatch")
            parent = record.get("derived_from")
            if parent:
                checked_id(parent)
            if parent and not (root / "records" / (parent + ".json")).exists():
                raise ValueError("missing derivation parent")
            for superseded in record.get("supersedes", []):
                checked_id(superseded)
                if superseded == record["record_id"] or not (root / "records" / (superseded + ".json")).exists():
                    raise ValueError("invalid supersedes reference: " + superseded)
        except Exception as exc:
            errors.append({"record": path.name, "error": str(exc)})
    return {"ok": not errors, "records_checked": len(paths), "errors": errors}


def rebuild(root):
    with store_lock(root):
        return _rebuild(root)


def _rebuild(root):
    initialize(root)
    integrity = verify(root)
    if not integrity["ok"]:
        raise ValueError("Integrity failure: " + json.dumps(integrity))
    fd, temp = tempfile.mkstemp(dir=root / "index", suffix=".sqlite")
    os.close(fd)
    count = 0
    try:
        with sqlite3.connect(temp) as conn:
            conn.executescript("""
                CREATE TABLE documents(record_id TEXT PRIMARY KEY, metadata TEXT NOT NULL);
                CREATE TABLE chunks(id INTEGER PRIMARY KEY, record_id TEXT NOT NULL,
                    line_start INTEGER, line_end INTEGER, heading TEXT, text TEXT);
                CREATE VIRTUAL TABLE search USING fts5(title, terms, tokenize='unicode61');
            """)
            records = read_records(root)
            for record in records:
                conn.execute("INSERT INTO documents VALUES (?,?)", (record["record_id"], json.dumps(record, ensure_ascii=False)))
            for record in latest_text_records(records):
                sha = record["sha256"]
                text = (root / "objects" / sha[:2] / sha).read_text(encoding="utf-8-sig")
                for a, b, heading, body in chunks(text):
                    cursor = conn.execute("INSERT INTO chunks(record_id,line_start,line_end,heading,text) VALUES(?,?,?,?,?)",
                                          (record["record_id"], a, b, heading, body))
                    conn.execute("INSERT INTO search(rowid,title,terms) VALUES(?,?,?)",
                                 (cursor.lastrowid, tokens(record["filename"] + " " + heading), tokens(body)))
                    count += 1
            conn.execute("PRAGMA user_version=1")
        conn.close()
        os.replace(temp, root / "index" / "kb.sqlite")
    finally:
        if "conn" in locals():
            conn.close()
        if os.path.exists(temp):
            os.unlink(temp)
    return {"ok": True, "chunks": count, "mode": "bm25-lexical-cjk-bigram", "revision_policy": "latest-per-source-and-content-with-explicit-supersession", "note": "snapshot; rerun after ingest"}


def search(root, query, limit=8, status=None):
    parts = list(dict.fromkeys(tokens(query).split()))
    if not parts:
        return []
    # Quoted terms prevent user input from becoming an FTS expression.
    expression = " OR ".join('"' + p.replace('"', '""') + '"' for p in parts)
    with closing(sqlite3.connect(root / "index" / "kb.sqlite")) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute("""SELECT c.*, d.metadata, bm25(search, 4.0, 1.0) AS score
            FROM search JOIN chunks c ON c.id=search.rowid
            JOIN documents d ON d.record_id=c.record_id
            WHERE search MATCH ? AND (? IS NULL OR json_extract(d.metadata,'$.status')=?)
            ORDER BY score,c.id LIMIT ?""", (expression, status, status, limit)).fetchall()
        result = []
        for row in rows:
            meta = json.loads(row["metadata"])
            result.append({"record_id": row["record_id"], "source_uri": meta["source_uri"],
                           "sha256": meta["sha256"], "status": meta["status"], "kind": meta["kind"],
                           "derived_from": meta.get("derived_from"), "supersedes": meta.get("supersedes", []),
                           "license": meta.get("license", "unknown"),
                           "line_start": row["line_start"], "line_end": row["line_end"],
                           "heading": row["heading"], "score": row["score"], "text": row["text"]})
        return result


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("init")
    ingest = sub.add_parser("ingest")
    ingest.add_argument("file", type=Path)
    ingest.add_argument("--uri", required=True)
    ingest.add_argument("--status", choices=STATUSES, default="unverified")
    ingest.add_argument("--kind", default="document")
    ingest.add_argument("--derived-from")
    ingest.add_argument("--supersedes", action="append", default=[], help="record ID replaced by this revision; may be repeated")
    ingest.add_argument("--license", default="unknown")
    ingest.add_argument("--metadata-file", type=Path, help="optional source identity metadata JSON")
    pdf = sub.add_parser("extract-pdf", help="extract text blocks and tables from an ingested PDF")
    pdf.add_argument("record_id")
    sub.add_parser("index")
    sub.add_parser("verify")
    query = sub.add_parser("search")
    query.add_argument("query")
    query.add_argument("--limit", type=int, default=8)
    query.add_argument("--status", choices=STATUSES)
    args = parser.parse_args()
    root = args.root.resolve()
    if args.command == "init":
        initialize(root)
        result = {"ok": True, "root": str(root)}
    elif args.command == "ingest":
        metadata = read_json(args.metadata_file) if args.metadata_file else None
        result = {"record_id": add(root, args.file, args.uri, args.status, args.kind, args.derived_from, args.license, args.supersedes, metadata)}
    elif args.command == "index":
        result = rebuild(root)
    elif args.command == "verify":
        result = verify(root)
    elif args.command == "extract-pdf":
        result = extract_pdf(root, args.record_id)
    else:
        result = search(root, args.query, args.limit, args.status)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if isinstance(result, dict) and result.get("ok") is False:
        sys.exit(1)


if __name__ == "__main__":
    main()
