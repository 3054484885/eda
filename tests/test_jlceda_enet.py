from __future__ import annotations
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from verify_jlceda_enet import ROOT, normalize_source, validate_report
from verify_jlceda_enet_roundtrip import archive_roundtrip


def fixture():
    pin = lambda num, net: dict(name='exact', number=num, net=net, props={'Pin Number': num})
    return dict(version='2.0.0', components={
        'a/~': dict(props={'Unique ID': 'a/~', 'Designator': 'U1', 'NO_CONNECT': 'yes'},
                   pinInfoMap={'01': pin('01', ' VIN '), '2': pin('2', '')}),
        '__proto__': dict(props={'Designator': 'U1'}, pinInfoMap={'1': pin('1', 'single')}),
        '\U00010000': dict(props={}, pinInfoMap={}), '\ue000': dict(props={}, pinInfoMap={})},
        designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={}, extension={'x': [1, None]})


class EnetTests(unittest.TestCase):
    def test_exact_identity_membership_and_unicode_order(self):
        text = '\ufeff' + json.dumps(fixture(), ensure_ascii=False, indent=2).replace('\n', '\r\n')
        report = normalize_source(text)
        self.assertEqual(validate_report(report)['state'], 'normalized')
        graph = report['graph']
        self.assertEqual([c['id'] for c in graph['components']], ['__proto__', 'a/~', '\U00010000', '\ue000'])
        pin = graph['components'][1]['pins'][0]
        self.assertEqual(pin['number'], '01')
        self.assertEqual(pin['source_pointer'], '/components/a~1~0/pinInfoMap/01')
        self.assertEqual(graph['summary'], dict(component_count=4, pin_count=3, net_count=2, unconnected_pin_count=1))
        self.assertEqual(graph['components'][1]['pins'][1]['intentional_nc'], 'unknown')
        self.assertIn('extension', graph['uninterpreted_top_level'])
        self.assertEqual(report['source_text'], text)

    def test_classification(self):
        for text, state, error in [('', 'unavailable', 'empty-source'), (' ', 'invalid', 'invalid-json'),
            ('[]', 'unsupported', 'unsupported-profile'), ('{"version":2}', 'unsupported', 'unsupported-profile'),
            ('{"components":[]}', 'unsupported', 'unsupported-profile'),
            ('{"version":"2.0.0","components":[]}', 'invalid', 'invalid-profile-data'),
            ('{} ,"extension":1', 'invalid', 'invalid-json'),
            ('{"x":1,"\\u0078":2}', 'invalid', 'invalid-json'),
            ('{"version":"2.0.0","x":NaN}', 'invalid', 'invalid-json'),
            ('9007199254740992', 'invalid', 'invalid-json')]:
            with self.subTest(text=text):
                report = normalize_source(text)
                self.assertEqual((report['state'], report['error']), (state, error))
                validate_report(report)

    def test_missing_conflicting_fields_rejected(self):
        changes = [lambda v: v.pop('designRule'),
                   lambda v: v['components']['a/~']['props'].update({'Unique ID': 'wrong'}),
                   lambda v: v['components']['a/~']['props'].update({'Designator': 1}),
                   lambda v: v['components']['a/~']['pinInfoMap']['01'].pop('net'),
                   lambda v: v['components']['a/~']['pinInfoMap']['01'].update(number='1'),
                   lambda v: v['components']['a/~']['pinInfoMap']['01']['props'].update({'Pin Number': 1}),
                   lambda v: v.update(extension='\ud800')]
        for change in changes:
            value = fixture()
            change(value)
            self.assertEqual(normalize_source(json.dumps(value))['error'], 'invalid-profile-data')

    def test_tamper_rejected(self):
        original = normalize_source(json.dumps(fixture()))
        changes = [lambda v: v.update(source_sha256='0'*64), lambda v: v.update(limits=['trusted']),
                   lambda v: v['graph']['summary'].update(pin_count=9),
                   lambda v: v['graph']['nets'][0]['pins'][0].update(pin_id='99'),
                   lambda v: v['graph']['components'][0]['pins'][0].update(intentional_nc='yes'),
                   lambda v: v.update(state='unsupported', graph=None, error='unsupported-profile'),
                   lambda v: v.update(schema_version=True)]
        for change in changes:
            report = copy.deepcopy(original)
            change(report)
            with self.assertRaises(Exception):
                validate_report(report)

    def test_optimized_cli_and_restore(self):
        runtime = ROOT / '.runtime'
        runtime.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as folder:
            report_path = Path(folder) / 'report.json'
            report_path.write_text(json.dumps(normalize_source('\ufeff'+json.dumps(fixture()))), encoding='utf-8')
            result = subprocess.run([sys.executable, '-O', str(ROOT/'scripts/verify_jlceda_enet.py'), '--report', str(report_path)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            summary = archive_roundtrip(report_path, Path(folder)/'archive')
            self.assertTrue(summary['source_bytes_equal'])
            self.assertTrue(summary['derivation_preserved'])
            self.assertEqual(summary['search_units'], 0)

if __name__ == '__main__':
    unittest.main()
