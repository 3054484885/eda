"""OCR evidence contract tests; no OCR engine or model quality claim."""
import copy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import ocr_candidates as ocr
import evidence_base as eb
import kb


class FakeResult:
    def __init__(self, rows):
        self.rows = rows

    def to_json(self):
        return self.rows


class OcrCandidateTests(unittest.TestCase):
    def test_knowledge_root_and_scratch_are_confined_to_d_drive(self):
        with self.assertRaisesRegex(ValueError, "Knowledge root must be on D:"):
            ocr.import_candidate_payload(Path("C:/eda-should-not-be-created"), {})
        self.assertEqual(ocr.scratch_directory().drive.upper(), "D:")

    def test_low_score_line_remains_candidate_and_maps_to_pdf_points(self):
        result = FakeResult([{"txt": "VIN 4.5 V", "score": 0.21,
                              "box": [[20, 10], [100, 10], [100, 30], [20, 30]]}])
        item = ocr.normalize_result(result, 2, 200, 100, 100, 50)[0]
        self.assertEqual(item["assessment"], "candidate-unreviewed")
        self.assertEqual(item["bbox"], [10.0, 5.0, 50.0, 15.0])
        self.assertEqual(item["confidence"], 0.21)

    def test_out_of_bounds_polygon_and_boolean_score_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "outside rendered page"):
            ocr.normalize_result(FakeResult([{"txt": "X", "score": 0.9,
                "box": [[0, 0], [201, 0], [201, 10], [0, 10]]}]), 1, 200, 100, 100, 50)
        with self.assertRaisesRegex(ValueError, "confidence"):
            ocr.normalize_result(FakeResult([{"txt": "X", "score": True,
                "box": [[0, 0], [10, 0], [10, 10], [0, 10]]}]), 1, 200, 100, 100, 50)

    def test_fixed_model_assets_are_hash_and_size_checked(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as temp:
            model_dir = Path(temp)
            asset = model_dir / "stub.onnx"
            asset.write_bytes(b"fixed-model-bytes")
            manifest = {"assets": [{"path": "stub.onnx", "bytes": len(b"fixed-model-bytes"),
                                    "sha256": ""}]}
            import hashlib
            manifest["assets"][0]["sha256"] = hashlib.sha256(asset.read_bytes()).hexdigest()
            self.assertEqual(ocr.validate_model_assets(model_dir, manifest)[0]["sha256"], manifest["assets"][0]["sha256"])
            asset.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "size/hash mismatch"):
                ocr.validate_model_assets(model_dir, manifest)

    def test_candidate_schema_rejects_claimed_validation_and_summary_drift(self):
        payload = {
            "schema_version": 1, "kind": "ocr-candidates",
            "source": {"record_id": "a" * 64, "sha256": "b" * 64},
            "structure": {"record_id": "c" * 64, "sha256": "d" * 64},
            "producer": {"engine": "RapidOCR", "engine_version": "3.10.1", "runtime": "onnxruntime",
                "runtime_version": "1.32.0", "provider": "CPUExecutionProvider", "adapter_sha256": "e" * 64,
                "schema_sha256": "f" * 64, "model_manifest_sha256": "1" * 64,
                "runtime_config_sha256": "0" * 64,
                "model_assets": [{"path": "a.onnx", "sha256": "2" * 64, "bytes": 10},
                                  {"path": "b.onnx", "sha256": "3" * 64, "bytes": 10},
                                  {"path": "c.onnx", "sha256": "4" * 64, "bytes": 10}]},
            "run": {"dpi": 180, "coordinate_system": ocr.COORDINATES, "batch_pages": [1], "started_at": "2026-12-09T00:00:00Z",
                    "finished_at": "2026-12-09T00:00:01Z", "elapsed_seconds": 1,
                    "state": "completed", "warnings": []},
            "pages": [{"page": 1, "state": "empty", "preview_record_id": "5" * 64,
                       "rendered_image_sha256": "6" * 64, "pixel_size": [200, 100],
                       "pdf_size_points": [100, 50], "items": [], "error": None}],
            "summary": {"selected_pages": 1, "completed_pages": 1, "failed_pages": 0,
                        "candidate_lines": 0, "assessment": "candidate-unreviewed", "engineering": "unverified"}}
        ocr.validate_payload(payload)
        untrusted = copy.deepcopy(payload)
        untrusted["summary"]["engineering"] = "validated"
        with self.assertRaises(Exception):
            ocr.validate_payload(untrusted)
        drifted = copy.deepcopy(payload)
        drifted["summary"]["failed_pages"] = 1
        with self.assertRaisesRegex(ValueError, "summary"):
            ocr.validate_payload(drifted)

    def test_immutable_ocr_candidate_is_searchable_and_context_stays_unreviewed(self):
        import pymupdf as fitz

        with tempfile.TemporaryDirectory(dir=ROOT) as temp:
            base = Path(temp)
            root = base / "knowledge"
            source_pdf = base / "scan.pdf"
            doc = fitz.open()
            doc.new_page(width=612, height=792)
            doc.new_page(width=612, height=792)
            doc.save(source_pdf)
            doc.close()
            source_id = kb.add(root, source_pdf, "fixture://ocr/index", kind="datasheet", license="CC0-1.0",
                               metadata={"title": "OCR fixture", "manufacturer": "Fixture", "mpn": "OCR-1",
                                         "package": "fixture", "revision": "1"})
            structure_id = eb.parse_pdf(root, source_id)["structure_record_id"]
            structure_record, _ = eb.load_record(root, structure_id)
            structure, source = eb.load_structure(root, structure_id)

            model_dir = base / "models"
            model_dir.mkdir()
            asset_path = model_dir / "test.onnx"
            asset_bytes = b"test model data"
            asset_path.write_bytes(asset_bytes)
            asset = {"path": "test.onnx", "sha256": hashlib.sha256(asset_bytes).hexdigest(), "bytes": len(asset_bytes)}
            manifest = {"schema_version": 1, "engine": "RapidOCR", "engine_version": "3.10.1",
                        "runtime": "onnxruntime", "runtime_version": "1.32.0", "provider": "CPUExecutionProvider",
                        "assets": [asset, {**asset, "path": "test-2.onnx"}, {**asset, "path": "test-3.onnx"}],
                        "limits": {}}
            # The inventory is a fixture only; no engine is loaded or executed.
            manifest["assets"][1]["sha256"] = "2" * 64
            manifest["assets"][2]["sha256"] = "3" * 64
            manifest["assets"][1]["bytes"] = 2
            manifest["assets"][2]["bytes"] = 3
            manifest_path = base / "model-manifest.json"
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            png_path = base / "render.png"
            png_bytes = b"synthetic rendered page bytes"
            png_path.write_bytes(png_bytes)
            preview_id = kb.add(root, png_path, "derived://ocr-test-render/1", kind="pdf-page-preview",
                                derived_from=source_id, license="CC0-1.0")
            quad = [[20, 10], [100, 10], [100, 30], [20, 30]]
            _, bbox = ocr._quad_to_pdf(quad, 200, 100, 612, 792)
            producer = {"engine": manifest["engine"], "engine_version": manifest["engine_version"],
                        "runtime": manifest["runtime"], "runtime_version": manifest["runtime_version"],
                        "provider": manifest["provider"], "adapter_sha256": ocr.file_hash(Path(ocr.__file__)),
                        "schema_sha256": ocr.file_hash(ocr.SCHEMA), "model_manifest_sha256": ocr.file_hash(manifest_path),
                        "runtime_config_sha256": ocr.file_hash(ocr.RUNTIME_CONFIG),
                        "model_assets": manifest["assets"]}
            payload = {"schema_version": 1, "kind": "ocr-candidates",
                "source": {"record_id": source_id, "sha256": source["sha256"]},
                "structure": {"record_id": structure_id, "sha256": structure_record["sha256"]},
                "producer": producer,
                "run": {"dpi": 180, "coordinate_system": ocr.COORDINATES, "batch_pages": [1],
                        "started_at": "2026-12-09T00:00:00Z", "finished_at": "2026-12-09T00:00:01Z",
                        "elapsed_seconds": 1, "state": "completed", "warnings": []},
                "pages": [{"page": 1, "state": "completed", "preview_record_id": preview_id,
                           "rendered_image_sha256": hashlib.sha256(png_bytes).hexdigest(),
                           "pixel_size": [200, 100], "pdf_size_points": [612, 792], "error": None,
                           "items": [{"id": "p1-ocr0", "text": "VIN 4.5 V to 24 V", "confidence": 0.2,
                                      "pixel_quad": quad, "bbox": bbox, "assessment": "candidate-unreviewed"}]}],
                "summary": {"selected_pages": 1, "completed_pages": 1, "failed_pages": 0,
                            "candidate_lines": 1, "assessment": "candidate-unreviewed", "engineering": "unverified"}}
            with patch.object(ocr, "MODEL_MANIFEST", manifest_path):
                record_id = ocr.import_candidate_payload(root, payload)[0]
                built = eb.build_index(root)
                doctor = eb.doctor(root)
                results = eb.search(root, "VIN 4.5 V", limit=5, filters={"kind": "ocr_candidate"}, mode="bm25")
                context = eb.context_pack(root, "VIN 4.5 V", filters={"kind": "ocr_candidate"}, mode="bm25")
            self.assertTrue(doctor["ok"], doctor)
            self.assertEqual(built["units"], 1)
            self.assertEqual(results["results"][0]["record_id"], record_id)
            self.assertEqual(results["results"][0]["recognition"]["assessment"], "candidate-unreviewed")
            self.assertFalse(results["results"][0]["recognition"]["confidence_calibrated"])
            self.assertIn("candidate-unreviewed", context["context"])
            self.assertEqual(context["evidence"][0]["recognition"]["assessment"], "candidate-unreviewed")

            second_png = base / "render-page-2.png"
            second_png_bytes = b"synthetic rendered page two bytes"
            second_png.write_bytes(second_png_bytes)
            second_preview_id = kb.add(root, second_png, "derived://ocr-test-render/2", kind="pdf-page-preview",
                                       derived_from=source_id, license="CC0-1.0")
            second_payload = copy.deepcopy(payload)
            second_payload["run"]["batch_pages"] = [2]
            second_page = copy.deepcopy(payload["pages"][0])
            second_page.update({"page": 2, "preview_record_id": second_preview_id,
                                "rendered_image_sha256": hashlib.sha256(second_png_bytes).hexdigest()})
            second_page["items"][0].update({"id": "p2-ocr0", "text": "VOUT 5 V 2 A"})
            second_payload["pages"] = [second_page]
            second_payload["summary"]["candidate_lines"] = 1
            with patch.object(ocr, "MODEL_MANIFEST", manifest_path):
                second_record_id = ocr.import_candidate_payload(root, second_payload)[0]
                built_after_second_batch = eb.build_index(root)
                first_batch_search = eb.search(root, "VIN 4.5 V", limit=5,
                                               filters={"kind": "ocr_candidate"}, mode="bm25")
                second_batch_search = eb.search(root, "VOUT 5 V 2 A", limit=5,
                                                filters={"kind": "ocr_candidate"}, mode="bm25")
            self.assertNotEqual(record_id, second_record_id)
            self.assertEqual(built_after_second_batch["units"], 2)
            self.assertEqual(first_batch_search["results"][0]["record_id"], record_id)
            self.assertEqual(second_batch_search["results"][0]["record_id"], second_record_id)


if __name__ == "__main__":
    unittest.main()
