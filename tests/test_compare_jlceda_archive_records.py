import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from scripts import compare_jlceda_archive_records as tool
from scripts.audit_jlceda_archive_body import _documents


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/compare_jlceda_archive_records.py'


def row(kind, payload, *, atom_id='a', ticket=1, shell_extra=None):
    shell = {'type': kind, 'ticket': ticket}
    if atom_id is not None:
        shell['id'] = atom_id
    shell.update(shell_extra or {})
    text = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
    return (json.dumps(shell, separators=(',', ':')) + '||' + text + '|\n').encode('utf-8')


def head(kind='SCH_PAGE', uuid='synthetic-page', **extra):
    return row('DOCHEAD', {'docType': kind, 'uuid': uuid, 'client': 'fixture', **extra}, atom_id=None)


class ArchiveRecordComparisonTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=ROOT / '.runtime')
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.source = self.base / 'source'
        self.source.mkdir()
        self.source_file = self.source / 'page.esch2'
        self.archive = self.base / 'archive.epro2'

    def compare(self, before, after, **budgets):
        self.source_file.write_bytes(before)
        with zipfile.ZipFile(self.archive, 'w', zipfile.ZIP_DEFLATED) as stream:
            stream.writestr('project.epru', after)
        return tool.compare(self.archive, self.source, **budgets)

    @staticmethod
    def record(result):
        return result['documents'][0]['body_records'][0]

    def test_unique_id_type_change_and_ticket_are_field_changes_not_unrelated_records(self):
        result = self.compare(head() + row('LINE', {'x': 1}, ticket=3), head() + row('RECT', {'x': 1}, ticket=4))
        record = self.record(result)
        self.assertEqual(record['comparison'], 'fields-differ')
        self.assertEqual({change['json_pointer'] for change in record['shell_changes']}, {'/shell/type', '/shell/ticket'})
        self.assertEqual(record['source']['shell']['value']['ticket']['lexeme'], '3')
        self.assertEqual(record['archive']['shell']['value']['ticket']['lexeme'], '4')
        self.assertFalse(result['engineering_verified'])
        self.assertEqual(result['crdt_finalization'], 'not-run')

    def test_arrays_nested_keys_missing_null_bool_and_pointer_escapes_remain_distinct(self):
        before = {'a/b~': [None, True, {'x': 1}], 'removed': None}
        after = {'a/b~': [False, 1, {'x': 2}, None], 'added': None}
        result = self.compare(head() + row('ATTR', before), head() + row('ATTR', after))
        changes = {item['json_pointer']: item for item in self.record(result)['payload_changes']}
        self.assertIn('/payload/a~1b~0/2/x', changes)
        self.assertEqual(changes['/payload/a~1b~0/1']['source']['json_type'], 'boolean')
        self.assertEqual(changes['/payload/a~1b~0/1']['archive']['json_type'], 'number')
        self.assertEqual(changes['/payload/added']['source'], {'state': 'missing'})
        self.assertEqual(changes['/payload/added']['archive']['json_type'], 'null')
        self.assertEqual(changes['/payload/removed']['archive'], {'state': 'missing'})

    def test_number_lexemes_do_not_round_and_negative_zero_is_not_silently_erased(self):
        prefix = b'{"type":"ATTR","id":"a","ticket":1}||'
        before = head() + prefix + b'{"x":0.1000000000000000000001,"z":-0,"n":1}|\n'
        after = head() + prefix + b'{"x":0.1,"z":0,"n":1.0}|\n'
        changes = {item['json_pointer']: item for item in self.record(self.compare(before, after))['payload_changes']}
        self.assertEqual(changes['/payload/x']['source']['lexeme'], '0.1000000000000000000001')
        self.assertFalse(changes['/payload/x']['numeric_values_equal'])
        self.assertEqual(changes['/payload/z']['source']['lexeme'], '-0')
        self.assertEqual(changes['/payload/n']['change'], 'number-lexeme-change')

    def test_duplicate_ids_including_cross_type_history_are_ambiguous_and_not_arbitrated(self):
        before = head() + row('LINE', {'x': 1}, ticket=1) + row('RECT', {'x': 2}, ticket=99)
        result = self.compare(before, head() + row('RECT', {'x': 2}, ticket=99))
        record = self.record(result)
        self.assertEqual(record['comparison'], 'ambiguous-history')
        self.assertEqual(len(record['source_occurrences']), 2)
        self.assertNotIn('payload_changes', record)
        self.assertEqual(result['state'], 'blocked')
        self.assertEqual(result['coverage'], 'complete')

    def test_array_id_normalization_preserves_spelling_and_equivalent_duplicate_is_ambiguous(self):
        before = head() + row('PAD_NET', {'padNet': 'A'}, atom_id='[ "PAD_NET", "C1" ]')
        after = head() + row('PAD_NET', {'padNet': 'A'}, atom_id='["PAD_NET","C1"]')
        result = self.compare(before, after)
        record = self.record(result)
        self.assertEqual(record['record_key'], 'array:["PAD_NET","C1"]')
        self.assertEqual(record['shell_changes'][0]['json_pointer'], '/shell/id')
        result = self.compare(before + row('PAD_NET', {'padNet': 'B'}, atom_id='["PAD_NET","C1"]'), after)
        self.assertEqual(self.record(result)['comparison'], 'ambiguous-history')

    def test_no_id_bad_array_id_tombstone_and_control_state_are_explicitly_unsupported(self):
        records = [row('ATTR', {'x': 1}, atom_id=None), row('ATTR', {'x': 1}, atom_id='[0.1]'),
                   b'{"type":"ATTR","id":"a","ticket":1}|||\n',
                   row('DELETE_DOC', {'isDelete': True}), row('ATTR', {'x': 1}, shell_extra={'pend': False})]
        for atom in records:
            with self.subTest(atom=atom):
                result = self.compare(head() + atom, head() + row('ATTR', None))
                self.assertEqual(self.record(result)['comparison'], 'unsupported')
                self.assertEqual(result['state'], 'blocked')
                self.assertEqual(result['crdt_finalization'], 'not-run')

    def test_nested_array_ids_use_safe_integer_normalization_without_rounding_unsafe_ids(self):
        before = head() + row('PAD_NET', {'padNet': 'A'}, atom_id='["PAD_NET", ["C1",1.0],null]')
        after = head() + row('PAD_NET', {'padNet': 'A'}, atom_id='["PAD_NET",["C1",1],null]')
        record = self.record(self.compare(before, after))
        self.assertEqual(record['record_key'], 'array:["PAD_NET",["C1",1],null]')
        self.assertEqual(record['comparison'], 'fields-differ')
        for atom_id in ('[9007199254740993]', '[{"key":1}]'):
            result = self.compare(head() + row('ATTR', {}, atom_id=atom_id), head())
            self.assertEqual(self.record(result)['comparison'], 'unsupported')

    def test_tombstone_only_on_one_side_is_unsupported_and_disables_order_only_claim(self):
        a, b = row('ATTR', {}, atom_id='a'), row('ATTR', {}, atom_id='b')
        tombstone = b'{"type":"ATTR","id":"t","ticket":1}|||\n'
        result = self.compare(head() + a + b + tombstone, head() + b + a)
        order = result['documents'][0]['relative_order']
        self.assertEqual(order, {
            'coverage': 'partial',
            'source_record_keys': ['literal:a', 'literal:b'],
            'archive_record_keys': ['literal:b', 'literal:a'],
            'changed': True,
            'record_order_only_candidate': False,
        })
        entry = next(item for item in result['documents'][0]['body_records'] if item['comparison'] == 'unsupported')
        self.assertEqual(entry['presence'], 'source-only')
        self.assertIn('tombstone-replay-not-supported', entry['reasons'])

    def test_order_only_requires_full_unique_shell_and_payload_equality(self):
        a, b = row('LINE', {'x': 1}, atom_id='a'), row('LINE', {'x': 2}, atom_id='b')
        result = self.compare(head() + a + b, head() + b + a)
        order = result['documents'][0]['relative_order']
        self.assertTrue(order['changed'])
        self.assertTrue(order['record_order_only_candidate'])
        self.assertEqual(order['coverage'], 'complete')
        result = self.compare(head() + a + b, head() + row('LINE', {'x': 2}, atom_id='b', ticket=2) + a)
        self.assertFalse(result['documents'][0]['relative_order']['record_order_only_candidate'])

    def test_sign_flip_and_placeholder_are_only_navigation_diagnostics(self):
        result = self.compare(head() + row('COMPONENT', {'y': -7, 'yAxisDirection': 'up'}), head() + row('COMPONENT', {'y': 7}))
        changes = self.record(result)['payload_changes']
        self.assertEqual({item['diagnostic'] for item in changes},
                         {'coordinate-sign-flip-candidate', 'axis-direction-metadata-change-candidate'})
        result = self.compare(head() + row('ELE_PLACEHOLDER', {'dataType': 'LINE', 'max': 9}),
                              head() + row('ELE_PLACEHOLDER', {'dataType': 'VIA', 'max': 10}))
        record = self.record(result)
        self.assertEqual(record['diagnostic'], 'placeholder-record-candidate')
        self.assertEqual(len(record['payload_changes']), 2)
        self.assertFalse(result['engineering_verified'])

    def test_locations_include_BOM_blank_lines_CRLF_and_native_record_position(self):
        header = b'\xef\xbb\xbf' + head().replace(b'\n', b'\r\n')
        atom = row('ATTR', {'x': 1}).replace(b'\n', b'\r\n')
        data = header + b'\n' + atom
        sink = {}
        ordinary = _documents(data)
        located = _documents(data, locations=sink)
        self.assertEqual(ordinary, located)
        block = next(iter(located.values()))[0]
        self.assertEqual(sink[id(block[1])], {'line_number': 3, 'byte_offset': len(header) + 1,
                                           'record_index': 1, 'document_occurrence': 0})
        result = self.compare(data, head() + row('ATTR', {'x': 2}))
        source = self.record(result)['source']['locator']
        self.assertEqual(source['line_number'], 3)
        self.assertEqual(source['byte_offset'], len(header) + 1)
        self.assertEqual(len(source['container_sha256']), 64)
        self.assertEqual(len(source['raw_line_sha256']), 64)

    def test_duplicate_document_or_changed_document_type_is_not_guessed(self):
        source = head() + row('ATTR', {'x': 1})
        result = self.compare(source + source, source)
        self.assertEqual(result['documents'][0]['comparison'], 'missing-or-ambiguous')
        self.assertEqual(result['documents'][0]['source_occurrences'], 2)
        result = self.compare(source, head('PCB') + row('ATTR', {'x': 1}))
        self.assertEqual(result['documents'][0]['archive_occurrences'], 0)
        self.assertEqual(result['scope']['archive_without_supported_source'][0]['doc_type'], 'PCB')

    def test_embedded_library_docs_are_located_as_outside_suffix_contract(self):
        raw = head() + row('ATTR', {'x': 1}) + head('FOOTPRINT', 'library-footprint') + row('PAD', {'x': 3})
        result = self.compare(raw, head() + row('ATTR', {'x': 1}))
        outside = result['scope']['source_documents_outside_suffix_contract']
        self.assertEqual(len(outside), 1)
        self.assertEqual(outside[0]['doc_type'], 'FOOTPRINT')
        self.assertEqual(outside[0]['occurrences'][0]['locator']['line_number'], 3)
        self.assertEqual(len(result['documents']), 1)

    def test_field_depth_and_output_budgets_are_explicit_partial_blockers(self):
        before, after = head() + row('ATTR', {'x': 1, 'y': 2}), head() + row('ATTR', {'x': 2, 'y': 3})
        result = self.compare(before, after, max_fields=1)
        self.assertEqual((result['state'], result['coverage']), ('blocked', 'partial'))
        self.assertIn('field-difference-budget-exceeded', result['blockers'])
        self.assertEqual(result['field_differences_emitted'], 0)
        nested = 1
        for _ in range(68):
            nested = {'x': nested}
        result = self.compare(head() + row('ATTR', nested), head() + row('ATTR', {'x': 2}))
        self.assertEqual(result['coverage'], 'partial')
        result = self.compare(head() + row('ATTR', {'x': 'before' * 600}), head() + row('ATTR', {'x': 'after' * 600}), max_output_bytes=1024)
        self.assertEqual((result['state'], result['coverage']), ('blocked', 'partial'))
        self.assertIn('output-byte-budget-exceeded', result['blockers'])
        self.assertLessEqual(len(json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode()) + 1, 1024)

    def test_malformed_unique_JSON_and_no_header_are_rejected(self):
        for invalid in (b'{"type":"ATTR","id":"a"}||{"x":1,"\\u0078":2}|\n',
                        b'{"type":"ATTR","id":"a"}||{"x":NaN}|\n', b'broken-row\n'):
            with self.subTest(invalid=invalid), self.assertRaises((ValueError, TypeError)):
                self.compare(head() + invalid, head())
        with self.assertRaises(ValueError):
            self.compare(row('ATTR', {'x': 1}), head())

    def test_output_budget_exact_boundary_counts_all_final_fields_and_LF(self):
        second = head(uuid='synthetic-page-2')
        before = head() + row('ATTR', {'x': '保存前 Ω', 'y': 2}) + second + row('ATTR', {'x': 'A'})
        after = head() + row('ATTR', {'x': '保存后 🙂', 'y': 3}) + second + row('ATTR', {'x': '北京'})
        seed = self.compare(before, after, max_output_bytes=100000)
        self.assertEqual(len(seed['documents']), 2)
        exact_limit = len(tool.serialize_report(seed))
        for _ in range(5):
            seed['budgets']['max_output_bytes'] = exact_limit
            adjusted = len(tool.serialize_report(seed))
            if adjusted == exact_limit:
                break
            exact_limit = adjusted
        exact = tool.compare(self.archive, self.source, max_output_bytes=exact_limit)
        self.assertEqual(exact['coverage'], 'complete')
        self.assertEqual(len(tool.serialize_report(exact)), exact_limit)
        short = tool.compare(self.archive, self.source, max_output_bytes=exact_limit - 1)
        self.assertEqual((short['state'], short['coverage']), ('blocked', 'partial'))
        self.assertIn('output-byte-budget-exceeded', short['blockers'])
        self.assertEqual(short['field_differences_emitted'], 0)
        self.assertLessEqual(len(tool.serialize_report(short)), exact_limit - 1)
        for offset, expected_exit in ((0, 0), (-1, 2)):
            output = self.base / ('boundary' + str(offset) + '.json')
            limit = exact_limit + offset
            result = subprocess.run([sys.executable, str(SCRIPT), str(self.archive), str(self.source),
                '--max-output-bytes', str(limit), '--output', str(output)], capture_output=True, text=True)
            self.assertEqual(result.returncode, expected_exit, result.stdout + result.stderr)
            self.assertLessEqual(output.stat().st_size, limit)
            self.assertTrue(output.read_bytes().endswith(b'\n'))

    def test_invalid_utf8_output_reports_position_in_complete_document_prefix(self):
        second = head(uuid='synthetic-page-2')
        before = head() + row('ATTR', {'x': '第一页'}) + second + row('ATTR', {'x': 'before'})
        marker = 'surrogate-position-marker'
        after = head() + row('ATTR', {'x': 'first page'}) + second + row('ATTR', {'x': marker})
        expected = tool.serialize_report(self.compare(before, after)).decode('utf-8').index(marker)
        with self.assertRaises(UnicodeEncodeError) as rejected:
            self.compare(before, after.replace(marker.encode('ascii'), b'\\ud800'))
        self.assertEqual(rejected.exception.start, expected)

    def test_hardlink_and_changed_input_cannot_form_a_diagnostic_success(self):
        raw = head() + row('ATTR', {'x': 1})
        self.compare(raw, raw)
        (self.base / 'archive-link.epro2').hardlink_to(self.archive)
        with self.assertRaises(ValueError):
            tool.compare(self.archive, self.source)
        (self.base / 'archive-link.epro2').unlink()
        original = tool.read
        changed = []
        def mutate(path, *args):
            result = original(path, *args)
            if Path(path) == self.source_file and not changed:
                self.source_file.write_bytes(head() + row('ATTR', {'x': 2}))
                changed.append(True)
            return result
        with patch.object(tool, 'read', side_effect=mutate), self.assertRaisesRegex(ValueError, 'input changed'):
            tool.compare(self.archive, self.source)

    def test_CLI_preserves_existing_output_and_partial_exit_is_nonzero(self):
        raw = head() + row('ATTR', {'x': 1, 'y': 2})
        self.compare(raw, head() + row('ATTR', {'x': 2, 'y': 3}))
        output = self.base / 'result.json'
        command = [sys.executable, str(SCRIPT), str(self.archive), str(self.source), '--output', str(output)]
        result = subprocess.run(command + ['--max-fields', '1'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertEqual(json.loads(output.read_text(encoding='utf-8'))['coverage'], 'partial')
        before = output.read_bytes()
        result = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(output.read_bytes(), before)


if __name__ == '__main__':
    unittest.main()
