"""Small evidence files must not request the maximum report budget in one allocation."""
import io
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from enet_module_store import limited_bytes, MAX_REPORT_BYTES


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
