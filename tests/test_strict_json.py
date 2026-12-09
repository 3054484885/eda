"""Ambiguous JSON must fail before it can become evidence."""
import codecs
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb


class StrictJsonTests(unittest.TestCase):
    def test_rejects_duplicates_at_all_depths_and_escaped_keys(self):
        for value in [b'{"pin":"1","pin":"2"}',
                      b'{"fields":[{"value":3.3,"value":5}]}',
                      b'{"pin":1,"\\u0070in":2}']:
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "Duplicate JSON"):
                eb.read_json_from_bytes(value)

    def test_rejects_nonfinite_constants_and_exponent_overflow(self):
        for token in ["NaN", "Infinity", "-Infinity", "1e9999", "-1e9999"]:
            with self.subTest(token=token), self.assertRaises(ValueError):
                eb.read_json_from_bytes(('{"value":' + token + '}').encode())

    def test_file_and_archive_inputs_have_identical_policy(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "input.json"
            path.write_bytes(b'{"assessment":"candidate","assessment":"validated"}')
            with self.assertRaisesRegex(ValueError, "Duplicate JSON"):
                eb.read_json(path)

    def test_preserves_bom_unicode_and_large_integer_identity(self):
        value = {"mpn": "电源-001", "id": 9007199254740993, "voltage": 3.3}
        data = codecs.BOM_UTF8 + eb.encode(value)
        self.assertEqual(eb.read_json_from_bytes(data), value)
        self.assertEqual(eb.identity(eb.read_json_from_bytes(data)), eb.identity(value))

    def test_rejects_invalid_utf8_and_truncated_payload(self):
        for data in [b'\xff', b'{"value":']:
            with self.subTest(data=data), self.assertRaisesRegex(ValueError, "Invalid JSON"):
                eb.read_json_from_bytes(data)

    def test_legacy_and_current_readers_share_rejection_and_valid_values(self):
        for reader in [kb.read_json_from_bytes, eb.read_json_from_bytes]:
            for data in [b'{"state":0,"state":1}', b'{"value":1e9999}', b'{"value":NaN}']:
                with self.subTest(reader=reader, data=data), self.assertRaises(ValueError):
                    reader(data)
            self.assertEqual(reader(codecs.BOM_UTF8 + b'{"id":9007199254740993}'),
                             {"id": 9007199254740993})

    def test_duplicate_record_cannot_pass_identity_verify_or_idempotent_add(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / "store"
            source = Path(folder) / "source.txt"
            source.write_text("power evidence", encoding="utf-8")
            record_id = kb.add(root, source, "test://strict-record")
            path = root / "records" / (record_id + ".json")
            original = path.read_bytes()
            # Default JSON decoding returns the original record and hash, hiding ambiguity.
            ambiguous = b'{"status":"validated",' + original[1:]
            self.assertEqual(json.loads(ambiguous), json.loads(original))
            path.write_bytes(ambiguous)
            check = kb.verify(root)
            self.assertFalse(check["ok"])
            self.assertIn("Duplicate JSON", check["errors"][0]["error"])
            for operation in [lambda: kb.read_records(root), lambda: kb.rebuild(root),
                              lambda: kb.add(root, source, "test://strict-record"),
                              lambda: eb.load_record(root, record_id)]:
                with self.assertRaises(ValueError):
                    operation()
            self.assertEqual(path.read_bytes(), ambiguous)  # Never rewrite corrupt authority.

    def test_legacy_metadata_cli_rejects_before_creating_store(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "source.txt"
            source.write_text("evidence", encoding="utf-8")
            metadata = Path(folder) / "metadata.json"
            for index, payload in enumerate([b'{"pin":1,"pin":2}', b'{"value":NaN}',
                                             b'{"value":1e9999}']):
                metadata.write_bytes(payload)
                root = Path(folder) / str(index)
                result = subprocess.run([sys.executable, str(Path(kb.__file__)), "--root", str(root),
                                         "ingest", str(source), "--uri", "test://metadata",
                                         "--metadata-file", str(metadata)], capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(b"Invalid JSON", result.stderr)
                self.assertFalse(root.exists())

    def test_invalid_python_metadata_copies_no_source_object(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "source.txt"
            source.write_text("evidence", encoding="utf-8")
            for index, metadata in enumerate([[], {"nested": {"value": float("nan")}},
                                             {"value": float("inf")} ]):
                root = Path(folder) / str(index)
                with self.assertRaises(ValueError):
                    kb.add(root, source, "test://metadata", metadata=metadata)
                self.assertFalse((root / "objects").exists())
                self.assertFalse((root / "records").exists())

    def test_restore_rejects_ambiguous_backup_manifest_without_destination(self):
        with tempfile.TemporaryDirectory() as folder:
            archive = Path(folder) / "ambiguous.zip"
            with zipfile.ZipFile(archive, "w") as stream:
                stream.writestr("BACKUP-MANIFEST.json", '{"files":[{"hidden":true}],"files":[]}')
            destination = Path(folder) / "restored"
            with self.assertRaisesRegex(ValueError, "Duplicate JSON"):
                eb.restore(archive, destination)
            self.assertFalse(destination.exists())
            self.assertEqual(list(Path(folder).glob(".restore-*")), [])

    def test_original_json_document_is_archived_as_bytes_not_structured_authority(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / "store"
            source = Path(folder) / "original.json"
            original = b'{"raw":1,"raw":2}'
            source.write_bytes(original)
            record_id = kb.add(root, source, "test://raw-source", kind="document")
            record, obj = eb.load_record(root, record_id)
            self.assertEqual(obj.read_bytes(), original)
            self.assertEqual(record["kind"], "document")
            self.assertTrue(kb.verify(root)["ok"])


if __name__ == "__main__":
    unittest.main()
