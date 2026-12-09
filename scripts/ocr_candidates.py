"""Produce source-linked OCR candidate records for scanned PDF pages.

OCR is optional, offline at inference time, and never converts its output into
reviewed engineering data. Model files are read only from an explicitly named
local directory after exact size/hash checks.
"""
from __future__ import annotations

import argparse
import copy
import datetime as dt
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import sys
import tempfile
import time

import evidence_base as eb
import kb

ROOT = Path(__file__).resolve().parents[1]
MODEL_MANIFEST = ROOT / "knowledge/config/rapidocr-v1.json"
RUNTIME_CONFIG = ROOT / "knowledge/config/rapidocr-runtime-v1.json"
SCHEMA = ROOT / "knowledge/schemas/ocr-candidates-v1.schema.json"
SCRATCH_ROOT = ROOT / ".runtime/tmp"
COORDINATES = "PDF points; unrotated page; top-left origin; 1-based page"


def file_hash(path: Path) -> str:
    return kb.file_digest(path)


def read_json(path: Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def require_d_drive(path: Path, label: str) -> Path:
    resolved = Path(path).resolve()
    if resolved.drive.upper() != "D:":
        raise ValueError(f"{label} must be on D:")
    return resolved


def scratch_directory() -> Path:
    scratch = require_d_drive(SCRATCH_ROOT, "OCR scratch directory")
    if not scratch.is_relative_to(ROOT.resolve()):
        raise ValueError("OCR scratch directory must stay inside the D: project workspace")
    scratch.mkdir(parents=True, exist_ok=True)
    return scratch


def validate_model_assets(model_dir: Path, manifest: dict | None = None) -> list[dict]:
    manifest = manifest or read_json(MODEL_MANIFEST)
    model_dir = model_dir.resolve(strict=True)
    if not model_dir.is_dir() or model_dir.drive.upper() != "D:":
        raise ValueError("Model directory must be a directory on D:")
    observed = []
    for item in manifest["assets"]:
        unresolved = model_dir / item["path"]
        if unresolved.is_symlink():
            raise ValueError("OCR model asset cannot be a symlink: " + item["path"])
        path = unresolved.resolve(strict=True)
        if not path.is_relative_to(model_dir) or not path.is_file():
            raise ValueError("OCR model path is not a regular file inside model directory")
        size = path.stat().st_size
        sha = file_hash(path)
        if size != item["bytes"] or sha != item["sha256"]:
            raise ValueError("OCR model asset size/hash mismatch: " + item["path"])
        observed.append({"path": item["path"], "sha256": sha, "bytes": size})
    return observed


def _quad_to_pdf(quad, pixel_width, pixel_height, page_width, page_height):
    if not isinstance(quad, (list, tuple)) or len(quad) != 4:
        raise ValueError("OCR polygon must contain four points")
    points = []
    for point in quad:
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            raise ValueError("OCR polygon point must contain x and y")
        x, y = point
        if isinstance(x, bool) or isinstance(y, bool) or not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
            raise ValueError("OCR polygon coordinates must be finite numbers")
        if not math.isfinite(x) or not math.isfinite(y) or x < 0 or y < 0 or x > pixel_width or y > pixel_height:
            raise ValueError("OCR polygon lies outside rendered page")
        points.append([round(float(x), 3), round(float(y), 3)])
    sx, sy = page_width / pixel_width, page_height / pixel_height
    x0 = max(0.0, min(page_width, min(point[0] for point in points) * sx))
    y0 = max(0.0, min(page_height, min(point[1] for point in points) * sy))
    x1 = max(0.0, min(page_width, max(point[0] for point in points) * sx))
    y1 = max(0.0, min(page_height, max(point[1] for point in points) * sy))
    return points, [round(x0, 3), round(y0, 3), round(x1, 3), round(y1, 3)]


def normalize_result(result, page_number: int, pixel_width: int, pixel_height: int,
                     page_width: float, page_height: float) -> list[dict]:
    """Convert the engine's line observations to bounded, unreviewed JSON."""
    rows = result.to_json() if result is not None else None
    if rows is None:
        return []
    if not isinstance(rows, list) or len(rows) > 50000:
        raise ValueError("OCR returned an invalid or oversized line collection")
    items = []
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            raise ValueError("OCR line must be an object")
        text = row.get("txt")
        score = row.get("score")
        if not isinstance(text, str) or not text.strip() or len(text) > 20000:
            continue
        if isinstance(score, bool) or not isinstance(score, (int, float)) or not math.isfinite(score) or not 0 <= score <= 1:
            raise ValueError("OCR confidence must be a finite number in [0, 1]")
        points, bbox = _quad_to_pdf(row.get("box"), pixel_width, pixel_height, page_width, page_height)
        items.append({"id": f"p{page_number}-ocr{index}", "text": text,
                      "confidence": round(float(score), 6), "pixel_quad": points,
                      "bbox": bbox, "assessment": "candidate-unreviewed"})
    return items


def validate_payload(payload: dict) -> None:
    from jsonschema import Draft202012Validator, FormatChecker
    Draft202012Validator(read_json(SCHEMA), format_checker=FormatChecker()).validate(payload)
    page_ids = [page["page"] for page in payload["pages"]]
    if page_ids != sorted(set(page_ids)):
        raise ValueError("OCR candidate pages must be unique and ascending")
    batch_pages = payload["run"]["batch_pages"]
    if batch_pages != sorted(set(batch_pages)) or not set(page_ids).issubset(batch_pages):
        raise ValueError("OCR page records must belong to the ordered run batch page set")
    completed = sum(page["state"] in {"completed", "empty"} for page in payload["pages"])
    failed = sum(page["state"] == "failed" for page in payload["pages"])
    lines = sum(len(page["items"]) for page in payload["pages"])
    summary = payload["summary"]
    if (summary["selected_pages"] != len(payload["pages"])
            or summary["completed_pages"] != completed or summary["failed_pages"] != failed
            or summary["candidate_lines"] != lines):
        raise ValueError("OCR candidate summary does not match page evidence")
    for page in payload["pages"]:
        width, height = page["pdf_size_points"]
        for item in page["items"]:
            x0, y0, x1, y1 = item["bbox"]
            if x0 > x1 or y0 > y1 or x1 > width + 0.01 or y1 > height + 0.01:
                raise ValueError("OCR line bbox lies outside PDF page")


def build_candidate_payload(root: Path, structure_record_id: str, model_dir: Path, *, dpi: int = 180,
                             pages: list[int] | None = None, engine=None) -> dict:
    import pymupdf as fitz
    import numpy as np
    import cv2

    root = require_d_drive(root, "Knowledge root")
    manifest = read_json(MODEL_MANIFEST)
    if dpi < 36 or dpi > manifest["limits"]["max_dpi"]:
        raise ValueError("dpi outside the OCR manifest limit")
    assets = validate_model_assets(model_dir, manifest)
    runtime_config = read_json(RUNTIME_CONFIG)
    if (runtime_config["engine_version"] != manifest["engine_version"]
            or runtime_config["runtime_version"] != manifest["runtime_version"]
            or runtime_config["runtime"] != manifest["runtime"]
            or runtime_config["provider"] != manifest["provider"]
            or runtime_config["language"] != manifest["language"]
            or runtime_config["detector"] != {"engine_type": "onnxruntime", "lang_type": "ch", "model_type": "small", "ocr_version": "PP-OCRv6"}
            or runtime_config["classifier"] != {"engine_type": "onnxruntime", "lang_type": "ch", "model_type": "mobile", "ocr_version": "PP-OCRv4"}
            or runtime_config["recognizer"] != {"engine_type": "onnxruntime", "lang_type": "ch", "model_type": "small", "ocr_version": "PP-OCRv6"}):
        raise ValueError("OCR runtime configuration differs from the frozen model manifest")
    structure_record, _ = eb.load_record(root, structure_record_id)
    structure, source = eb.load_structure(root, structure_record_id)
    if structure_record.get("kind") != "document-structure":
        raise ValueError("OCR input must be an immutable document-structure record")
    _, source_path = eb.load_record(root, source["record_id"])
    if file_hash(source_path) != source["sha256"]:
        raise ValueError("PDF source changed after structure extraction")

    requested = pages
    if requested is None:
        ocr_required = {w["page"] for w in structure.get("warnings", []) if w.get("code") == "OCR_REQUIRED"}
        requested = sorted(ocr_required)
    if not requested:
        raise ValueError("No OCR_REQUIRED pages selected; pass --pages for an explicit page")
    if len(requested) > manifest["limits"]["max_pages_per_run"]:
        raise ValueError("Selected page count exceeds the OCR manifest limit")
    if len(requested) != len(set(requested)) or any(type(number) is not int or number < 1 or number > len(structure["pages"]) for number in requested):
        raise ValueError("Selected pages must be unique, 1-based pages in this structure")
    requested = sorted(requested)

    if engine is None:
        engine_version = importlib.metadata.version("rapidocr")
        runtime_version = importlib.metadata.version("onnxruntime")
        if engine_version != manifest["engine_version"] or runtime_version != manifest["runtime_version"]:
            raise ValueError("OCR engine/runtime version does not match the frozen manifest")
        from rapidocr import RapidOCR
        from rapidocr.utils.typings import EngineType, LangCls, LangDet, LangRec, ModelType, OCRVersion
        enum_values = {
            "engine_type": EngineType,
            "lang_type": {"detector": LangDet, "classifier": LangCls, "recognizer": LangRec},
            "model_type": ModelType,
            "ocr_version": OCRVersion,
        }
        params = {
            "Global.model_root_dir": str(model_dir.resolve()),
            "Global.use_det": runtime_config["use_detector"],
            "Global.use_cls": runtime_config["use_orientation_classifier"],
            "Global.use_rec": runtime_config["use_recognizer"],
            "Global.text_score": runtime_config["text_score_threshold"],
            "Global.return_word_box": runtime_config["return_word_box"],
            "EngineConfig.onnxruntime.use_cuda": False,
            "EngineConfig.onnxruntime.use_dml": False,
            "EngineConfig.onnxruntime.intra_op_num_threads": runtime_config["onnx_threads"]["intra_op"],
            "EngineConfig.onnxruntime.inter_op_num_threads": runtime_config["onnx_threads"]["inter_op"],
        }
        for section in ("detector", "classifier", "recognizer"):
            package_section = {"detector": "Det", "classifier": "Cls", "recognizer": "Rec"}[section]
            values = runtime_config[section]
            for field in ("engine_type", "lang_type", "model_type", "ocr_version"):
                enum_type = enum_values[field]
                if field == "lang_type":
                    enum_type = enum_type[section]
                params[f"{package_section}.{field}"] = enum_type(values[field])
        engine = RapidOCR(params={
            **params,
            "Global.log_level": "error",
        })

    warnings, page_results = [], []
    started_dt = dt.datetime.now(dt.timezone.utc)
    started = time.monotonic()
    with fitz.open(source_path) as pdf:
        if pdf.needs_pass or len(pdf) != len(structure["pages"]):
            raise ValueError("PDF and structure page identity mismatch or encrypted source")
        for number in requested:
            page = pdf[number - 1]
            page.set_rotation(0)
            page_width, page_height = float(page.rect.width), float(page.rect.height)
            pix = page.get_pixmap(dpi=dpi, alpha=False)
            if pix.width * pix.height > manifest["limits"]["max_rendered_pixels_per_page"]:
                raise ValueError(f"Rendered page {number} exceeds the pixel budget")
            png = pix.tobytes("png")
            image_sha = hashlib.sha256(png).hexdigest()
            with tempfile.TemporaryDirectory(dir=scratch_directory()) as tmp:
                bgr = cv2.imdecode(np.frombuffer(png, dtype=np.uint8), cv2.IMREAD_COLOR)
            if bgr is None:
                raise ValueError(f"Could not decode rendered page {number}")
            try:
                result = engine(bgr)
                items = normalize_result(result, number, pix.width, pix.height, page_width, page_height)
                state = "completed" if items else "empty"
                error = None
            except Exception as exc:
                items, state = [], "failed"
                error = f"{type(exc).__name__}: {str(exc)[:500]}"
                warnings.append({"code": "OCR_PAGE_FAILED", "page": number, "message": error})
            preview_uri = f"derived://ocr-render/{structure_record_id}/{manifest['engine_version']}/{dpi}/{number}/{image_sha}"
            with tempfile.TemporaryDirectory(dir=scratch_directory()) as tmp:
                rendered_path = Path(tmp) / f"page-{number:04d}.png"
                rendered_path.write_bytes(png)
                preview_id = kb.add(root, rendered_path, preview_uri, kind="pdf-page-preview",
                                    derived_from=source["record_id"], license=source["license"],
                                    metadata={"page": number, "dpi": dpi, "rendered_image_sha256": image_sha,
                                              "ocr_candidate_run": True})
            page_results.append({"page": number, "state": state, "preview_record_id": preview_id,
                                 "rendered_image_sha256": image_sha, "pixel_size": [pix.width, pix.height],
                                 "pdf_size_points": [page_width, page_height], "items": items, "error": error})
            if state == "empty":
                warnings.append({"code": "OCR_EMPTY", "page": number, "message": "No non-empty OCR lines returned"})

    failed = sum(p["state"] == "failed" for p in page_results)
    completed = len(page_results) - failed
    state = "failed" if failed == len(page_results) else "partial" if failed else "completed"
    producer = {"engine": manifest["engine"], "engine_version": manifest["engine_version"],
                "runtime": manifest["runtime"], "runtime_version": manifest["runtime_version"],
                "provider": "CPUExecutionProvider", "adapter_sha256": file_hash(Path(__file__)),
                "schema_sha256": file_hash(SCHEMA), "model_manifest_sha256": file_hash(MODEL_MANIFEST),
                "runtime_config_sha256": file_hash(RUNTIME_CONFIG),
                "model_assets": assets}
    payload = {"schema_version": 1, "kind": "ocr-candidates",
               "source": {"record_id": source["record_id"], "sha256": source["sha256"]},
               "structure": {"record_id": structure_record_id, "sha256": structure_record["sha256"]},
               "producer": producer,
               "run": {"dpi": dpi, "coordinate_system": COORDINATES, "batch_pages": requested,
                       "started_at": started_dt.isoformat(), "finished_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                       "elapsed_seconds": max(0.0, time.monotonic() - started), "state": state, "warnings": warnings},
               "pages": page_results,
               "summary": {"selected_pages": len(page_results), "completed_pages": completed,
                           "failed_pages": failed, "candidate_lines": sum(len(p["items"]) for p in page_results),
                           "assessment": "candidate-unreviewed", "engineering": "unverified"}}
    # Recheck all model bytes after inference to detect replacement during a run.
    if validate_model_assets(model_dir, manifest) != assets:
        raise ValueError("OCR model asset changed during inference")
    validate_payload(payload)
    return payload


def import_candidate_payload(root: Path, payload: dict) -> list[str]:
    root = require_d_drive(root, "Knowledge root")
    validate_payload(payload)
    manifest = read_json(MODEL_MANIFEST)
    producer = payload["producer"]
    expected_assets = [{"path": item["path"], "sha256": item["sha256"], "bytes": item["bytes"]}
                       for item in manifest["assets"]]
    if (producer["engine"] != manifest["engine"] or producer["engine_version"] != manifest["engine_version"]
            or producer["runtime"] != manifest["runtime"] or producer["runtime_version"] != manifest["runtime_version"]
            or producer["model_manifest_sha256"] != file_hash(MODEL_MANIFEST)
            or producer["runtime_config_sha256"] != file_hash(RUNTIME_CONFIG)
            or producer["schema_sha256"] != file_hash(SCHEMA)
            or producer["adapter_sha256"] != file_hash(Path(__file__))
            or producer["model_assets"] != expected_assets):
        raise ValueError("OCR producer identity differs from the frozen local implementation")
    structure_record, _ = eb.load_record(root, payload["structure"]["record_id"])
    if structure_record["sha256"] != payload["structure"]["sha256"] or structure_record["kind"] != "document-structure":
        raise ValueError("OCR candidate structure reference mismatch")
    structure, source = eb.load_structure(root, structure_record["record_id"])
    if source["record_id"] != payload["source"]["record_id"] or source["sha256"] != payload["source"]["sha256"]:
        raise ValueError("OCR candidate source reference mismatch")
    for page_result in payload["pages"]:
        number = page_result["page"]
        page = structure["pages"][number - 1]
        if page_result["pdf_size_points"] != [page["width"], page["height"]]:
            raise ValueError("OCR page geometry does not match source structure")
        preview, _ = eb.load_record(root, page_result["preview_record_id"])
        if (preview["kind"] != "pdf-page-preview" or preview["derived_from"] != source["record_id"]
                or preview["sha256"] != page_result["rendered_image_sha256"]):
            raise ValueError("OCR input page image is not bound to the source")
    records = eb.verified_records(root)
    record_ids = []
    for page_result in payload["pages"]:
        page_payload = copy.deepcopy(payload)
        page_payload["pages"] = [page_result]
        page_failed = page_result["state"] == "failed"
        page_payload["run"]["state"] = "failed" if page_failed else "completed"
        page_payload["run"]["warnings"] = [warning for warning in payload["run"]["warnings"]
                                                if warning["page"] in {None, page_result["page"]}]
        page_payload["summary"] = {
            "selected_pages": 1,
            "completed_pages": 0 if page_failed else 1,
            "failed_pages": 1 if page_failed else 0,
            "candidate_lines": len(page_result["items"]),
            "assessment": "candidate-unreviewed",
            "engineering": "unverified",
        }
        validate_payload(page_payload)
        digest = eb.identity(page_payload)
        uri = f"derived://ocr-candidates/{structure_record['record_id']}/page/{page_result['page']}"
        matching = [record for record in records if record["kind"] == "ocr-candidates" and record["source_uri"] == uri]
        if any(record["sha256"] == digest for record in matching):
            record_ids.append(next(record["record_id"] for record in matching if record["sha256"] == digest))
            continue
        previous = [record["record_id"] for record in matching]
        with tempfile.TemporaryDirectory(dir=scratch_directory()) as tmp:
            path = Path(tmp) / "ocr-candidates.json"
            path.write_bytes(eb.encode(page_payload))
            record_id = kb.add(root, path, uri, kind="ocr-candidates", derived_from=structure_record["record_id"],
                               license=structure_record["license"], supersedes=previous,
                               metadata={"payload_sha256": digest, "assessment": "candidate-unreviewed",
                                         "source_sha256": payload["source"]["sha256"],
                                         "page": page_result["page"]})
        records.append(eb.load_record(root, record_id)[0])
        record_ids.append(record_id)
    return record_ids


def authoritative_units(root: Path, record: dict, source: dict, active_ids: set[str]) -> list[dict]:
    """Rebuild OCR retrieval units from immutable candidate and page-image records."""
    payload = read_json(eb.load_record(root, record["record_id"])[1])
    validate_payload(payload)
    manifest = read_json(MODEL_MANIFEST)
    expected_assets = [{"path": item["path"], "sha256": item["sha256"], "bytes": item["bytes"]}
                       for item in manifest["assets"]]
    producer = payload["producer"]
    if (producer["engine_version"] != manifest["engine_version"]
            or producer["runtime_version"] != manifest["runtime_version"]
            or producer["model_manifest_sha256"] != file_hash(MODEL_MANIFEST)
            or producer["runtime_config_sha256"] != file_hash(RUNTIME_CONFIG)
            or producer["model_assets"] != expected_assets):
        raise ValueError("OCR candidate model identity differs from the frozen manifest")
    structure_id = payload["structure"]["record_id"]
    if record.get("derived_from") != structure_id or structure_id not in active_ids:
        raise ValueError("OCR candidate does not derive from an active structure record")
    structure_record, _ = eb.load_record(root, structure_id)
    if structure_record["sha256"] != payload["structure"]["sha256"]:
        raise ValueError("OCR candidate structure hash mismatch")
    structure, pdf_source = eb.load_structure(root, structure_id)
    if (pdf_source["record_id"] != payload["source"]["record_id"]
            or pdf_source["sha256"] != payload["source"]["sha256"]
            or pdf_source["record_id"] != source["record_id"]):
        raise ValueError("OCR candidate PDF source identity mismatch")

    units = []
    seen_ids = set()
    for page_result in payload["pages"]:
        number = page_result["page"]
        if number > len(structure["pages"]):
            raise ValueError("OCR candidate page lies outside source structure")
        page = structure["pages"][number - 1]
        if page_result["pdf_size_points"] != [page["width"], page["height"]]:
            raise ValueError("OCR candidate page dimensions differ from source structure")
        preview, _ = eb.load_record(root, page_result["preview_record_id"])
        if (preview["kind"] != "pdf-page-preview" or preview["derived_from"] != pdf_source["record_id"]
                or preview["sha256"] != page_result["rendered_image_sha256"]):
            raise ValueError("OCR candidate render is not bound to the source PDF")
        for item in page_result["items"]:
            if item["id"] in seen_ids:
                raise ValueError("Duplicate OCR candidate line id")
            seen_ids.add(item["id"])
            points, bbox = _quad_to_pdf(item["pixel_quad"], *page_result["pixel_size"], *page_result["pdf_size_points"])
            if points != item["pixel_quad"] or any(abs(a - b) > 0.01 for a, b in zip(bbox, item["bbox"])):
                raise ValueError("OCR candidate bbox does not match its pixel polygon")
            locator = {"page": number, "block_id": item["id"], "bbox": item["bbox"],
                       "structure_record_id": structure_id, "ocr_record_id": record["record_id"]}
            units.append(eb.make_unit(
                record, pdf_source, "ocr_candidate", item["text"], locator,
                recognition={"assessment": "candidate-unreviewed", "engine": producer["engine"],
                             "engine_version": producer["engine_version"], "confidence": item["confidence"],
                             "confidence_calibrated": False, "model_manifest_sha256": producer["model_manifest_sha256"]},
                preview_record_id=preview["record_id"], structure_record_id=structure_id))
    return units


def _cli():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=kb.DEFAULT_ROOT)
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="run fixed local OCR on OCR_REQUIRED pages")
    run.add_argument("--structure-id", required=True)
    run.add_argument("--model-dir", type=Path, required=True)
    run.add_argument("--dpi", type=int, default=180)
    run.add_argument("--pages", help="comma-separated 1-based pages; defaults to OCR_REQUIRED pages")
    args = parser.parse_args()
    try:
        root = require_d_drive(args.root, "Knowledge root")
        selected = [int(value) for value in args.pages.split(",")] if args.pages else None
        payload = build_candidate_payload(root, args.structure_id, args.model_dir, dpi=args.dpi, pages=selected)
        record_ids = import_candidate_payload(root, payload)
        print(json.dumps({"ok": True, "record_ids": record_ids, "state": payload["run"]["state"],
                          "summary": payload["summary"], "warnings": payload["run"]["warnings"]},
                         ensure_ascii=False, indent=2, allow_nan=False))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": type(exc).__name__, "message": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(_cli())
