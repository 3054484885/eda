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

    def test_receipt_bound_coverage_keeps_archive_only_and_missing_disk_pairs(self):
        extra = row('DOCHEAD', {'docType': 'DEVICE', 'uuid': 'archive-device'})
        missing = row('DOCHEAD', {'docType': 'PCB', 'uuid': 'disk-pcb'})
        (self.root / 'b.epcb2').write_bytes(missing + self.first)
        self.save(self.head + self.first + extra + self.second)
        raw = self.archive.read_bytes()
        receipt = {'status': 'scoped-project-archive-and-page-source-observed',
                   'project_bytes_unchanged': True, 'engineering_verified': False,
                   'revision_authority': 'unknown', 'process_exit_code': 0,
                   'archive_sha256': hashlib.sha256(raw).hexdigest(), 'archive_bytes': len(raw)}
        result = audit(self.archive, self.root, receipt)
        self.assertEqual(result['archive_receipt_binding'], 'bytes-match')
        self.assertEqual(result['revision_authority'], 'unknown')
        self.assertEqual(result['coverage'], {
            'source_document_occurrences_by_kind': {'PCB': 1, 'SCH_PAGE': 1},
            'source_documents_outside_suffix_contract': [],
            'archive_document_occurrences_by_kind': {'DEVICE': 1, 'SCH_PAGE': 1},
            'archive_without_disk_match': [{'kind': 'DEVICE', 'uuid': 'archive-device', 'archive_occurrences': 1}],
        })
        self.assertEqual(result['documents'][0]['archive_occurrences'], 0)
        for tampered in ({'archive_sha256': '0' * 64}, {'archive_bytes': len(raw) + 1},
                         {'revision_authority': 'host-readback'}, {'process_exit_code': False}):
            with self.subTest(tampered=tampered), self.assertRaisesRegex(ValueError, 'receipt mismatch'):
                audit(self.archive, self.root, {**receipt, **tampered})

    def test_reports_documents_outside_disk_suffix_contract(self):
        embedded = row('DOCHEAD', {'docType': 'PCB', 'uuid': 'outside-suffix'})
        (self.root / 's.esch2').write_bytes(self.head + self.first + embedded + self.second)
        self.save(self.head + self.first)
        coverage = audit(self.archive, self.root)['coverage']
        self.assertEqual(coverage['source_document_occurrences_by_kind'], {'SCH_PAGE': 1})
        self.assertEqual(coverage['source_documents_outside_suffix_contract'], [
            {'kind': 'PCB', 'uuid': 'outside-suffix', 'path': 's.esch2', 'occurrences': 1},
        ])

    def test_manifest_denominator_survives_missing_page_on_both_sides(self):
        page_b = row('DOCHEAD', {'docType': 'SCH_PAGE', 'uuid': 'page-b'}) + self.first
        second = self.root / 'b.esch2'
        inventory = {'schema_version': 1, 'excluded': [], 'documents': [
            {'doc_type': 'SCH_PAGE', 'uuid': 'synthetic-page', 'path': 's.esch2'},
            {'doc_type': 'SCH_PAGE', 'uuid': 'page-b', 'path': 'b.esch2'},
        ]}
        second.write_bytes(page_b)
        self.save(self.head + self.first + page_b)
        def coverage():
            return audit(self.archive, self.root, manifest_inventory=inventory)['coverage']['manifest_inventory']

        self.assertEqual(coverage()['paired_documents'], 2)
        second.rename(self.root / 'wrong.esch2')
        self.assertEqual(coverage()['documents'][1]['source_status'], 'wrong-path')
        self.assertEqual(coverage()['paired_documents'], 1)
        second.write_bytes(page_b)
        self.assertEqual(coverage()['documents'][1]['source_status'], 'ambiguous')
        (self.root / 'wrong.esch2').unlink()
        self.save(self.head + self.first + page_b + page_b)
        self.assertEqual(coverage()['documents'][1]['archive_status'], 'ambiguous')
        second.unlink()
        self.save(self.head + self.first)
        report = coverage()
        self.assertEqual((report['expected_documents'], report['paired_documents']), (2, 1))
        self.assertEqual(report['documents'][1]['source_status'], 'missing')
        self.assertEqual(report['documents'][1]['archive_status'], 'missing')

    def test_rejects_duplicate_payload_keys_and_documents_without_header(self):
        for raw in (self.head + b'{"type":"COMPONENT"}||{"x":1,"x":2}|\n', self.first):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                _documents(raw)

    def test_later_archive_values_preserve_strict_decoding_and_original_locations(self):
        invalid = (
            (b'{"type":"WIRE","ty\\u0070e":"ATTR"}||{}|\n', 'duplicate JSON key'),
            (b'{"type":"WIRE"}||{"value":NaN}|\n', 'nonfinite JSON constant'),
            (b'{"type":"WIRE"}||{} {}|\n', 'Extra data'),
            (b'{"type":"WIRE"}||\xef\xbb\xbf{}|\n', 'Unexpected UTF-8 BOM'),
        )
        prefix = self.head + b'\r\n' + self.first
        for tail, message in invalid:
            with self.subTest(tail=tail), self.assertRaisesRegex(ValueError, message):
                _documents(prefix + tail)
        with self.assertRaisesRegex(ValueError, 'Unexpected UTF-8 BOM'):
            _documents(prefix + invalid[-1][0], parse_float=str)
        last = b'{"type":"WIRE"}||{"x":2}|\r'
        locations = {}
        records = _documents(prefix + last, locations=locations)['SCH_PAGE', 'synthetic-page'][0]
        self.assertEqual(records[-1], (last, {'type': 'WIRE'}, {'x': 2}))
        self.assertEqual(locations[id(records[-1])], {
            'line_number': 4, 'byte_offset': len(prefix), 'record_index': 2, 'document_occurrence': 0,
        })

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

    def test_changed_payload_does_not_skip_invalid_shell_validation(self):
        invalid_shell = b'{"type":"COMPONENT","ticket":1e999}||{"x":2}|\n'
        self.save(self.head + invalid_shell + self.second)
        with self.assertRaisesRegex(ValueError, 'Out of range float'):
            audit(self.archive, self.root)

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
        self.assertEqual([p['unmatched_from_payloads'] for p in report['pairs']], [{}, {'COMPONENT': 1}, {'COMPONENT': 1}])
        self.assertEqual([p['unmatched_to_payloads'] for p in report['pairs']], [{}, {}, {}])
        self.assertFalse(report['pairs'][0]['raw_record_lines_equal'])
        with self.assertRaisesRegex(ValueError, 'outside scope'):
            audit_live_page(self.archive, disk, active, {**receipt, 'page_uuid': 'wrong-page'})
        active.write_bytes(active.read_bytes() + b'\n')
        with self.assertRaisesRegex(ValueError, 'bytes do not match'):
            audit_live_page(self.archive, disk, active, receipt)
        invalid = self.head + b'{"type":"COMPONENT","ticket":1e999}||{"x":-1e999}|\n'
        active.write_bytes(invalid)
        with self.assertRaises(ValueError) as shell_error:
            json.dumps({'ticket': float('inf')}, sort_keys=True, allow_nan=False)
        with self.assertRaises(ValueError) as live_error:
            audit_live_page(self.archive, disk, active,
                            {**receipt, 'page_source_sha256': digest(active), 'page_source_bytes': len(invalid)})
        self.assertEqual(str(live_error.exception), str(shell_error.exception))

    def test_paired_enet_requires_both_exact_artifacts_and_retains_unknown_scope(self):
        self.save(self.head + self.first)
        enet = self.root / 'observed.enet'
        raw = b'{"projectId":"fixture-project", "components":{"R1":{}}}\r\n'
        enet.write_bytes(raw)
        digest = lambda data: hashlib.sha256(data).hexdigest()
        receipt = {**dict.fromkeys(('board_uuid', 'page_uuid', 'schematic_uuid', 'enet_context_tab_id',
                                    'supervisor_run_id', 'session_id', 'invocation_id'), 'fixture'),
                   'status': 'scoped-project-archive-and-enet-observed', 'project_uuid': 'fixture-project',
                   'project_bytes_unchanged': True, 'engineering_verified': False, 'process_exit_code': 0,
                   'atomic_snapshot': False, 'revision_authority': 'unknown', 'archive_scope': 'project-export',
                   'enet_page_scope': 'unknown', 'archive_sha256': digest(self.archive.read_bytes()),
                   'archive_bytes': self.archive.stat().st_size, 'enet_bytes': len(raw),
                   'enet_sha256': digest(raw), 'enet_component_count': 1}
        report = audit(self.archive, self.root, receipt, enet)['enet_observation']
        self.assertEqual(report['enet_receipt_binding'], 'bytes-match')
        self.assertEqual(report['page_scope'], 'unknown')
        self.assertEqual(report['revision_authority'], 'unknown')
        with self.assertRaisesRegex(ValueError, 'must be supplied together'):
            audit(self.archive, self.root, receipt)
        for edit, error in (({'project_uuid': 'other-project'}, 'project identity'),
                            ({'enet_component_count': 2}, 'component count'),
                            ({'enet_page_scope': 'active-page'}, 'invalid paired ENET context'),
                            ({'invocation_id': ''}, 'invalid paired ENET context'),
                            ({'atomic_snapshot': True}, 'invalid paired ENET context'),
                            ({'archive_sha256': '0' * 64}, 'archive bytes')):
            with self.subTest(edit=edit), self.assertRaisesRegex(ValueError, error):
                audit(self.archive, self.root, {**receipt, **edit}, enet)
        enet.write_bytes(raw.replace(b'R1', b'R2'))
        with self.assertRaisesRegex(ValueError, 'ENET bytes do not match'):
            audit(self.archive, self.root, receipt, enet)
