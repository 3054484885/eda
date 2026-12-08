"""Real C++ process plus synthetic PDF authority; no model accuracy claims."""
import copy
from decimal import Decimal
import hashlib
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import kb
import module_evidence as me
import range_constraints as rc
from test_module_evidence import create_fixture as base_fixture
from verify_field_semantics import create_case


def kernel_path():
    default = ROOT/'.runtime/range-k1-kernel/build/eda_range_cli.exe'
    return Path(os.environ.get('EDA_RANGE_KERNEL', default))


def create_fixture(folder):
    case = base_fixture(folder)
    fields, _, source = create_case(case['root'], folder)
    minimum = copy.deepcopy(fields['fields'][0])
    minimum.update(field='supply_voltage_minimum', value=0)
    minimum['semantic_binding']['value_column'] = 1
    fields['fields'].append(minimum)
    path = folder/'range-fields.json'; path.write_bytes(eb.encode(fields))
    rid = eb.import_assertions(case['root'], path)['record_id']
    plan = copy.deepcopy(case['plan'])
    plan['links'][0].update(field_record_id=rid, field_index=1)
    upper = copy.deepcopy(plan['links'][0]); upper['field_index'] = 0
    plan['links'].append(upper)
    case['plan_path'].write_bytes(eb.encode(plan))
    packet = me.import_packet(case['root'], case['plan_path'])['packet_record_id']
    request = dict(schema_version=1, kind='range-constraint-plan', check_id='vin-range',
                   packet_record_id=packet, component_id='core',
                   requested=dict(lower=dict(value='1200', unit='mV'), upper=dict(value='3.6', unit='V')),
                   bounds=dict(lower=dict(association_index=0, expected_field='supply_voltage_minimum'),
                               upper=dict(association_index=1, expected_field='supply_voltage_maximum')),
                   conditions={'temperature':'25 degC'})
    case.update(range_plan=request, range_fields=fields, range_source=source)
    return case


class RangeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.kernel = kernel_path()
        if not cls.kernel.is_file():
            raise RuntimeError('Build core/range/build.ps1 before behavioral tests; kernel absent: ' + str(cls.kernel))

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)
        self.fixture = create_fixture(self.folder)
        self.root = self.fixture['root']
        self.plan = self.fixture['range_plan']

    def build(self):
        return rc.build_evaluation(self.root, eb.encode(self.plan), self.kernel)

    def archive(self):
        p = self.folder/'range-plan.json'; p.write_bytes(eb.encode(self.plan))
        return rc.import_evaluation(self.root, p, self.kernel)['record_id']

    def test_real_consumer_closed_boundary_and_units_keeps_sources_and_candidate(self):
        value = self.build()
        self.assertEqual(value['calculation']['response']['status'], 'covered')
        self.assertEqual(value['calculation']['response']['normalized']['requested_lower'], '1.2')
        self.assertEqual(value['qualifications']['upper']['association']['field_unit']['field']['category'], 'recommended')
        self.assertEqual(value['assessment'], 'candidate-unreviewed')
        self.assertEqual(value['engineering_approval'], 'not-evaluated')
        self.assertTrue(value['qualifications']['lower']['eligible'])

    def test_shared_qualification_needs_no_kernel_and_rejects_negative_or_boolean_index(self):
        with patch.object(rc, 'invoke_kernel', side_effect=AssertionError('Qualification must not calculate')):
            value = rc.qualify_evidence(self.root, self.plan['packet_record_id'], self.plan['component_id'],
                                       self.plan['bounds'], self.plan['conditions'])
        self.assertEqual(value['available']['upper'], dict(value='3.6', unit='V'))
        for bad in (-1, True, len(value['resolved']['packet']['associations'])):
            bounds = copy.deepcopy(self.plan['bounds'])
            bounds['upper']['association_index'] = bad
            with self.assertRaises(Exception):
                rc.qualify_evidence(self.root, self.plan['packet_record_id'], self.plan['component_id'],
                                    bounds, self.plan['conditions'])

    def test_exact_decimal_just_over_boundary_not_rounded(self):
        self.plan['requested']['upper']['value'] = '3.60000000000000000000000000000001'
        self.assertEqual(self.build()['calculation']['response']['status'], 'outside')

    def test_unknown_bound_is_not_infinity_and_known_violation_still_outside(self):
        self.plan['bounds']['lower'] = None
        self.assertEqual(self.build()['calculation']['response']['status'], 'indeterminate')
        self.plan['requested']['upper']['value'] = '4'
        self.assertEqual(self.build()['calculation']['response']['status'], 'outside')

    def test_wrong_condition_and_unspecified_conditions_remove_evidence(self):
        for condition in ({'temperature':'85 degC'}, {}, {'temperature':25}):
            self.plan['conditions'] = condition
            value = self.build()
            self.assertEqual(value['calculation']['response']['status'], 'indeterminate')
            self.assertFalse(value['qualifications']['upper']['eligible'])

    def test_wrong_component_parameter_role_bool_and_duplicate_keys_reject(self):
        original = copy.deepcopy(self.plan)
        for change in [dict(association_index=True), dict(association_index=99), dict(expected_field='output_voltage_maximum')]:
            self.plan = copy.deepcopy(original); self.plan['bounds']['upper'].update(change)
            with self.assertRaises(Exception): self.build()
        self.plan = original; self.plan['component_id'] = 'unlinked'
        with self.assertRaisesRegex(ValueError, 'component mismatch'): self.build()
        with self.assertRaises(Exception): rc.build_evaluation(self.root, b'{"x":1,"x":2}', self.kernel)

    def test_identity_conflict_and_legacy_review_not_eligible(self):
        for mode in ('identity', 'legacy'):
            plan = copy.deepcopy(self.fixture['plan'])
            if mode == 'identity': plan['links'][0]['identity_properties']['package'] = 'MPN'
            else: plan['links'][0]['field_index'] = 0
            p = self.folder/'other-packet.json'; p.write_bytes(eb.encode(plan))
            self.plan['packet_record_id'] = me.import_packet(self.root, p)['packet_record_id']
            self.plan['bounds'] = dict(lower=None, upper=dict(association_index=0, expected_field='supply_maximum'))
            value = self.build()
            self.assertEqual(value['calculation']['response']['status'], 'indeterminate')
            self.assertFalse(value['qualifications']['upper']['eligible'])

    def test_archive_recompute_and_deep_copy(self):
        rid = self.archive()
        value = self.build()
        restored = rc.resolve_evaluation(self.root, rid, self.kernel)['evaluation']
        self.assertEqual(value, restored)
        with eb.verification_scope(self.root):
            value = self.build()
            value['qualifications']['upper']['association']['field_unit']['supports'].clear()
            self.assertTrue(self.build()['qualifications']['upper']['association']['field_unit']['supports'])

    def rebind_fields(self, fields):
        path = self.folder/'modified-fields.json'; path.write_bytes(eb.encode(fields))
        fid = eb.import_assertions(self.root, path)['record_id']
        original = me.resolve_packet(self.root, self.plan['packet_record_id'], require_active=False)['packet']
        plan = copy.deepcopy(self.fixture['plan'])
        plan['links'] = [dict(a['link'], field_record_id=fid) for a in original['associations']]
        p = self.folder/'modified-links.json'; p.write_bytes(eb.encode(plan))
        self.plan['packet_record_id'] = me.import_packet(self.root, p)['packet_record_id']

    def test_rejected_unknown_typical_and_absolute_ratings_never_qualify(self):
        for mode in ('rejected', 'unknown', 'typical', 'absolute-maximum'):
            with self.subTest(mode=mode):
                fields = copy.deepcopy(self.fixture['range_fields'])
                fields['set_id'] = 'qualification-'+mode
                for field in fields['fields']:
                    if mode == 'rejected': field['assessment'] = 'rejected'
                    elif mode == 'unknown':
                        field.update(value_state='unknown', value=None, unit=None, evidence=None,
                                     supporting_evidence=[], semantic_binding=None)
                    else:
                        # Legacy candidates preserve mismatched rating claims without upgrading
                        # them to bound-cell rule-supported evidence.
                        fields['schema_version'] = 2
                        field.pop('semantic_binding')
                        field['category'] = mode
                self.rebind_fields(fields)
                value = self.build()
                self.assertEqual(value['calculation']['response']['status'], 'indeterminate')
                self.assertFalse(value['qualifications']['upper']['eligible'])
                code = 'rejected-field' if mode == 'rejected' else ('value-not-known' if mode == 'unknown' else 'not-recommended-rating')
                self.assertIn(code, value['qualifications']['upper']['reason_codes'])

    def test_different_parameter_families_cannot_form_interval(self):
        fields = copy.deepcopy(self.fixture['range_fields'])
        field = fields['fields'][0]
        field.update(field='output_voltage_maximum', value=3.3)
        field['semantic_binding']['row'] = 2
        field['evidence']['quote'] = 'Output voltage | 1.2 | 3.3 | V'
        self.rebind_fields(fields)
        self.plan['bounds']['upper']['expected_field'] = 'output_voltage_maximum'
        with self.assertRaisesRegex(ValueError, 'parameter families'): self.build()

    def test_forged_result_rehashed_is_rejected(self):
        rid = self.archive()
        record, path = eb.load_record(self.root, rid)
        value = json.loads(path.read_text('utf-8'))
        value['calculation']['response']['normalized']['requested_upper'] = '999'
        path2 = self.folder/'forged.json'; path2.write_bytes(eb.encode(value))
        fake = kb.add(self.root, path2, 'synthetic://forged-result', kind='pipeline-run',
                      derived_from=record['derived_from'], license=me.COMPOSITE_LICENSE, metadata={'role':rc.ROLE})
        with self.assertRaisesRegex(ValueError, 'recomputation'): rc.resolve_evaluation(self.root, fake, self.kernel)

    def test_revision_excludes_dependency_even_when_history_is_explicit(self):
        rid = self.archive()
        record, path = eb.load_record(self.root, self.fixture['range_source'])
        new = self.folder/'new.pdf'; new.write_bytes(path.read_bytes()+b'\n% revision\n')
        kb.add(self.root, new, record['source_uri'], kind='datasheet', metadata=record['metadata'])
        with self.assertRaisesRegex(ValueError, 'superseded'): rc.resolve_evaluation(self.root, rid, self.kernel)
        self.assertFalse(rc.resolve_evaluation(self.root, rid, self.kernel, require_active=False)['provenance']['active'])

    def test_evaluation_ancestor_never_available_via_history(self):
        rid = self.archive()
        record, path = eb.load_record(self.root, rid)
        eid = kb.add(self.root, path, 'synthetic://qrels', kind='retrieval-qrels')
        fake = kb.add(self.root, path, 'synthetic://eval-derived', kind='pipeline-run', derived_from=eid,
                      license=me.COMPOSITE_LICENSE, metadata={'role':rc.ROLE})
        with self.assertRaisesRegex(ValueError, 'Evaluation-excluded'): rc.resolve_evaluation(self.root, fake, self.kernel, require_active=False)

    def test_core_invalid_dimensions_and_reversed_interval(self):
        self.plan['requested']['upper']['unit'] = 'A'
        self.assertEqual(self.build()['calculation']['response']['status'], 'invalid')
        self.plan['requested']['upper'] = dict(value='1', unit='V')
        self.assertEqual(self.build()['calculation']['response']['status'], 'invalid')

    def test_transport_identity_and_exit_status_rejected(self):
        original = rc.invoke_kernel(self.kernel, dict(schema_version=1, request_id='x',
            requested=self.plan['requested'], available=dict(lower=None, upper=None)))['response']
        original['request_id'] = 'forged'
        with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, eb.encode(original), b'')):
            with self.assertRaisesRegex(ValueError, 'identity mismatch'): self.build()

    def test_numerical_oracle_randomized_decimal_not_production_duplicate(self):
        rng = random.Random(12340)
        scales = dict(V=Decimal(1), mV=Decimal('.001'), uV=Decimal('.000001'))
        for _ in range(100):
            numbers = sorted(rng.randint(-10000,10000) for _ in range(4))
            def q(n): return dict(value=str(n), unit=rng.choice(list(scales)))
            requested = dict(lower=q(numbers[1]), upper=q(numbers[2]))
            available = dict(lower=q(numbers[0]), upper=q(numbers[3]))
            lo, hi = [Decimal(requested[k]['value'])*scales[requested[k]['unit']] for k in ('lower','upper')]
            alo, ahi = [Decimal(available[k]['value'])*scales[available[k]['unit']] for k in ('lower','upper')]
            status = 'invalid' if lo>hi or alo>ahi else ('outside' if lo<alo or hi>ahi else 'covered')
            result = rc.invoke_kernel(self.kernel, dict(schema_version=1, request_id='oracle', requested=requested, available=available))
            self.assertEqual(result['response']['status'], status)


if __name__ == '__main__': unittest.main()
