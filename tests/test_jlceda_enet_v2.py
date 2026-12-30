from __future__ import annotations
import copy
import json
from pathlib import Path
import subprocess
import sys
import unittest
import tempfile
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from verify_jlceda_enet_roundtrip import archive_roundtrip
from verify_jlceda_enet_v2 import ROOT
from verify_jlceda_enet_v2 import normalize_source, validate_report, check_depth
from verify_jlceda_enet import normalize_source as normalize_v1
from compare_jlceda_enet_v2 import compare_protel2, compare_reports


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


class Protel2EnetComparisonTests(unittest.TestCase):
    PROJECT = 'test-project'
    PROTEL = ('PROTEL NETLIST 2.0\n'
              '[\nDESIGNATOR\nU1\nUnique ID\nuid-1\n*\n]\n'
              '[\nDESIGNATOR\nU2\nUnique ID\nuid-2\n*\n]\n'
              '(\n供电\nU1-01 Pin1\nU2-1 Pin2\n)\n').encode('utf-8')

    def enet(self):
        source = fixture()
        source.update(projectId=self.PROJECT, components={
            'uid-1': dict(props={'Designator': 'U1', 'Unique ID': 'uid-1'}, pinInfoMap={
                '01': dict(name='Power', number='01', net='供电'),
                '1': dict(name='Unreported', number='1', net=''),
            }),
            'uid-2': dict(props={'Designator': 'U2', 'Unique ID': 'uid-2'}, pinInfoMap={
                '1': dict(name='Power', number='1', net='供电'),
            }),
        })
        return json.dumps(source, ensure_ascii=False, separators=(',', ':')).encode('utf-8')

    def test_protel2_named_membership_keeps_literal_pin_numbers_and_empty_enet_scope(self):
        report = compare_protel2(self.PROTEL, self.enet(), self.PROJECT)
        self.assertEqual({k: report[k] for k in ('schema_version', 'kind', 'state', 'scope', 'revision_authority')}, {
            'schema_version': 1, 'kind': 'jlceda-protel2-enet-comparison', 'state': 'candidate-checked',
            'scope': 'emitted-only', 'revision_authority': 'unknown',
        })
        self.assertIs(report['engineering_verified'], False)
        self.assertEqual(report['summary'], {
            'protel_components': 2, 'enet_components': 2, 'protel_named_nets': 1, 'enet_named_nets': 1,
            'protel_named_endpoints': 2,
            'enet_named_endpoints': 2, 'shared_named_endpoints': 2, 'enet_empty_net_endpoints': 1,
        })
        self.assertEqual(report['differences'], {
            'component_identity': {'count': 0, 'samples': []},
            'named_endpoint': {'count': 0, 'samples': []},
        })
        self.assertEqual(report['enet_empty_nets']['count'], 1)
        self.assertEqual(len(report['enet_empty_nets']['samples']), 1)

        changed = self.PROTEL.replace(b'U1-01 Pin1', b'U1-1 Pin1')
        mismatch = compare_protel2(changed, self.enet(), self.PROJECT)
        self.assertEqual(mismatch['state'], 'blocked')
        self.assertEqual(mismatch['summary']['shared_named_endpoints'], 1)
        self.assertEqual(mismatch['differences']['component_identity']['count'], 0)
        self.assertGreater(mismatch['differences']['named_endpoint']['count'], 0)
        self.assertTrue(mismatch['differences']['named_endpoint']['samples'])
        self.assertEqual(mismatch['enet_empty_nets'], report['enet_empty_nets'])

    def test_protel2_accepts_crlf_and_exported_component_separator(self):
        exported = self.PROTEL.replace(b'\n*\n', b'\n\n*\n').replace(b'\n', b'\r\n')
        self.assertEqual(compare_protel2(exported, self.enet(), self.PROJECT)['state'], 'candidate-checked')

    def test_protel2_removes_one_net_separator_space_and_preserves_literal_space(self):
        net = '供电'.encode('utf-8')
        exported = self.PROTEL.replace(net + b'\n', net + b' \n')
        self.assertEqual(compare_protel2(exported, self.enet(), self.PROJECT)['state'], 'candidate-checked')

        spaced_net = exported.replace(net + b' \n', net + b'  \n')
        self.assertEqual(compare_protel2(spaced_net, self.enet(), self.PROJECT)['state'], 'blocked')
        spaced_enet = self.enet().replace(net + b'"', net + b' "')
        self.assertEqual(compare_protel2(spaced_net, spaced_enet, self.PROJECT)['state'], 'candidate-checked')

    def test_protel2_same_designator_does_not_override_different_uid(self):
        changed = self.PROTEL.replace(b'uid-1\n', b'other-uid\n')
        result = compare_protel2(changed, self.enet(), self.PROJECT)
        self.assertEqual(result['state'], 'blocked')
        self.assertEqual(result['summary']['protel_components'], 2)
        self.assertEqual(result['summary']['enet_components'], 2)
        self.assertGreater(result['differences']['component_identity']['count'], 0)
        self.assertTrue(result['differences']['component_identity']['samples'])
        self.assertIs(result['engineering_verified'], False)

    def test_protel2_empty_named_scope_cannot_pass_even_when_identities_agree(self):
        source = json.loads(self.enet())
        for component in source['components'].values():
            for pin in component['pinInfoMap'].values():
                pin['net'] = ''
        protel = self.PROTEL[:self.PROTEL.index(b'(\n')]
        result = compare_protel2(protel, json.dumps(source).encode(), self.PROJECT)
        self.assertEqual(result['state'], 'blocked')
        self.assertEqual(result['summary']['protel_named_endpoints'], 0)
        self.assertEqual(result['summary']['enet_named_endpoints'], 0)
        self.assertEqual(result['enet_empty_nets']['count'], 3)
        self.assertEqual({k: v['count'] for k, v in result['differences'].items()},
                         {'component_identity': 0, 'named_endpoint': 0})

    def test_protel2_refuses_ambiguous_or_truncated_source(self):
        endpoint = b'U1-01 Pin1\n'
        identity = b'DESIGNATOR\nU1\nUnique ID\nuid-1\n'
        for label, raw in (
            ('truncated network', self.PROTEL.removesuffix(b')\n')),
            ('truncated component', self.PROTEL.replace(b'*\n]\n', b'*\n', 1)),
            ('duplicate endpoint', self.PROTEL.replace(endpoint, endpoint * 2)),
            ('endpoint assigned to two networks', self.PROTEL + b'(\nOther\n' + endpoint + b')\n'),
            ('duplicate component field', self.PROTEL.replace(identity, identity + b'Unique ID\nuid-extra\n')),
            ('malformed pin separator', self.PROTEL.replace(endpoint, b'U1--01 Pin1\n')),
            ('missing pin description', self.PROTEL.replace(endpoint, b'U1-01\n')),
            ('control character in description', self.PROTEL.replace(endpoint, b'U1-01 Pin\x001\n')),
            ('unknown designator at endpoint', self.PROTEL.replace(endpoint, b'U3-01 Pin1\n')),
            ('invalid UTF-8', self.PROTEL + b'\xff'),
        ):
            with self.subTest(label=label), self.assertRaises(ValueError):
                compare_protel2(raw, self.enet(), self.PROJECT)

    def test_protel2_enet_requires_exact_project_and_unambiguous_raw_identities(self):
        raw = self.enet()
        for label, enet in (
            ('wrong project', raw.replace(b'test-project', b'other-project')),
            ('duplicate JSON key', raw.replace(b'"number":"01"', b'"number":"01","number":"01"')),
            ('duplicate designator', raw.replace(b'"Designator":"U2"', b'"Designator":"U1"')),
            ('pin number differs from key', raw.replace(b'"number":"01"', b'"number":"1"')),
        ):
            with self.subTest(label=label), self.assertRaises(ValueError):
                compare_protel2(self.PROTEL, enet, self.PROJECT)

    def test_protel2_cli_exit_codes_leave_originals_untouched(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'.runtime') as folder:
            protel_path = Path(folder)/'board.net'
            enet_path = Path(folder)/'board.enet'
            enet = self.enet()
            enet_path.write_bytes(enet)
            command = [sys.executable, '-B', str(ROOT/'scripts/compare_jlceda_enet_v2.py'),
                       '--protel2', str(protel_path), '--enet', str(enet_path), '--expected-project', self.PROJECT]
            for expected_code, raw in ((0, self.PROTEL), (3, self.PROTEL.replace(b'U1-01', b'U1-1')),
                                       (1, self.PROTEL.removesuffix(b')\n'))):
                with self.subTest(expected_code=expected_code):
                    protel_path.write_bytes(raw)
                    result = subprocess.run(command, capture_output=True, timeout=15)
                    self.assertEqual(result.returncode, expected_code, result.stderr)
                    if expected_code in (0, 3):
                        self.assertEqual(json.loads(result.stdout), compare_protel2(raw, enet, self.PROJECT))
                    else:
                        self.assertEqual(result.stdout, b'')
                        self.assertTrue(json.loads(result.stderr)['error'])
                    self.assertEqual(protel_path.read_bytes(), raw)
                    self.assertEqual(enet_path.read_bytes(), enet)
                    self.assertCountEqual(Path(folder).iterdir(), (protel_path, enet_path))


if __name__ == '__main__':
    unittest.main()
