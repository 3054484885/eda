"""Bounded Windows directory-publication retry preserves restore refusal rules."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import kb


def windows_error(code):
    error = PermissionError('Simulated Windows publication failure')
    error.winerror = code
    return error


class RestorePublicationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        self.root = self.base / 'source'
        source = self.base / 'input.txt'
        source.write_text('Synthetic immutable restore evidence', encoding='utf-8')
        kb.add(self.root, source, 'test://restore-retry', kind='document')
        self.archive = self.base / 'backup.zip'
        eb.backup(self.root, self.archive)
        self.target = self.base / 'restored'
        self.replace = os.replace

    def test_transient_windows_failure_retries_same_stage_then_restores_exact_bytes(self):
        calls = []
        def replace(source, destination):
            calls.append((Path(source), Path(destination)))
            if len(calls) == 1:
                raise windows_error(5)
            return self.replace(source, destination)
        with patch.object(eb.os, 'replace', side_effect=replace), patch.object(eb.time, 'sleep') as sleep:
            self.assertTrue(eb.restore(self.archive, self.target)['ok'])
        # The real Windows rename can also encounter an access/share failure.
        # Assert the bounded policy rather than assuming the OS never retries.
        self.assertGreaterEqual(len(calls), 2)
        self.assertLessEqual(len(calls), 5)
        self.assertTrue(all(call == calls[0] for call in calls))
        self.assertEqual(sleep.call_args_list,
                         [unittest.mock.call(0.05 * (2 ** i)) for i in range(len(calls) - 1)])
        for part in ('objects', 'records'):
            before = {p.relative_to(self.root / part): p.read_bytes()
                      for p in (self.root / part).rglob('*') if p.is_file()}
            after = {p.relative_to(self.target / part): p.read_bytes()
                     for p in (self.target / part).rglob('*') if p.is_file()}
            self.assertEqual(before, after)

    def test_permanent_windows_failure_is_bounded_and_leaves_no_published_store(self):
        for code in (5, 32, 33):
            with self.subTest(code=code), patch.object(eb.os, 'replace', side_effect=windows_error(code)) as replace, \
                    patch.object(eb.time, 'sleep') as sleep:
                with self.assertRaises(PermissionError):
                    eb.restore(self.archive, self.target)
                self.assertEqual(replace.call_count, 5)
                self.assertEqual(sleep.call_count, 4)
                self.assertFalse(self.target.exists())
                self.assertEqual(list(self.base.glob('.restore-*')), [])

    def test_non_windows_failure_is_not_retried(self):
        with patch.object(eb.os, 'replace', side_effect=PermissionError('Other permission failure')) as replace, \
                patch.object(eb.time, 'sleep') as sleep:
            with self.assertRaises(PermissionError):
                eb.restore(self.archive, self.target)
            self.assertEqual(replace.call_count, 1)
            sleep.assert_not_called()
        self.assertFalse(self.target.exists())

    def test_destination_created_during_retry_is_never_overwritten(self):
        def occupied(_):
            self.target.mkdir()
            (self.target / 'keep.txt').write_text('Existing user data', encoding='utf-8')
        with patch.object(eb.os, 'replace', side_effect=windows_error(32)) as replace, \
                patch.object(eb.time, 'sleep', side_effect=occupied):
            with self.assertRaisesRegex(ValueError, 'must not exist'):
                eb.restore(self.archive, self.target)
            self.assertEqual(replace.call_count, 1)
        self.assertEqual((self.target / 'keep.txt').read_text(), 'Existing user data')
        self.assertEqual(list(self.base.glob('.restore-*')), [])

    def test_corruption_during_retry_prevents_publication(self):
        def corrupt(_):
            stage = next(self.base.glob('.restore-*'))
            record = next((stage / 'records').glob('*.json'))
            record.write_bytes(b'{}')
        with patch.object(eb.os, 'replace', side_effect=windows_error(5)) as replace, \
                patch.object(eb.time, 'sleep', side_effect=corrupt):
            with self.assertRaises(ValueError):
                eb.restore(self.archive, self.target)
            self.assertEqual(replace.call_count, 1)
        self.assertFalse(self.target.exists())
        self.assertEqual(list(self.base.glob('.restore-*')), [])


if __name__ == '__main__':
    unittest.main()
