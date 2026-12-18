from pathlib import Path
import hashlib
import json
import tempfile
import unittest
import zipfile

from scripts.audit_jlceda_archive_body import _documents, audit, audit_live_page


def row(kind, value, **extra):
    return (json.dumps({'type': kind, **extra}) + '||' + json.dumps(value) + '|\n').encode()


class ArchiveBodyAuditTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.root = base / 'source'
        self.root.mkdir()
        self.archive = base / 'sample.epro2'
        self.head = row('DOCHEAD', {'docType': 'SCH_PAGE', 'uuid': 'synthetic-page', 'client': 'before'})
        self.first = row('COMPONENT', {'x': 1}, ticket=1)
        self.second = row('WIRE', {'net': 'a'}, ticket=2)
        (self.root / 's.esch2').write_bytes(self.head + self.first + self.second)

    def save(self, data):
        with zipfile.ZipFile(self.archive, 'w') as z:
            z.writestr('fixture.epru', data)

    def test_distinguishes_shell_and_header_changes_from_ordered_body(self):
        head = self.head.replace(b'before', b'after')
        self.save(head + row('COMPONENT', {'x': 1}, ticket=99) + self.second)
        report = audit(self.archive, self.root)
        self.assertEqual(report['revision_authority'], 'unknown')
        self.assertFalse(report['engineering_verified'])
        doc = report['documents'][0]
        self.assertFalse(doc['raw_record_lines_equal'])
        self.assertTrue(doc['ordered_body_payloads_equal'])
        self.assertFalse(doc['ordered_body_shell_and_payloads_equal'])
        self.assertEqual(doc['head_payload_changed_keys'], ['client'])
        self.save(head + self.second + self.first)
        doc = audit(self.archive, self.root)['documents'][0]
        self.assertFalse(doc['ordered_body_payloads_equal'])
        self.assertEqual(doc['unmatched_source_payloads'], {})

    def test_changed_payload_counts_both_sides_and_duplicates_block_match(self):
        self.save(self.head + row('COMPONENT', {'x': 2}) + self.second)
        doc = audit(self.archive, self.root)['documents'][0]
        self.assertEqual(doc['unmatched_source_payloads'], {'COMPONENT': 1})
        self.assertEqual(doc['unmatched_archive_payloads'], {'COMPONENT': 1})
        self.save(self.head + self.first + self.second + self.head + self.first + self.second)
        doc = audit(self.archive, self.root)['documents'][0]
        self.assertEqual(doc['comparison'], 'missing-or-ambiguous')
        self.assertNotIn('ordered_body_payloads_equal', doc)

    def test_rejects_duplicate_payload_keys_and_documents_without_header(self):
        for raw in (self.head + b'{"type":"COMPONENT"}||{"x":1,"x":2}|\n', self.first):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                _documents(raw)

    def test_axis_observation_never_normalizes_or_matches_duplicate_record_ids(self):
        (self.root / 's.esch2').write_bytes(self.head + row('COMPONENT', {'y': -7}, id='exact'))
        self.save(self.head + row('COMPONENT', {'y': 7}, id='exact'))
        doc = audit(self.archive, self.root)['documents'][0]
        self.assertEqual(doc['axis_field_diagnostic'], {'unique_body_id_pairs': 1, 'sign_flip': 1, 'other_numeric_delta': 0})
        self.assertFalse(doc['ordered_body_payloads_equal'])
        self.save(self.head + row('COMPONENT', {'y': 7}, id='exact') * 2)
        doc = audit(self.archive, self.root)['documents'][0]
        self.assertEqual(doc['axis_field_diagnostic']['unique_body_id_pairs'], 0)

    def test_missing_interior_trailer_is_rejected_and_final_tombstone_is_distinct(self):
        with self.assertRaisesRegex(ValueError, 'missing native row terminator'):
            _documents(self.head + self.first.replace(b'|\n', b'\n') + self.second)
        tombstone = b'{"type":"COMPONENT"}||'
        (self.root / 's.esch2').write_bytes(self.head + tombstone + b'|\r\n')
        self.save(self.head + tombstone + b'\n')
        self.assertTrue(audit(self.archive, self.root)['documents'][0]['ordered_body_shell_and_payloads_equal'])
        self.save(self.head + tombstone + b'null|\n')
        self.assertFalse(audit(self.archive, self.root)['documents'][0]['ordered_body_payloads_equal'])

    def test_three_way_comparison_requires_pinned_bytes_and_page(self):
        self.save(self.head + self.second)
        disk = self.root / 's.esch2'
        active = self.root / 'active-page.txt'
        active.write_bytes(self.head.replace(b'before', b'active') + self.first + self.second)
        digest = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
        receipt = {'status': 'scoped-project-archive-and-page-source-observed', 'project_bytes_unchanged': True,
                   'engineering_verified': False, 'revision_authority': 'unknown', 'process_exit_code': 0,
                   'page_uuid': 'synthetic-page', 'archive_sha256': digest(self.archive),
                   'archive_bytes': self.archive.stat().st_size, 'source_page_file_sha256': digest(disk),
                   'page_source_sha256': digest(active), 'page_source_bytes': active.stat().st_size}
        report = audit_live_page(self.archive, disk, active, receipt)
        self.assertEqual([p['ordered_body_payloads_equal'] for p in report['pairs']], [True, False, False])
        self.assertFalse(report['pairs'][0]['raw_record_lines_equal'])
        with self.assertRaisesRegex(ValueError, 'outside scope'):
            audit_live_page(self.archive, disk, active, {**receipt, 'page_uuid': 'wrong-page'})
        active.write_bytes(active.read_bytes() + b'\n')
        with self.assertRaisesRegex(ValueError, 'bytes do not match'):
            audit_live_page(self.archive, disk, active, receipt)
