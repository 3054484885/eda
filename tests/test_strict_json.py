"""Ambiguous JSON must fail before it can become evidence."""
import codecs
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb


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


if __name__ == "__main__":
    unittest.main()
