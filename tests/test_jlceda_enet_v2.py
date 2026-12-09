from __future__ import annotations
import copy
import json
from pathlib import Path
import sys
import unittest
import tempfile
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from verify_jlceda_enet_roundtrip import archive_roundtrip
from verify_jlceda_enet_v2 import ROOT
from verify_jlceda_enet_v2 import normalize_source, validate_report, check_depth
from verify_jlceda_enet import normalize_source as normalize_v1
from compare_jlceda_enet_v2 import compare_reports


def fixture():
    return dict(version='2.0.0', components={'a/~': dict(props={'Unique ID': 'a/~'}, pinInfoMap={
        '01': dict(name='VIN', number='01', net=' VIN '),
        '2': dict(name='GND', number='2', net='', props={})})},
        designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})


def normalized(value=None):
    return normalize_source(json.dumps(fixture() if value is None else value))


class ObservedEnetTests(unittest.TestCase):
    def test_v2_archive_restore_preserves_absence_and_exclusion(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'.runtime') as folder:
            report = Path(folder)/'v2.json'
            report.write_text(json.dumps(normalized()), encoding='utf-8')
            result = archive_roundtrip(report, Path(folder)/'restore')
            self.assertTrue(result['source_bytes_equal'])
            self.assertTrue(result['state_preserved'])
            self.assertTrue(result['restored_doctor_ok'])
            self.assertEqual(result['search_units'], 0)

    def test_absence_is_distinct_from_empty_and_nc(self):
        report = normalized()
        validate_report(report)
        pins = report['graph']['components'][0]['pins']
        self.assertEqual((pins[0]['props_state'], pins[0]['props'], pins[0]['props_source_pointer']),
                         ('absent-in-source', None, None))
        self.assertEqual((pins[1]['props_state'], pins[1]['props'], pins[1]['props_source_pointer']),
                         ('object-reported', {}, '/components/a~1~0/pinInfoMap/2/props'))
        self.assertEqual(pins[1]['intentional_nc'], 'unknown')
        self.assertEqual(report['graph']['summary']['pin_props_absent_count'], 1)
        self.assertEqual(normalize_v1(report['source_text'])['state'], 'invalid')

    def test_source_bytes_and_typed_failures(self):
        text = '\ufeff'+json.dumps(fixture(), indent=2).replace('\n', '\r\n')
        self.assertEqual(normalize_source(text)['source_text'], text)
        for key in ('name', 'number', 'net'):
            value = fixture()
            value['components']['a/~']['pinInfoMap']['01'].pop(key)
            self.assertEqual(normalized(value)['state'], 'invalid')
        for props in (None, [], False, ''):
            value = fixture()
            value['components']['a/~']['pinInfoMap']['01']['props'] = props
            self.assertEqual(normalized(value)['state'], 'invalid')

    def test_source_safety(self):
        for source in ('{"version":"2.0.0","x":1,"x":2}', '9007199254740992', '{} ,"x":1', 'NaN'):
            self.assertEqual(normalize_source(source)['error'], 'invalid-json')
        self.assertEqual(normalize_source(' '* (4*1024*1024+1))['error'], 'source-limit')
        value = {}
        for _ in range(47):
            value = {'x': value}
        check_depth(value)
        with self.assertRaises(ValueError):
            check_depth({'x': value})

    def test_tamper_rejected(self):
        changes = [lambda r: r['graph']['components'][0]['pins'][0].update(props={}),
                   lambda r: r['graph']['components'][0]['pins'][0].update(props_state='object-reported'),
                   lambda r: r['graph']['summary'].update(pin_props_absent_count=0),
                   lambda r: r.update(source_sha256='0'*64), lambda r: r.update(schema_version=True)]
        for change in changes:
            r = normalized()
            change(r)
            with self.assertRaises(Exception):
                validate_report(r)

    def test_exact_comparison_does_not_assert_engineering(self):
        a = normalized()
        result = compare_reports(a, a)
        self.assertEqual(result['export_membership'], 'equal')
        self.assertEqual(result['engineering_equivalence'], 'not-proven')
        self.assertEqual(result['export_synchronization'], 'unknown')
        value = fixture()
        value['components']['a/~']['pinInfoMap']['01']['net'] = 'VIN'
        result = compare_reports(a, normalized(value))
        self.assertEqual(result['export_membership'], 'different')
        self.assertEqual(result['pin_differences'][0]['kind'], 'net')

    def test_props_difference_is_not_connectivity_difference(self):
        value = fixture()
        value['components']['a/~']['pinInfoMap']['01']['props'] = {}
        result = compare_reports(normalized(), normalized(value))
        self.assertEqual(result['export_membership'], 'equal')
        self.assertEqual({d['kind'] for d in result['pin_differences']}, {'props_state', 'props'})

    def test_props_boolean_and_number_are_distinct_json_values(self):
        a, b = fixture(), fixture()
        a['components']['a/~']['pinInfoMap']['01']['props'] = {'extension': {'flag': True}}
        b['components']['a/~']['pinInfoMap']['01']['props'] = {'extension': {'flag': 1}}
        result = compare_reports(normalized(a), normalized(b))
        self.assertEqual([d['kind'] for d in result['pin_differences']], ['props'])
        self.assertEqual(result['export_membership'], 'equal')

    def test_no_designator_identity_guess(self):
        value = fixture()
        value['components']['b'] = value['components'].pop('a/~')
        value['components']['b']['props']['Unique ID'] = 'b'
        result = compare_reports(normalized(), normalized(value))
        self.assertEqual(result['shared_component_count'], 0)
        self.assertEqual(result['left_only_components'], ['a/~'])
        self.assertEqual(result['export_membership'], 'different')

    def test_compare_rejects_failed_or_forged_report(self):
        with self.assertRaises(ValueError):
            compare_reports(normalized(), normalize_source(''))
        b = copy.deepcopy(normalized())
        b['graph']['components'][0]['pins'][0]['net'] = 'forged'
        with self.assertRaises(ValueError):
            compare_reports(normalized(), b)


if __name__ == '__main__':
    unittest.main()
