import importlib.util
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location(
    "validate_annotation", Path(__file__).resolve().parents[1] / "scripts/validate_annotation.py")
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class AnnotationValidationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / "knowledge"
        records = self.root / "records"
        records.mkdir(parents=True)
        source_data = b"immutable test datasheet source"
        self.sha256 = hashlib.sha256(source_data).hexdigest()
        obj = self.root / "objects" / self.sha256[:2] / self.sha256
        obj.parent.mkdir(parents=True)
        obj.write_bytes(source_data)
        record_core = {
            "schema_version": 2,
            "sha256": self.sha256,
            "byte_length": len(source_data),
            "source_uri": "test://datasheet",
            "filename": "datasheet.pdf",
            "status": "source-checked",
            "kind": "datasheet",
            "license": "test-license",
            "derived_from": None,
            "text_encoding": None,
            "supersedes": [],
        }
        self.record_id = hashlib.sha256(json.dumps(
            record_core, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        ).encode("utf-8")).hexdigest()
        (records / f"{self.record_id}.json").write_text(json.dumps({
            **record_core,
            "record_id": self.record_id,
            "sha256": self.sha256,
            "ingested_at": "2026-12-07T00:00:00+00:00",
        }), encoding="utf-8")
        self.annotation_path = Path(self.temp.name) / "annotation.json"
        self.annotation = {
            "schema_version": 1,
            "annotation_id": "test-mcu-v1",
            "target": {
                "kind": "datasheet",
                "manufacturer": "Example",
                "mpn": "EX123",
                "source_record_id": self.record_id,
                "source_sha256": self.sha256,
            },
            "facts": [],
            "pins": [{
                "number": "1",
                "name": "VDD",
                "function": "Supply input",
                "evidence": {"page": 2, "quote": "Pin 1 is VDD"},
                "assessment": {"status": "reviewed", "method": "manual"},
            }],
            "reference_circuits": [],
            "pin_pad_mappings": [],
        }
        self.write()

    def tearDown(self):
        self.temp.cleanup()

    def write(self):
        self.annotation_path.write_text(json.dumps(self.annotation), encoding="utf-8")

    def test_valid_annotation_is_bound_to_real_source_hash(self):
        self.assertEqual(module.validate(self.annotation_path, self.root), [])

    def test_unknown_source_record_is_rejected(self):
        self.annotation["target"]["source_record_id"] = "c" * 64
        self.write()
        errors = module.validate(self.annotation_path, self.root)
        self.assertEqual(errors[0]["path"], "/target/source_record_id")

    def test_mismatched_source_hash_is_rejected(self):
        self.annotation["target"]["source_sha256"] = "d" * 64
        self.write()
        errors = module.validate(self.annotation_path, self.root)
        self.assertEqual(errors[0]["path"], "/target/source_sha256")

    def test_evidence_alternate_source_must_exist(self):
        evidence = self.annotation["pins"][0]["evidence"]
        evidence["source_record_id"] = "c" * 64
        evidence["source_sha256"] = "d" * 64
        self.write()
        errors = module.validate(self.annotation_path, self.root)
        self.assertEqual(errors[0]["path"], "/pins/0/evidence")

    def test_tampered_source_object_is_rejected(self):
        obj = self.root / "objects" / self.sha256[:2] / self.sha256
        obj.write_bytes(b"tampered")
        errors = module.validate(self.annotation_path, self.root)
        self.assertEqual(errors[0]["path"], "/target/source_sha256")

    def test_invalid_annotation_shape_is_rejected(self):
        self.annotation["pins"][0]["number"] = ""
        self.write()
        errors = module.validate(self.annotation_path, self.root)
        self.assertTrue(any(error["path"] == "/pins/0/number" for error in errors))


if __name__ == "__main__":
    unittest.main()
