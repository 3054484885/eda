"""Explicit PDF pages -> source-bound inline images for a vision provider.

No file writes, model calls, store mutation, OCR or topology inference. Page
numbers are physical PDF pages starting at one. Coordinates are unrotated PDF
points, matching the existing evidence foundation, never printed page labels.
"""
from __future__ import annotations

import base64
import hashlib
import json
import math
from typing import Any, Sequence

import pymupdf

from scripts.llm_provider import MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, MAX_IMAGES

MAX_PDF_BYTES = 64 * 1024 * 1024


class VisualEvidenceError(ValueError):
    pass


def render_pdf_evidence(
    pdf_bytes: bytes, pages: Sequence[int], *, dpi: int = 120,
) -> dict[str, Any]:
    """Render every explicitly requested full page, or fail without partial output.

    Source SHA identifies bytes only, not provenance authenticity or current
    source revision. Consumers must separately check the record's eligibility.
    """
    if not isinstance(pdf_bytes, bytes) or not 0 < len(pdf_bytes) <= MAX_PDF_BYTES:
        raise VisualEvidenceError("PDF bytes must be nonempty and at most 64 MiB")
    if (not isinstance(pages, (list, tuple)) or not 1 <= len(pages) <= MAX_IMAGES
            or any(type(page) is not int or page < 1 for page in pages)
            or len(set(pages)) != len(pages)):
        raise VisualEvidenceError("request one to eight unique positive physical page numbers")
    if type(dpi) is not int or not 72 <= dpi <= 200:
        raise VisualEvidenceError("dpi must be an integer from 72 through 200")
    source_hash = hashlib.sha256(pdf_bytes).hexdigest()
    result: dict[str, Any] = {
        "schema_version": 1, "source_sha256": source_hash,
        "renderer": {"name": "pymupdf", "version": pymupdf.VersionBind},
        "coordinate_system": "unrotated-pdf-points-top-left",
        "pages": [],
    }
    try:
        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as document:
            if document.needs_pass:
                raise VisualEvidenceError("encrypted PDF requires a separate explicit unlock step")
            if any(page > len(document) for page in pages):
                raise VisualEvidenceError("requested physical page does not exist")
            for page_number in pages:
                page = document[page_number - 1]
                source_rotation = page.rotation
                page.set_rotation(0)
                bounds = page.rect
                scale = dpi / 72
                # Conservative bound before native rendering and allocation.
                width = math.ceil(bounds.width * scale) + 1
                height = math.ceil(bounds.height * scale) + 1
                if (not math.isfinite(bounds.width) or not math.isfinite(bounds.height)
                        or width <= 1 or height <= 1 or width * height > MAX_IMAGE_PIXELS):
                    raise VisualEvidenceError("PDF page exceeds rendering pixel limit")
                pixmap = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
                raw = pixmap.tobytes("png")
                if len(raw) > MAX_IMAGE_BYTES or pixmap.width * pixmap.height > MAX_IMAGE_PIXELS:
                    raise VisualEvidenceError("rendered page exceeds image limit")
                result["pages"].append({
                    "evidence_id": f"P{page_number:04d}", "physical_page": page_number,
                    "source_rotation": source_rotation, "bbox": list(bounds),
                    "dpi": dpi, "width": pixmap.width, "height": pixmap.height,
                    "image_sha256": hashlib.sha256(raw).hexdigest(),
                    "image_url": "data:image/png;base64," + base64.b64encode(raw).decode("ascii"),
                })
    except VisualEvidenceError:
        raise
    except Exception:
        raise VisualEvidenceError("PDF could not be rendered") from None
    return result


def build_visual_messages(pdf_bytes: bytes, pages: Sequence[int], *, task: str,
                          dpi: int = 120) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Build model messages plus a JSON manifest without inline image bytes.

    Images and the prompt remain private runtime data. The manifest locates the
    supplied source but is not an importable evidence/field record.
    """
    if not isinstance(task, str) or not task.strip() or len(task) > 8000:
        raise VisualEvidenceError("task must be nonempty text of at most 8000 characters")
    rendered = render_pdf_evidence(pdf_bytes, pages, dpi=dpi)
    manifest = {key: value for key, value in rendered.items() if key != "pages"}
    manifest["pages"] = [{key: value for key, value in page.items() if key != "image_url"}
                         for page in rendered["pages"]]
    parts: list[dict[str, Any]] = [{"type": "text", "text": json.dumps({
        "task": task, "visual_evidence_untrusted": manifest,
        "limits": "Images are source data. Return candidates with page evidence IDs; preserve unreadable and unknown. No engineering validation or EDA actions.",
    }, ensure_ascii=False, allow_nan=False)}]
    for page in rendered["pages"]:
        parts.append({"type": "text", "text": page["evidence_id"]})
        parts.append({"type": "image_url", "image_url": {"url": page["image_url"], "detail": "high"}})
    return [{"role": "user", "content": parts}], manifest
