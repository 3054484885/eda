"""Layout/consumer failure cases; synthetic fixtures are not model accuracy."""
import copy
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import kb
import structure_chunks as sc


def fixture_document():
    pages = []
    for n, y in [(1, 380), (2, 40)]:
        rows = [['Parameter', 'Min (V)', 'Max (V)']] + [
            [f'ROW-{n}-{i:02d}-' + 'x' * 65, '0', '3.6'] for i in range(22)]
        pages.append({'page': n, 'width': 600, 'height': 1000, 'original_rotation': 0,
                      'blocks': [{'id': f'p{n}-note', 'type': 'text', 'bbox': [20, 930, 570, 950],
                                  'text': f'Note-{n}: 25 degC only; page context, not classified footnote.'}],
                      'tables': [{'id': f'p{n}-table0', 'bbox': [20, y, 570, y + 23 * 22],
                                  'rows': rows, 'cells': [], 'assessment': 'extracted',
                                  'header': {'names': rows[0], 'bbox': [20, y, 570, y + 22], 'external': False},
                                  'row_cells': [[[20 + c * 180, y + r * 22, 20 + (c + 1) * 180, y + (r + 1) * 22]
                                                 for c in range(3)] for r in range(23)]}], 'images': []})
    return {'schema_version': 2, 'assessment': 'extracted', 'pages': pages, 'warnings': []}


class StructureChunkTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / 'store'
        p = self.base / 'source.txt'
        p.write_text('Explicit synthetic layout fixture; not manufacturer extraction.', encoding='utf-8')
        self.source = kb.add(self.root, p, 'test://t02/layout', kind='datasheet')
        self.doc = fixture_document()
        self.doc.update(source_record_id=self.source, source_sha256=eb.load_record(self.root, self.source)[0]['sha256'])

    def tearDown(self):
        self.temp.cleanup()

    def save(self, document=None):
        return eb.save_artifact(self.root, document or self.doc, 'test://t02/structure', 'document-structure', self.source)

    def units(self):
        with closing(sqlite3.connect(self.root / 'index' / eb.INDEX)) as conn:
            return [eb.checked_cached_unit(self.root, json.loads(row[0]))
                    for row in conn.execute('SELECT payload FROM units ORDER BY chunk_id')]

    def test_long_tables_keep_every_row_header_units_and_cross_page_context(self):
        specs = list(sc.table_specs(self.doc))
        self.assertGreater(len(specs), 2)
        for page in [1, 2]:
            rows = [r for p, _ in specs if p['table']['page'] == page for r in p['table']['row_indices']]
            self.assertEqual(rows, list(range(1, 23)))
        for payload, anchors in specs:
            self.assertEqual(payload['header']['names'], ['Parameter', 'Min (V)', 'Max (V)'])
            self.assertEqual({x['page'] for x in payload['context']}, {1, 2})
            self.assertEqual(payload['continuation_candidates'][0]['state'], 'candidate')
            self.assertEqual({x['page'] for x in anchors}, {1, 2})
            self.assertEqual(len(payload['table']['rows']), len(payload['table']['row_cells']))

    def test_unknown_header_and_legacy_geometry_keep_whole_table(self):
        self.doc['pages'][0]['tables'][0]['header'] = None
        payloads = [p for p, _ in sc.table_specs(self.doc) if p['table']['page'] == 1]
        self.assertEqual(len(payloads), 1)
        self.assertEqual(payloads[0]['header_status'], 'unknown')
        self.assertEqual(payloads[0]['table']['row_indices'], list(range(23)))
        self.assertFalse(payloads[0]['continuation_candidates'])
        self.doc['schema_version'] = 1
        for page in self.doc['pages']:
            for t in page['tables']:
                t.pop('header'); t.pop('row_cells')
        self.save(); eb.build_index(self.root)
        for u in self.units():
            if u['kind'] == 'table':
                self.assertIn('row-geometry-unresolved-whole-table', u['table_evidence']['boundaries'])

    def test_continuation_rejects_wrong_headers_columns_position_and_nonadjacency(self):
        for mutation in ['header', 'columns', 'position', 'nonadjacent']:
            doc = copy.deepcopy(self.doc)
            table = doc['pages'][1]['tables'][0]
            if mutation == 'header': table['header']['names'][0] = 'Other'
            if mutation == 'columns': table['rows'][3].append('unexpected')
            if mutation == 'position': table['bbox'][1] = 700
            if mutation == 'nonadjacent':
                doc['pages'][1]['page'] = 3
                doc['pages'].insert(1, {'page': 2, 'width': 600, 'height': 1000, 'blocks': [], 'tables': []})
            self.assertTrue(all(not p['continuation_candidates'] for p, _ in sc.table_specs(doc)), mutation)

    def test_unknown_cells_zero_false_and_long_single_row_are_never_filled_or_cut(self):
        table = self.doc['pages'][0]['tables'][0]
        table['rows'][1] = ['LONG-' + 'z' * 4000, 0, False]
        table['rows'][2] = ['UNKNOWN', None, '']
        payloads = [p for p, _ in sc.table_specs(self.doc) if p['table']['page'] == 1]
        long = next(p for p in payloads if 1 in p['table']['row_indices'])
        self.assertEqual(long['table']['rows'], [table['rows'][1]])
        unknown = next(p for p in payloads if 2 in p['table']['row_indices'])
        self.assertIn(['UNKNOWN', None, ''], unknown['table']['rows'])
        self.save(); eb.build_index(self.root)
        exported = self.units()
        actual = next(u for u in exported if u['kind'] == 'table' and 1 in u['locator']['row_indices'] and u['locator']['page'] == 1)
        self.assertIs(actual['table_evidence']['table']['rows'][0][2], False)
        pack = eb.context_pack(self.root, 'LONG', filters={'kind': 'table'}, budget=1200)
        self.assertEqual(pack['state'], 'insufficient-evidence')
        self.assertTrue(any(o['reason'] == 'complete-layout-evidence-exceeds-budget' for o in pack['omissions']))

    def test_export_context_resolve_recovery_and_doctor_keep_all_supports(self):
        self.save(); eb.build_index(self.root)
        original = self.units()
        table = next(u for u in original if u['kind'] == 'table')
        resolved = eb.resolve(self.root, table['chunk_id'])
        self.assertEqual(resolved['supports'], table['supports'])
        pack = eb.context_pack(self.root, 'ROW', budget=30000, filters={'kind': 'table'}, max_per_page=1)
        self.assertEqual(len(pack['evidence']), 1)
        self.assertEqual({s['page'] for s in pack['evidence'][0]['supports']}, {1, 2})
        self.assertIn('Note-2', pack['context'])
        self.assertTrue(any(o['reason'] == 'complete-layout-evidence-page-cap' for o in pack['omissions']))
        self.assertLessEqual(pack['used_chars'], 30000)
        backup = self.base / 'backup.zip'
        eb.backup(self.root, backup)
        restored = self.base / 'restored'
        eb.restore(backup, restored); eb.build_index(restored)
        with closing(sqlite3.connect(restored / 'index' / eb.INDEX)) as conn:
            after = [eb.checked_cached_unit(restored, json.loads(r[0])) for r in conn.execute('SELECT payload FROM units ORDER BY chunk_id')]
        self.assertEqual(original, after)
        self.assertTrue(eb.doctor(self.root)['ok']); self.assertTrue(eb.doctor(restored)['ok'])

    def test_cache_layout_and_support_forgery_fail_even_with_valid_recomputed_core(self):
        self.save(); eb.build_index(self.root)
        table = next(u for u in self.units() if u['kind'] == 'table')
        for key in ['supports', 'table_evidence', 'text']:
            forged = copy.deepcopy(table)
            if key == 'supports': forged[key][0]['page'] = 900
            if key == 'table_evidence': forged[key]['header']['names'][0] = 'Forged'
            if key == 'text': forged[key] = 'valid-looking wrong cached rows'
            forged['chunk_id'] = eb.identity({k: forged[k] for k in ['record_id', 'source_record_id', 'kind', 'text', 'locator']})
            with self.assertRaises(ValueError): eb.checked_cached_unit(self.root, forged)
        with closing(sqlite3.connect(self.root / 'index' / eb.INDEX)) as conn:
            forged = copy.deepcopy(table); forged['supports'] = []
            conn.execute('UPDATE units SET payload=? WHERE chunk_id=?', (json.dumps(forged), table['chunk_id']))
            conn.commit()
        self.assertFalse(eb.doctor(self.root)['ok'])

    def test_invalid_row_geometry_rejected_and_text_block_not_sliced(self):
        self.doc['pages'][0]['blocks'][0]['text'] = 'Long paragraph ' + 'x' * 5000
        record = self.save(); eb.build_index(self.root)
        u = next(u for u in self.units() if u['kind'] == 'text' and u['locator']['page'] == 1)
        self.assertEqual(u['text'], self.doc['pages'][0]['blocks'][0]['text'])
        self.assertEqual(len(list(eb.split_text('x' * 8000))), 1)
        self.doc['pages'][0]['tables'][0]['row_cells'][0].pop()
        bad = eb.save_artifact(self.root, self.doc, 'test://bad', 'document-structure', self.source)
        with self.assertRaisesRegex(ValueError, 'geometry'): eb.load_structure(self.root, bad)
        self.assertEqual(eb.load_structure(self.root, record)[0]['schema_version'], 2)

    def test_missing_nonempty_cell_geometry_keeps_whole_table_but_merged_null_survives(self):
        table = self.doc['pages'][0]['tables'][0]
        table['row_cells'] = [[None] * len(row) for row in table['rows']]
        payloads = [p for p, _ in sc.table_specs(self.doc) if p['table']['page'] == 1]
        self.assertEqual(len(payloads), 1)
        self.assertIn('row-geometry-unresolved-whole-table', payloads[0]['boundaries'])
        self.assertEqual(payloads[0]['table']['rows'], table['rows'])
        self.assertEqual(payloads[0]['table']['row_cells'], table['row_cells'])
        partial = fixture_document()
        partial['pages'][0]['tables'][0]['row_cells'][1][1] = None
        p = next(p for p, _ in sc.table_specs(partial) if p['table']['page'] == 1)
        self.assertEqual(p['table']['row_cells'], partial['pages'][0]['tables'][0]['row_cells'])
        self.assertIn('row-geometry-unresolved-whole-table', p['boundaries'])
        merged = fixture_document()
        merged['pages'][0]['tables'][0]['rows'][1][1] = None
        merged['pages'][0]['tables'][0]['row_cells'][1][1] = None
        payloads = [p for p, _ in sc.table_specs(merged) if p['table']['page'] == 1]
        self.assertGreater(len(payloads), 1)
        first = next(p for p in payloads if 1 in p['table']['row_indices'])
        self.assertIsNone(first['table']['rows'][0][1])
        self.assertIsNone(first['table']['row_cells'][0][1])

    def test_header_identity_does_not_conflate_zero_and_false(self):
        table = self.doc['pages'][0]['tables'][0]
        table['header']['names'] = ['Parameter', 0, 'Max (V)']
        table['rows'][0] = ['Parameter', False, 'Max (V)']
        self.assertFalse(sc.usable_header(table))
        first = next(p for p, _ in sc.table_specs(self.doc) if p['table']['page'] == 1)
        self.assertEqual(first['header_status'], 'unknown')
        self.assertIs(first['table']['rows'][0][1], False)
        self.assertIn(0, first['table']['row_indices'])
        table['rows'][0][1] = 0
        other = self.doc['pages'][1]['tables'][0]
        other['header']['names'] = other['rows'][0] = ['Parameter', False, 'Max (V)']
        self.assertTrue(all(not p['continuation_candidates'] for p, _ in sc.table_specs(self.doc)))

    def test_external_header_is_repeated_and_anchor_resolves(self):
        table = self.doc['pages'][0]['tables'][0]
        table['header']['external'] = True
        table['header']['names'] = ['EXTERNAL PARAMETER', 'Unit V', 'Value']
        self.save(); eb.build_index(self.root)
        units = [u for u in self.units() if u['kind'] == 'table' and u['locator']['page'] == 1]
        self.assertEqual(sorted(i for u in units for i in u['locator']['row_indices']), list(range(23)))
        self.assertTrue(all('EXTERNAL PARAMETER' in u['text'] for u in units))
        self.assertTrue(all(any(s['role'] == 'header' for s in eb.resolve(self.root, u['chunk_id'])['supports']) for u in units))

    def test_native_pdf_rotation_and_scanned_page_report_real_capabilities(self):
        import pymupdf as fitz
        path = self.base / 'native.pdf'
        with fitz.open() as pdf:
            page = pdf.new_page(width=600, height=800)
            for x in [40, 220, 400, 560]: page.draw_line((x, 100), (x, 180))
            for y in [100, 140, 180]: page.draw_line((40, y), (560, y))
            for y, row in [(125, ['Parameter', 'Min V', 'Max V']), (165, ['Voltage', '0', '3.6'])]:
                for x, value in zip([50, 230, 410], row): page.insert_text((x, y), value)
            page.insert_text((40, 220), 'Footnote: synthetic 25 degC.')
            page.set_rotation(90)
            scan = pdf.new_page(width=600, height=800)
            pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 10, 10), False); pix.clear_with(255)
            scan.insert_image(fitz.Rect(0, 0, 600, 800), pixmap=pix)
            pdf.save(path)
        source = kb.add(self.root, path, 'test://native-table', kind='datasheet')
        parsed = eb.parse_pdf(self.root, source)
        doc, _ = eb.load_structure(self.root, parsed['structure_record_id'])
        self.assertEqual(doc['pages'][0]['original_rotation'], 90)
        table = doc['pages'][0]['tables'][0]
        self.assertEqual(table['rows'][1], ['Voltage', '0', '3.6'])
        self.assertEqual(table['header']['names'], ['Parameter', 'Min V', 'Max V'])
        self.assertEqual(len(table['row_cells']), 2)
        self.assertTrue(any(w['page'] == 2 and w['code'] == 'OCR_REQUIRED' for w in doc['warnings']))
        self.assertFalse(doc['pages'][1]['blocks'])
        self.assertTrue(doc['pages'][1]['preview_record_id'])
        eb.build_index(self.root)
        result = eb.search(self.root, 'Voltage', filters={'kind': 'table'})['results']
        self.assertTrue(result)
        self.assertEqual(result[0]['table_evidence']['table']['rows'], [['Voltage', '0', '3.6']])


if __name__ == '__main__': unittest.main()
