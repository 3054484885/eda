"""Reference lead contacts are geometric candidates, never network assertions."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
sys.path.insert(0, str(ROOT / 'tests'))
import evidence_base as eb
import reference_lead_contacts as contacts
import reference_symbols_v2 as symbols_v2
import test_reference_symbols as geometry_fixture


class ContactGeometryTests(unittest.TestCase):
    def reports(self, branch_bbox=(17, 35, 18, 45), *, withheld=False):
        lines, items = geometry_fixture.SymbolGeometryTests().sample()
        lines.append(dict(id='branch', axis='vertical', pdf_bbox=list(branch_bbox)))
        identity = {line['id']: f's{index}' for index, line in enumerate(lines)}
        for line in lines:
            line['id'] = identity[line['id']]
        symbol_report = symbols_v2.discover(lines, items)
        symbol_report.update(stroke_record_id='d' * 64, ocr_record_id='e' * 64,
            source_record_id='a' * 64, source_sha256='b' * 64, page=1, bbox=[0, 0, 120, 100],
            implementation=dict(provider_sha256='f' * 64,
                source_consumer=dict(ocr_provider_sha256='1' * 64)))
        if withheld:
            symbol_report['frames'][0]['screen_state'] = 'withheld'
            symbol_report['frames'][0]['screen_reasons'] = ['test-withheld']
        stroke_report = dict(source_record_id='a' * 64, source_sha256='b' * 64, page=1,
            bbox=[0, 0, 120, 100], render=dict(scale=2),
            implementation=dict(provider_sha256='2' * 64),
            strokes=[dict(id=s['id'], axis=s['axis'], pdf_bbox=list(s['pdf_bbox'])) for s in lines],
            contacts=[dict(stroke_ids=[identity['a'], identity['branch']], electrical_connection='unknown'),
                      dict(stroke_ids=[identity['a'], identity['l']], electrical_connection='unknown'),
                      dict(stroke_ids=[identity['z'], identity['branch']], electrical_connection='unknown')])
        return stroke_report, symbol_report

    def test_interior_intersection_is_retained_as_unknown(self):
        stroke, symbol = self.reports()
        report = contacts.discover(stroke, symbol)
        frame = next(f for f in report['frames'] if f['screen_state'] == 'circuit-shape-candidate')
        lead = next(l for l in frame['leads'] if l['side'] == 'left')
        self.assertEqual(lead['contact_search_state'], 'bbox-contact-candidates-found')
        self.assertEqual(len(lead['contacts']), 1)  # The frame border contact is filtered.
        self.assertEqual(lead['contacts'][0]['partner_stroke_id'], 's7')
        self.assertEqual(lead['contacts'][0]['geometry_kind'], 'interior-crossing-proximity')
        self.assertEqual(lead['contacts'][0]['junction_marker_state'], 'not-assessed')
        self.assertEqual(lead['contacts'][0]['electrical_connection'], 'unknown')
        eb.configuration_validator(contacts.SCHEMA).validate(report)

    def test_endpoint_tap_and_centerline_ambiguity_are_distinct(self):
        stroke, symbol = self.reports(branch_bbox=(10, 35, 11, 45))
        lead = next(l for f in contacts.discover(stroke, symbol)['frames'] for l in f['leads']
                    if l['side'] == 'left')
        self.assertEqual(lead['contacts'][0]['geometry_kind'], 'endpoint-interior-proximity')
        stroke, symbol = self.reports(branch_bbox=(109.5, 35, 112.5, 45))
        lead = next(l for f in contacts.discover(stroke, symbol)['frames'] for l in f['leads']
                    if l['side'] == 'right')
        self.assertEqual(lead['contacts'][0]['geometry_kind'], 'bbox-overlap-centerlines-unresolved')
        self.assertIsNone(lead['contacts'][0]['point_pdf'])

    def test_withheld_frames_stay_withheld_and_unseen_gaps_are_not_open_circuits(self):
        stroke, symbol = self.reports(withheld=True)
        report = contacts.discover(stroke, symbol)
        frame = next(f for f in report['frames'] if f['id'] == 'frame0')
        self.assertEqual(frame['screen_state'], 'withheld')
        self.assertEqual(frame['screen_reasons'], ['test-withheld'])
        stroke['contacts'] = []
        report = contacts.discover(stroke, symbol)
        lead = next(l for f in report['frames'] for l in f['leads'] if l['side'] == 'left')
        self.assertEqual(lead['contact_search_state'], 'no-bbox-overlap-observed')
        self.assertEqual(report['topology'], 'not-extracted')

    def test_mismatched_source_and_dangling_stroke_are_rejected(self):
        stroke, symbol = self.reports()
        symbol['source_record_id'] = '9' * 64
        with self.assertRaisesRegex(ValueError, 'source page mismatch'):
            contacts.discover(stroke, symbol)
        stroke, symbol = self.reports()
        stroke['contacts'][0]['stroke_ids'][1] = 'missing'
        with self.assertRaisesRegex(ValueError, 'unknown source stroke'):
            contacts.discover(stroke, symbol)

    def test_output_is_stable_under_input_order(self):
        stroke, symbol = self.reports()
        expected = contacts.discover(stroke, symbol)
        reversed_stroke = deepcopy(stroke)
        reversed_stroke['strokes'].reverse()
        reversed_stroke['contacts'].reverse()
        reversed_symbol = deepcopy(symbol)
        reversed_symbol['frames'].reverse()
        self.assertEqual(contacts.discover(reversed_stroke, reversed_symbol), expected)


class ContactStoreTests(unittest.TestCase):
    item = geometry_fixture.SymbolStoreTests.item
    store = geometry_fixture.SymbolStoreTests.store
    setUp = geometry_fixture.SymbolStoreTests.setUp

    def test_archive_restore_and_forged_replay_rejection(self):
        record_id = contacts.derive(self.root, self.stroke_id, self.ocr_id)['record_id']
        expected = contacts.resolve(self.root, record_id)
        self.assertEqual(expected['kind'], contacts.ROLE)
        self.assertEqual(expected['topology'], 'not-extracted')
        self.assertEqual(expected['design_use'], 'not-authorized')
        eb.backup(self.root, self.folder / 'lead-contacts.zip')
        restored = self.folder / 'restored-lead-contacts'
        eb.restore(self.folder / 'lead-contacts.zip', restored)
        self.assertEqual(contacts.resolve(restored, record_id), expected)
        forged = deepcopy(expected)
        forged['topology'] = 'extracted'
        forged_id = eb.save_artifact(self.root, forged, 'test://forged-lead-contacts',
            'pipeline-run', self.stroke_id,
            metadata={'role': contacts.ROLE, 'dependency_record_ids': [self.ocr_id]})
        with self.assertRaisesRegex(ValueError, 'replay differs'):
            contacts.resolve(self.root, forged_id)


if __name__ == '__main__':
    unittest.main()
