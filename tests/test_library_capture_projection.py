"""Full trace replay, explicit subpart scope, ambiguity and source-bound consumption."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from jsonschema import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import library_capture_projection as projection
from library_capture_payload import library_summary
from verify_jlceda_tree_roundtrip import archive_roundtrip
import test_jlceda_library as capture_fixture
import test_library_source_correspondence as source_fixture


def rehash_capture(report):
    value = report['invocation']['value']
    report['invocation']['result']['stdout'] = json.dumps(dict(ok=True, value=value))
    report['summary'] = library_summary(value, report['request'])


def fixture():
    report = capture_fixture.fixture()
    reads = report['invocation']['value']['reads']
    reads[4]['value']['pins'] = [dict(pinId='a1', pinNumber='1', x=0, y=0, rotation=0),
                                dict(pinId='a2', pinNumber='2', x=10, y=0, rotation=0)]
    reads[5]['value']['pins'] = [dict(pinId='b3', pinNumber='3', x=0, y=0, rotation=0)]
    reads[7]['value']['pads'] = [dict(padId='pad' + n, padNumber=n, x=int(n), y=0, rotation=0)
                                for n in ('1', '2', '3')]
    rehash_capture(report)
    request = dict(schema_version=1, subpart='A', capture_method='synthetic-fixture',
                   expected_identity=dict(manufacturer='Synthetic', mpn='TEST-MODULE', package='HSOP'))
    return report, request


class CaptureProjectionTests(unittest.TestCase):
    def setUp(self):
        self.report, self.request = fixture()

    def project(self):
        return projection.project(self.report, self.request)

    def test_cross_library_and_selected_subpart_not_flattened(self):
        result = self.project()
        self.assertEqual(result['state'], 'projected-candidate')
        self.assertEqual(result['capture_report'], self.report)
        self.assertEqual(result['capture_report_sha256'], projection.lpc.canonical_hash(self.report))
        self.assertEqual([p['selected'] for p in result['subparts']], [True, False])
        assets = result['normalized_assets']
        self.assertEqual(assets['symbol']['pins'], [dict(number='1'), dict(number='2')])
        self.assertEqual(assets['footprint']['pads'], [dict(number=n) for n in ('1', '2', '3')])
        self.assertEqual([assets[k]['identity']['library_uuid'] for k in ('device', 'symbol', 'footprint')],
                         ['device-lib', 'symbol-lib', 'footprint-lib'])
        self.assertIsNone(assets['capture']['captured_at'])
        self.assertEqual(result['capture_validation']['summary']['symbol_coordinate_unit'], '10-mil')
        self.assertEqual(result['capture_validation']['summary']['footprint_coordinate_unit'], 'mil')
        self.assertEqual(result['producer_assurance'], 'caller-declared-not-authenticated')
        self.assertEqual(projection.validate_projection(result), result)
        self.report['request']['session'] = 'changed-after-build'
        self.request['expected_identity']['mpn'] = 'changed'
        self.assertNotEqual(result['capture_report'], self.report)
        self.assertEqual(result['request']['expected_identity']['mpn'], 'TEST-MODULE')

    def test_multipart_requires_selection_and_wrong_part_rejected(self):
        self.request['subpart'] = None
        result = self.project()
        self.assertEqual(result['state'], 'selection-required')
        self.assertIsNone(result['normalized_assets'])
        self.assertFalse(any(p['selected'] for p in result['subparts']))
        self.assertEqual(len(result['subparts'][0]['pins']), 2)
        self.request['subpart'] = 'MISSING'
        with self.assertRaisesRegex(ValueError, 'not in the verified inventory'):
            self.project()

    def test_empty_part_names_mean_default_geometry_not_no_pins(self):
        reads = self.report['invocation']['value']['reads']
        for i in (2, 8):
            reads[i]['value']['subPartNames'] = []
        del reads[5]
        reads[4]['args'] = reads[4]['args'][:2]
        reads[4]['value'].pop('subPartName')
        rehash_capture(self.report)
        self.request['subpart'] = None
        result = self.project()
        self.assertEqual(result['state'], 'projected-candidate')
        self.assertIsNone(result['subparts'][0]['subpart'])
        self.assertTrue(result['subparts'][0]['selected'])
        self.assertEqual(len(result['normalized_assets']['symbol']['pins']), 2)

    def test_empty_geometry_withholds_assets_and_preserves_raw(self):
        for index, key in ((4, 'pins'), (7, 'pads')):
            report, request = fixture()
            report['invocation']['value']['reads'][index]['value'][key] = []
            rehash_capture(report)
            result = projection.project(report, request)
            self.assertEqual(result['state'], 'empty-inventory')
            self.assertIsNone(result['normalized_assets'])
            self.assertEqual(result['capture_report'], report)

    def test_withheld_empty_complex_duplicate_and_crosspart_numbers_preserved(self):
        reads = self.report['invocation']['value']['reads']
        numbers = ['1', '2', '2', '', '3-4', ' 5', '6']
        reads[4]['value']['pins'] = [dict(pinId=str(i), pinNumber=n, x=i, y=0, rotation=0)
                                    for i, n in enumerate(numbers)]
        reads[5]['value']['pins'][0]['pinNumber'] = '6'
        reads[7]['value']['pads'].append(dict(padId='dup', padNumber='2', x=0, y=0, rotation=0))
        rehash_capture(self.report)
        result = self.project()
        rows = result['subparts'][0]['pins']
        self.assertEqual([r['raw_number'] for r in rows], numbers)
        self.assertEqual([r['normalized_number'] for r in rows], ['1', None, None, None, None, None, None])
        self.assertIn('shared-number-across-subparts', rows[-1]['reasons'])
        self.assertIn('duplicate-number-within-geometry', rows[1]['reasons'])
        self.assertIn('empty-number', rows[3]['reasons'])
        self.assertIn('unsupported-single-pin-number', rows[4]['reasons'])
        self.assertEqual(result['normalized_assets']['footprint']['pads'][1]['number'], None)
        self.assertEqual(rows[-1]['item_index'], 6)
        self.assertEqual(result['subparts'][0]['trace_index'], 4)

    def test_failed_partial_capture_cannot_be_projected(self):
        for remove_operation in ('footprint', 'footprint-geometry', 'symbol-geometry'):
            report, request = fixture()
            value = report['invocation']['value']
            value['reads'] = [r for r in value['reads'] if r['operation'] != remove_operation]
            report['invocation']['result']['stdout'] = json.dumps(dict(ok=True, value=value))
            # A forged successful capture must fail, rather than project partial geometry.
            with self.assertRaises(ValueError):
                projection.project(report, request)
            report.update(state='incomplete', summary=None, error='missing-geometry')
            result = projection.project(report, request)
            self.assertEqual(result['state'], 'capture-incomplete')
            self.assertIsNone(result['normalized_assets'])
            self.assertEqual(result['subparts'], [])
            self.assertEqual(result['capture_report'], report)

    def test_replay_rejects_rehashed_forged_projection_and_free_input(self):
        original = self.project()
        for mutation in (
            lambda v: v['normalized_assets']['symbol']['pins'].append(dict(number='999')),
            lambda v: v['subparts'][1]['pins'].clear(),
            lambda v: v['shortages'].clear(),
            lambda v: v.update(design_use='authorized'),
            lambda v: v['request'].update(datasheet_pins=[]),
            lambda v: v.update(capture_report_sha256='a' * 64),
        ):
            altered = deepcopy(original)
            mutation(altered)
            if altered['normalized_assets'] is not None:
                for k in ('device', 'symbol', 'footprint'):
                    altered['normalized_assets']['capture']['response_sha256'][k] = projection.lpc.canonical_hash(altered['normalized_assets'][k])
            with self.assertRaises((ValueError, ValidationError)):
                projection.validate_projection(altered)

    def test_cli_strict_input_and_exclusive_external_output(self):
        with tempfile.TemporaryDirectory(dir=projection.ROOT / '.runtime') as folder:
            base = Path(folder)
            report_path, request_path = base / 'capture.json', base / 'request.json'
            report_path.write_bytes(eb.encode(self.report))
            request_path.write_bytes(eb.encode(self.request))
            output = base / 'exchange/diagnostic.json'
            cmd = [sys.executable, str(projection.ROOT/'scripts/library_capture_projection.py'),
                   '--report', str(report_path), '--request', str(request_path), '--out', str(output)]
            run = subprocess.run(cmd, capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertEqual(eb.read_json(output), self.project())
            before = output.read_bytes()
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)
            self.assertEqual(output.read_bytes(), before)
            with self.assertRaises(ValueError):
                projection.export(report_path, request_path, base/'knowledge/untracked.json')
            self.assertFalse((base/'knowledge').exists())
            request_path.write_text('{"schema_version":1,"schema_version":1}', encoding='utf-8')
            with self.assertRaises(ValueError):
                projection.export(report_path, request_path, base/'invalid/no.json')
            self.assertFalse((base/'invalid').exists())

    def test_projection_archive_restore_preserves_bytes_and_is_not_searchable(self):
        with tempfile.TemporaryDirectory(dir=projection.ROOT / '.runtime') as folder:
            base = Path(folder)
            path = base/'projection.json'
            path.write_bytes(eb.encode(self.project()))
            summary = archive_roundtrip(path, base/'roundtrip', projection.validate_projection,
                                        projection.SCHEMA, 'library-projection')
            self.assertTrue(summary['source_bytes_equal'])
            self.assertTrue(summary['state_preserved'])
            self.assertEqual(summary['search_units'], 0)
            self.assertTrue(summary['original_doctor_ok'])
            self.assertTrue(summary['restored_doctor_ok'])


class CaptureSourceIntegrationTests(unittest.TestCase):
    def setUp(self):
        fixture_source = source_fixture.LibrarySourceCorrespondenceTests()
        fixture_source.setUp()
        self.addCleanup(fixture_source.doCleanups)
        self.f = fixture_source
        self.report, self.request = fixture()

    def compare(self):
        value = projection.project(self.report, self.request)
        return projection.compare_source(self.f.root, self.f.proposal, value)

    def test_replayed_source_anchors_and_all_unknowns_survive(self):
        result = self.compare()
        self.assertEqual(result['state'], 'compared-candidate')
        source = result['source_comparison']
        self.assertEqual(source['identity_state'], 'exact')
        self.assertEqual(source['source_identity']['document_revision'], 'A')
        self.assertEqual(source['source_assertions']['fields'][0]['evidence']['page'], 1)
        self.assertEqual(source['selected_rows'][-1]['state'], 'unresolved-identifier')
        self.assertEqual(source['comparison']['number_equivalent_candidates'],
                         [dict(number=n, state='number-equivalent-candidate') for n in ('1', '2')])
        self.assertEqual(result['selection_scope'], 'selected-subpart-vs-full-returned-footprint')
        self.assertEqual(source['comparison']['number_completeness'], 'not-proven')
        self.assertEqual(result['design_use'], 'not-authorized')

    def test_unknown_identity_and_cross_subpart_duplicates_cannot_propose(self):
        self.request['expected_identity']['mpn'] = None
        self.assertEqual(self.compare()['source_comparison']['comparison']['number_equivalent_candidates'], [])
        self.request['expected_identity']['mpn'] = 'TEST-MODULE'
        self.report['invocation']['value']['reads'][5]['value']['pins'][0]['pinNumber'] = '1'
        rehash_capture(self.report)
        result = self.compare()
        numbers = result['source_comparison']['comparison']['number_equivalent_candidates']
        self.assertEqual(numbers, [dict(number='2', state='number-equivalent-candidate')])
        self.assertIn('symbol-shared-number-across-subparts', result['shortages'])

    def test_missing_selection_never_calls_source_comparison(self):
        self.request['subpart'] = None
        result = self.compare()
        self.assertEqual(result['state'], 'withheld')
        self.assertIsNone(result['source_comparison'])
        self.assertEqual(result['source_binding'], 'not-run')

    def test_cli_to_source_and_restore_recompute_equal(self):
        report_path, request_path = self.f.f.base/'capture.json', self.f.f.base/'request.json'
        report_path.write_bytes(eb.encode(self.report))
        request_path.write_bytes(eb.encode(self.request))
        output = self.f.f.base/'exchange/combined.json'
        result = projection.export(report_path, request_path, output, root=self.f.root, proposal_id=self.f.proposal)
        self.assertEqual(result, self.compare())
        cli_output = self.f.f.base/'exchange/combined-cli.json'
        run = subprocess.run([sys.executable, str(projection.ROOT/'scripts/library_capture_projection.py'),
                              '--report', str(report_path), '--request', str(request_path),
                              '--out', str(cli_output), '--root', str(self.f.root), '--proposal', self.f.proposal],
                             capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(eb.read_json(cli_output), result)
        backup, restored = self.f.f.base/'capture-source.zip', self.f.f.base/'restored-source'
        eb.backup(self.f.root, backup)
        eb.restore(backup, restored)
        self.assertEqual(result, projection.compare_source(restored, self.f.proposal, result['projection']))
        forged = deepcopy(result['projection'])
        forged['normalized_assets']['symbol']['pins'][0]['number'] = '9'
        with self.assertRaisesRegex(ValueError, 'complete current replay'):
            projection.compare_source(self.f.root, self.f.proposal, forged)
        with self.assertRaisesRegex(ValueError, 'outside .*knowledge'):
            projection.export(report_path, request_path, self.f.root/'untracked.json', root=self.f.root,
                              proposal_id=self.f.proposal)
        self.assertFalse((self.f.root/'untracked.json').exists())


if __name__ == '__main__':
    unittest.main()
