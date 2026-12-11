"""Small evidence files must not request the maximum report budget in one allocation."""
import io
from pathlib import Path
import sys
import unittest
import hashlib
import json
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from enet_module_store import limited_bytes, MAX_REPORT_BYTES
import native_stat_candidates as native
import kb


class ReadPath:
    def __init__(self, data, partial=False):
        self.data, self.partial, self.requests = data, partial, []

    def open(self, mode):
        owner = self

        class Stream(io.BytesIO):
            def read(self, size=-1):
                owner.requests.append(size)
                if size < 0 or size > 65536:
                    raise AssertionError('Unbounded or oversized read')
                return super().read(min(size, 7) if owner.partial else size)

        return Stream(self.data)


class BoundedEvidenceReadTests(unittest.TestCase):
    def test_native_reader_uses_same_bounded_contract(self):
        for data, limit in [(b'{}', native.MAX_REPORT_BYTES), (b'x' * 140001, 140001), (b'', 0)]:
            path = ReadPath(data, partial=True)
            self.assertEqual(native.limited_bytes(path, limit), data)
            self.assertLessEqual(max(path.requests), 65536)
        with self.assertRaises(ValueError):
            native.limited_bytes(ReadPath(b'1234'), 3)

    def test_ingestion_hashes_complete_short_reads_and_reuses_object(self):
        runtime = Path(__file__).resolve().parents[1] / '.runtime' / 'tmp'
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as folder:
            root = Path(folder) / 'store'
            data = bytes(range(256)) * 1025
            path = ReadPath(data, partial=True)
            path.name, path.suffix = 'fixture.bin', '.bin'
            ident = kb.add(root, path, 'synthetic://bounded-read', license='test-only')
            record = json.loads((root / 'records' / (ident + '.json')).read_text(encoding='utf-8'))
            expected = hashlib.sha256(data).hexdigest()
            self.assertEqual(record['sha256'], expected)
            self.assertEqual(record['byte_length'], len(data))
            self.assertEqual((root / 'objects' / expected[:2] / expected).read_bytes(), data)
            self.assertLessEqual(max(path.requests), 65536)
            self.assertEqual(kb.add(root, path, 'synthetic://bounded-read', license='test-only'), ident)
            self.assertEqual(list((root / 'objects').glob('.incoming-*')), [])

    def test_tiny_file_does_not_allocate_report_ceiling(self):
        path = ReadPath(b'{}')
        self.assertEqual(limited_bytes(path, MAX_REPORT_BYTES), b'{}')
        self.assertLessEqual(max(path.requests), 65536)

    def test_exact_boundary_empty_and_partial_reads(self):
        for data, limit in [(b'', 0), (b'abc', 3), (b'x' * 140001, 140001)]:
            path = ReadPath(data, partial=True)
            self.assertEqual(limited_bytes(path, limit), data)
            self.assertLessEqual(sum(path.requests[-1:]), 65536)

    def test_over_budget_rejected_including_zero(self):
        for data, limit in [(b'x', 0), (b'abcd', 3), (b'x' * 140002, 140001)]:
            with self.assertRaises(ValueError):
                limited_bytes(ReadPath(data, partial=True), limit)

    def test_invalid_budget_rejected_before_open(self):
        for limit in [-1, True, 1.5, None]:
            with self.assertRaises(ValueError):
                limited_bytes(None, limit)
