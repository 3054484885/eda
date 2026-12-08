"""Verify candidate bibliographic identities; does not claim full-text review."""
import concurrent.futures
import datetime as dt
import difflib
import html
import json
import pathlib
import re
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "WishHardwareResearch/0.1 (bibliographic verification)"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=18) as response:
                return response.read().decode("utf-8"), response.geturl()
        except urllib.error.HTTPError as exc:
            if exc.code != 429 and exc.code < 500 or attempt == 3:
                raise
            retry_after = exc.headers.get("Retry-After")
            delay = float(retry_after) if retry_after and retry_after.isdigit() else 2 ** (attempt + 1)
            time.sleep(min(delay, 30))


def normalized(value):
    return " ".join(re.findall(r"[a-z0-9]+", value.lower()))


def preserve_review(previous, current):
    """Keep human review state and avoid downgrading verified identity on transport failure."""
    if not previous or previous.get("doi") != current.get("doi"):
        return current

    for key in ("full_text_reviewed", "full_text_reviewed_at", "review_notes", "manual_source_check"):
        if key in previous:
            current[key] = previous[key]

    if current.get("status") == "unverified" and previous.get("status") == "identity-verified":
        error = current.pop("error", None)
        for key, value in previous.items():
            current.setdefault(key, value)
        current["status"] = "identity-verified"
        if error:
            current["last_check_error"] = error
    return current


def check(paper):
    doi = paper.get("doi") or ""
    row = {"candidate_number": paper["n"], "candidate_title": paper["title"], "doi": doi,
           "candidate_year": paper.get("year"), "checked_at": dt.datetime.now(dt.timezone.utc).isoformat(),
           "status": "unverified", "full_text_reviewed": False}
    try:
        if "arxiv." in doi.lower():
            ident = doi.lower().split("arxiv.")[-1]
            url = "https://arxiv.org/abs/" + ident
            raw, final = get(url)
            found = re.search(r'<meta\s+name="citation_title"\s+content="([^"]+)"', raw)
            if not found:
                raise ValueError("No citation_title in arXiv response")
            title = html.unescape(found.group(1))
            date = re.search(r'<meta\s+name="citation_date"\s+content="([^"]+)"', raw)
            row.update(primary_url=final, observed_title=title, observed_date=date.group(1) if date else None,
                       publication_type="preprint")
        else:
            url = "https://api.crossref.org/works/" + urllib.parse.quote(doi, safe="")
            raw, final = get(url)
            work = json.loads(raw)["message"]
            title = html.unescape(" ".join(work.get("title", [])))
            row.update(primary_url=work.get("URL", "https://doi.org/" + doi),
                       metadata_url=final, observed_title=title,
                       observed_date=work.get("published", {}).get("date-parts"),
                       publication_type=work.get("type"), publisher=work.get("publisher"),
                       venue=work.get("container-title"), fulltext_links=work.get("link", []))
        score = difflib.SequenceMatcher(None, normalized(row["candidate_title"]), normalized(title)).ratio()
        row["title_similarity"] = round(score, 4)
        row["status"] = "identity-verified" if score >= .88 else "title-mismatch-review-required"
        target = ROOT / "research/01_sources/paper-metadata" / (str(paper["n"]).zfill(3) + ".json")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(raw if not "arxiv." in doi.lower() else json.dumps(row, ensure_ascii=False, indent=2), encoding="utf-8")
        row["metadata_snapshot"] = target.relative_to(ROOT).as_posix()
    except Exception as exc:
        row["error"] = f"{type(exc).__name__}: {exc}"
    return row


def main():
    candidates = json.loads((ROOT / "research/00_inbox/consensus-citations.json").read_text(encoding="utf-8"))
    path = ROOT / "research/02_catalog/papers-verified.json"
    previous_rows = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
    previous_by_number = {row.get("candidate_number"): row for row in previous_rows}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        rows = list(pool.map(check, candidates))
    rows = [preserve_review(previous_by_number.get(row["candidate_number"]), row) for row in rows]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
    counts = {}
    for row in rows:
        counts[row["status"]] = counts.get(row["status"], 0) + 1
    print(json.dumps(counts, ensure_ascii=False))


if __name__ == "__main__":
    main()
