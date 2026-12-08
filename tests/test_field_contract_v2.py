"""T01 synthetic contract/consumer tests; no automatic semantic recognition claim."""
import copy
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import kb
from jsonschema.exceptions import ValidationError


class FieldContractV2Tests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / 'store'
        kb.initialize(self.root)
        import pymupdf
        self.pdf = self.base / 'test.pdf'
        with pymupdf.open() as pdf:
            page = pdf.new_page()
            for y, text in [(50, 'TEST-POWER QFN-4 revision A'), (100, 'Recommended supply voltage (V)'),
                            (150, 'Minimum 0 Typical 3.3 Maximum 3.6'), (200, 'At 25 degC only. Footnote: disabled output is false.'),
                            (250, 'Pin 4 NC - no connect')]:
                page.insert_text((50, y), text)
            pdf.save(self.pdf)
        self.source = kb.add(self.root, self.pdf, 'test://power', kind='datasheet',
                             metadata={'manufacturer': 'Synthetic', 'mpn': 'TEST-POWER',
                                       'package': 'QFN-4', 'revision': 'A'})
        self.structure = eb.parse_pdf(self.root, self.source)['structure_record_id']
        self.doc, self.source_record = eb.load_structure(self.root, self.structure)

    def tearDown(self):
        self.temp.cleanup()

    def anchor(self, index):
        b = self.doc['pages'][0]['blocks'][index]
        return {'structure_record_id': self.structure, 'page': 1, 'block_id': b['id'], 'quote': b['text']}

    def payload(self, value=0):
        return {'schema_version': 2, 'set_id': 'synthetic-v2', 'structure_record_id': self.structure,
                'source_sha256': self.source_record['sha256'], 'fields': [{
                    'entity': {'manufacturer': 'Synthetic', 'mpn': 'TEST-POWER', 'package': 'QFN-4', 'document_revision': 'A'},
                    'field': 'supply_minimum', 'category': 'recommended', 'value': value, 'unit': 'V',
                    'conditions': {'temperature': '25 degC'}, 'assessment': 'extracted', 'value_state': 'known',
                    'reason': 'Synthetic contract candidate, not semantic validation', 'evidence': self.anchor(2),
                    'supporting_evidence': [{**self.anchor(1), 'role': 'header'}, {**self.anchor(3), 'role': 'condition'}]}]}

    def put(self, payload):
        p = self.base / 'fields.json'
        p.write_bytes(eb.encode(payload))
        return eb.import_assertions(self.root, p)['record_id']

    def test_all_consumers_keep_supports_zero_false_and_uncertainty(self):
        payload = self.payload()
        second = copy.deepcopy(payload['fields'][0])
        second.update(field='output_enabled', value=False, unit='')
        payload['fields'].append(second)
        record = self.put(payload)
        eb.build_index(self.root)
        rows = eb.fields(self.root, {'value_state': 'known'})['results']
        self.assertEqual(len(rows), 2)
        self.assertEqual({type(r['field']['value']) for r in rows}, {int, bool})
        for row in rows:
            self.assertEqual(len(row['supports']), 3)
            self.assertEqual(row['identity_status'], 'source-metadata-consistent')
            result = eb.resolve(self.root, row['chunk_id'])
            self.assertEqual(result['supports'], row['supports'])
            self.assertEqual(result['review_authentication'], 'unverified')
        pack = eb.context_pack(self.root, 'supply', budget=12000, filters={'kind': 'field'})
        self.assertEqual(len(pack['evidence']), 2)
        self.assertIn('Footnote', pack['context'])
        self.assertIn('"value": false', pack['context'])
        self.assertTrue(all(len(x['supports']) == 3 for x in pack['evidence']))
        small = eb.context_pack(self.root, 'supply', budget=200, filters={'kind': 'field'})
        self.assertFalse(small['evidence'])
        self.assertEqual(len(small['omissions']), 2)
        out = self.base / 'units.json'
        result = subprocess.run([sys.executable, str(Path(eb.__file__)), '--root', str(self.root),
                                 'export-units', '--output', str(out)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        exported = json.loads(out.read_text(encoding='utf-8'))
        fields = [x for x in exported['units'] if x['kind'] == 'field']
        self.assertEqual(len(fields), 2)
        self.assertTrue(all(len(x['supports']) == 3 for x in fields))
        self.assertEqual(eb.load_record(self.root, record)[0]['derived_from'], self.structure)
        self.assertTrue(eb.doctor(self.root)['ok'])

    def test_auxiliary_anchors_hash_and_cross_revision_are_checked(self):
        for modify in [lambda p: p['fields'][0]['supporting_evidence'][0].update(quote='invented'),
                       lambda p: p['fields'][0]['supporting_evidence'][1].update(block_id='fake'),
                       lambda p: p.update(source_sha256='0' * 64),
                       lambda p: p['fields'][0]['supporting_evidence'][0].update(structure_record_id='0' * 64)]:
            payload = self.payload()
            modify(payload)
            with self.assertRaises(ValueError):
                self.put(payload)
        self.assertFalse(any(r['kind'] == 'field-assertions' for r in kb.read_records(self.root)))

    def test_known_unknown_nc_and_absent_cannot_be_coerced(self):
        payload = self.payload()
        field = payload['fields'][0]
        for changes in [{'value_state': 'unknown'}, {'value': None}, {'value_state': 'absent'},
                        {'value_state': 'nc', 'value': None, 'unit': None}, {'reason': '   '}]:
            invalid = copy.deepcopy(payload)
            invalid['fields'][0].update(changes)
            with self.assertRaises((ValueError, ValidationError)):
                eb.validate_assertions(self.root, invalid)
        field.update(value_state='unknown', value=None, unit=None, evidence=None, supporting_evidence=[], reason='OCR not run')
        self.put(payload)
        eb.build_index(self.root)
        rows = eb.fields(self.root, {'value_state': 'unknown'})['results']
        self.assertEqual(len(rows), 1)
        self.assertIsNone(rows[0]['field']['value'])
        self.assertEqual(eb.resolve(self.root, rows[0]['chunk_id'])['supports'], [])
        self.assertIn('OCR not run', eb.context_pack(self.root, 'OCR', filters={'kind': 'field'})['context'])
        nc = self.payload()
        nc['set_id'] = 'nc'
        nc['fields'][0].update(value_state='nc', value=None, unit=None, category='pin', field='connection', evidence=self.anchor(4))
        nc['fields'][0]['entity']['pin'] = '4'
        self.assertTrue(eb.validate_assertions(self.root, nc))
        nc['fields'][0]['evidence'] = self.anchor(2)
        with self.assertRaisesRegex(ValueError, 'NC requires'):
            eb.validate_assertions(self.root, nc)

    def test_identity_conflicts_rejected_and_missing_identity_remains_unresolved(self):
        for key in ['mpn', 'manufacturer', 'package', 'document_revision']:
            p = self.payload()
            p['fields'][0]['entity'][key] = 'WRONG'
            with self.assertRaisesRegex(ValueError, 'identity mismatch'):
                eb.validate_assertions(self.root, p)
        p = self.payload()
        p['fields'][0]['entity']['document_revision'] = None
        self.put(p)
        eb.build_index(self.root)
        row = eb.fields(self.root)['results'][0]
        self.assertEqual(row['identity_status'], 'unresolved')
        self.assertIsNone(row['field']['entity']['document_revision'])
        self.assertIn('unresolved', eb.context_pack(self.root, 'supply', budget=12000, filters={'kind': 'field'})['context'])

    def test_review_declarations_are_not_automatic_human_validation(self):
        p = self.payload()
        f = p['fields'][0]
        f['assessment'] = 'validated'
        with self.assertRaises((ValueError, ValidationError)):
            eb.validate_assertions(self.root, p)
        f['review'] = {'reviewer': 'synthetic ai', 'method': 'synthetic test', 'reviewer_kind': 'ai',
                       'reviewed_at': '2026-12-08T10:00:00+08:00'}
        with self.assertRaises(ValidationError):
            eb.validate_assertions(self.root, p)
        f['assessment'] = 'reviewed'
        self.assertTrue(eb.validate_assertions(self.root, p))
        f['review']['reviewed_at'] = 'yesterday'
        with self.assertRaises((ValueError, ValidationError)):
            eb.validate_assertions(self.root, p)

    def test_pin_identity_and_cache_metadata_cannot_be_fabricated(self):
        p = self.payload()
        p['fields'][0].update(category='pin', field='function', value='GPIO')
        with self.assertRaises(ValidationError):
            eb.validate_assertions(self.root, p)
        self.put(self.payload()); eb.build_index(self.root)
        original = eb.fields(self.root)['results'][0]
        for change in [{'text': 'CACHE FALSE CLAIM 999 V'}, {'identity_status': 'authenticated'},
                       {'review_authentication': 'authenticated'}, {'assertion_schema_version': 1}]:
            row = copy.deepcopy(original)
            row.update(change)
            with closing(sqlite3.connect(self.root / 'index' / eb.INDEX)) as conn, conn:
                conn.execute('UPDATE units SET payload=? WHERE chunk_id=?', (json.dumps(row), row['chunk_id']))
            for consume in [lambda: eb.resolve(self.root, row['chunk_id']), lambda: eb.fields(self.root),
                            lambda: eb.context_pack(self.root, 'supply', filters={'kind': 'field'})]:
                with self.assertRaisesRegex(ValueError, 'Cached'):
                    consume()
            self.assertFalse(eb.doctor(self.root)['ok'])
        eb.build_index(self.root)
        self.assertTrue(eb.doctor(self.root)['ok'])

    def test_unknown_does_not_overwrite_conflicting_known_values(self):
        p = self.payload()
        known = copy.deepcopy(p['fields'][0]); known['value'] = 3.6
        unknown = copy.deepcopy(p['fields'][0]); unknown.update(value_state='unknown', value=None, unit=None)
        absolute = copy.deepcopy(known); absolute.update(category='absolute-maximum', value=4)
        p['fields'] += [known, unknown, absolute]
        self.put(p)
        eb.build_index(self.root)
        conflicts = eb.conflicts(self.root)['groups']
        self.assertEqual(len(conflicts), 1)
        self.assertEqual({x['field']['value'] for x in conflicts[0]['alternatives']}, {0, 3.6})
        self.assertEqual(eb.fields(self.root)['count'], 4)

    def test_source_supersession_hides_fields_but_preserves_immutable_history(self):
        record = self.put(self.payload())
        original = eb.load_record(self.root, record)[1].read_bytes()
        eb.build_index(self.root)
        source2 = self.base / 'new.md'
        source2.write_text('revision B', encoding='utf-8')
        kb.add(self.root, source2, 'test://power', kind='datasheet', supersedes=[self.source])
        with self.assertRaisesRegex(ValueError, 'stale'):
            eb.fields(self.root)
        eb.build_index(self.root)
        self.assertEqual(eb.fields(self.root)['count'], 0)
        self.assertEqual(eb.load_record(self.root, record)[1].read_bytes(), original)

    def test_stale_implementation_and_tampered_auxiliary_cache_are_rejected(self):
        self.put(self.payload()); eb.build_index(self.root)
        row = eb.fields(self.root)['results'][0]
        row['supports'][1]['quote'] = 'tampered cache'
        with closing(sqlite3.connect(self.root / 'index' / eb.INDEX)) as conn, conn:
            conn.execute('UPDATE units SET payload=? WHERE chunk_id=?', (json.dumps(row), row['chunk_id']))
        with self.assertRaisesRegex(ValueError, 'supports'):
            eb.resolve(self.root, row['chunk_id'])
        with closing(sqlite3.connect(self.root / 'index' / eb.INDEX)) as conn, conn:
            conn.execute('UPDATE metadata SET value=? WHERE key=?', (json.dumps('1.0.0'), 'version'))
        with self.assertRaisesRegex(ValueError, 'implementation is stale'):
            eb.fields(self.root)
        self.assertFalse(eb.doctor(self.root)['ok'])

    def test_v1_is_immutable_and_never_relabelled_as_v2_known(self):
        v2 = self.payload()
        field = {k: copy.deepcopy(v) for k, v in v2['fields'][0].items()
                 if k not in {'value_state', 'reason', 'supporting_evidence'}}
        del field['entity']['document_revision']
        old = {'schema_version': 1, 'set_id': 'legacy', 'fields': [field]}
        record = self.put(old)
        old_bytes = eb.load_record(self.root, record)[1].read_bytes()
        self.put(v2)
        eb.build_index(self.root)
        rows = eb.fields(self.root)['results']
        legacy = next(r for r in rows if r['record_id'] == record)
        self.assertEqual(legacy['value_state'], 'legacy-unspecified')
        self.assertEqual(legacy['identity_status'], 'legacy-unspecified')
        self.assertEqual(eb.load_record(self.root, record)[1].read_bytes(), old_bytes)
        self.assertEqual(eb.conflicts(self.root)['count'], 0)

    def test_v2_restore_rebuild_keeps_full_evidence_and_states(self):
        payload = self.payload(False)
        payload['fields'][0]['unit'] = ''
        self.put(payload)
        eb.build_index(self.root)
        before = eb.fields(self.root)['results']
        archive = self.base / 'backup.zip'
        eb.backup(self.root, archive)
        restored = self.base / 'restored'
        self.assertTrue(eb.restore(archive, restored)['ok'])
        eb.build_index(restored)
        self.assertEqual(eb.fields(restored)['results'], before)
        self.assertTrue(eb.doctor(restored)['ok'])
        self.assertEqual(eb.resolve(restored, before[0]['chunk_id'])['supports'], before[0]['supports'])

    def test_v2_rejected_and_old_annotation_contracts_do_not_become_design_facts(self):
        p = self.payload()
        p['fields'][0]['assessment'] = 'rejected'
        self.put(p); eb.build_index(self.root)
        self.assertEqual(eb.fields(self.root)['count'], 0)
        import validate_annotation
        import score_annotation
        # The two legacy contracts reject the new assertion envelope rather than score it as gold.
        from jsonschema import Draft202012Validator
        for schema_path in [validate_annotation.SCHEMA_PATH, score_annotation.PREDICTION_SCHEMA]:
            schema = json.loads(schema_path.read_text(encoding='utf-8'))
            self.assertTrue(list(Draft202012Validator(schema).iter_errors(p)))


if __name__ == '__main__':
    unittest.main()
