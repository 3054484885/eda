"""Immutable model evidence associations; labels are synthetic developer inputs."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from jsonschema import ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import kb
import spice_model_evidence as me
from test_module_evidence import create_fixture


def create_model_fixture(folder):
    fixture = create_fixture(folder)
    model = folder/'model.lib'
    model.write_bytes(b'* Part TEST-POWER\n* Revision 1.0\n* Simulator ngspice\n* Analysis op/tran\n'
                      b'* Datasheet A\n.SUBCKT TEST VIN\nR1 VIN 0 1k\n.ENDS TEST\n')
    fixture['model_id'] = kb.add(fixture['root'], model, 'synthetic://r16/model', kind='pipeline-run',
                                  license='test-model-only')
    fixture['model_path'] = model
    claims = [{'field': field, 'value': value, 'line_start': i, 'line_end': i, 'quote': quote}
              for i, (field, value, quote) in enumerate([
                  ('part', 'TEST-POWER', '* Part TEST-POWER'), ('revision', '1.0', '* Revision 1.0'),
                  ('simulator', 'ngspice', '* Simulator ngspice'), ('analysis', 'op/tran', '* Analysis op/tran'),
                  ('datasheet_revision', 'A', '* Datasheet A')], 1)]
    fixture['model_plan'] = dict(schema_version=1, kind='spice-model-evidence-plan', binding_id='r16-synthetic',
        model_record_id=fixture['model_id'], encoding='utf-8', subcircuit='TEST',
        device=dict(manufacturer='Synthetic', mpn='TEST-POWER', package='QFN-4', document_revision='A'),
        model_claims=claims,
        ports=[dict(model_port='VIN', datasheet_field=dict(field_record_id=fixture['field_id'], field_index=1),
                    reason='Explicit synthetic caller mapping')],
        operating_fields=[dict(field_record_id=fixture['field_id'], field_index=0)])
    return fixture


class ModelEvidenceTests(unittest.TestCase):
    def setUp(self):
        (ROOT/'.runtime').mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.fixture = create_model_fixture(self.folder)
        self.root = self.fixture['root']
        self.plan = self.fixture['model_plan']

    def build(self, plan=None, **options):
        return me.build_packet(self.root, eb.encode(self.plan if plan is None else plan), **options)

    def archive(self):
        path = self.folder/'model-plan.json'
        path.write_bytes(eb.encode(self.plan))
        return me.import_packet(self.root, path)

    def test_traceability_keeps_physical_identity_conditions_and_unverified_mapping(self):
        packet = self.build()
        self.assertEqual(packet['summary']['association'], 'traceable-candidate')
        self.assertEqual(packet['ports'][0]['binding']['field_unit']['field']['entity']['pin'], '01')
        self.assertEqual(packet['ports'][0]['correspondence'], 'caller-declared-unverified')
        field = packet['operating_fields'][0]['field_unit']['field']
        self.assertEqual(field['category'], 'recommended')
        self.assertEqual(field['conditions'], {'temperature': '25 degC'})
        self.assertEqual(packet['summary']['execution'], 'not-run')
        self.assertEqual(packet['summary']['engineering'], 'unverified')
        self.assertEqual({d['license'] for d in packet['dependencies']}, {'test-model-only', 'test-datasheet-only'})
        packet['ports'].clear()
        self.assertEqual(len(self.build()['ports']), 1)

    def test_unknown_port_is_not_nc_and_exact_full_coverage_is_required(self):
        self.plan['ports'][0]['datasheet_field'] = None
        packet = self.build()
        self.assertEqual(packet['ports'][0]['correspondence'], 'unknown')
        self.assertIn('model-port-pin-unknown', {i['code'] for i in packet['issues']})
        for entries in ([], self.plan['ports']*2, [dict(self.plan['ports'][0], model_port='vin')]):
            with self.subTest(entries=entries), self.assertRaises((ValueError, ValidationError)):
                self.build(dict(self.plan, ports=entries))

    def test_model_family_and_datasheet_revision_do_not_imply_exact_applicability(self):
        self.plan['device']['mpn'] = 'TEST-POWER-OTHER'
        self.plan['device']['document_revision'] = 'B'
        packet = self.build()
        codes = {i['code'] for i in packet['issues']}
        self.assertTrue({'model-part-not-exact-target-mpn', 'model-datasheet-revision-differs',
                         'datasheet-identity-unresolved'} <= codes)
        self.assertEqual(packet['summary']['simulator_compatibility'], 'unknown')

    def test_source_quote_and_line_binding_and_missing_claims(self):
        for mutation in ('quote', 'value', 'line_start', 'line_end'):
            plan = copy.deepcopy(self.plan)
            plan['model_claims'][0][mutation] = 'forged' if mutation in ('quote', 'value') else 99
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                self.build(plan)
        self.plan['model_claims'] = []
        codes = {i['code'] for i in self.build()['issues']}
        self.assertTrue({'model-part-unknown', 'model-claim-unknown'} <= codes)

    def test_duplicate_claim_field_and_operating_reference_refused(self):
        plan = copy.deepcopy(self.plan)
        plan['model_claims'].append(plan['model_claims'][0])
        with self.assertRaisesRegex(ValueError, 'Duplicate model claim'):
            self.build(plan)
        plan = copy.deepcopy(self.plan)
        plan['operating_fields'] *= 2
        with self.assertRaisesRegex(ValueError, 'Duplicate operating'):
            self.build(plan)

    def test_wrong_field_role_nc_unknown_and_out_of_range_are_not_valid_pin_mapping(self):
        for index in (0, 3, 99):
            self.plan['ports'][0]['datasheet_field']['field_index'] = index
            with self.subTest(index=index), self.assertRaises(ValueError):
                self.build()
        self.plan['ports'][0]['datasheet_field']['field_index'] = 1
        self.plan['operating_fields'][0]['field_index'] = 2
        packet = self.build()
        self.assertIn('datasheet-field-not-known', {i['code'] for i in packet['issues']})
        self.assertIsNone(packet['operating_fields'][0]['field_unit']['field']['value'])

    def test_boolean_index_duplicate_json_and_unsafe_numbers_refused(self):
        plan = copy.deepcopy(self.plan)
        plan['ports'][0]['datasheet_field']['field_index'] = True
        with self.assertRaises((ValueError, ValidationError)):
            self.build(plan)
        for raw in (b'{"schema_version":1,"schema_version":1}', b'{"x":9007199254740993}', b'{"x":NaN}'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                me.build_packet(self.root, raw)

    def test_model_body_unreferenced_port_remains_review_not_absent_or_nc(self):
        raw = self.fixture['model_path'].read_bytes().replace(b'.SUBCKT TEST VIN', b'.SUBCKT TEST VIN UNUSED')
        self.fixture['model_path'].write_bytes(raw)
        self.plan['model_record_id'] = kb.add(self.root, self.fixture['model_path'], 'synthetic://r16/extra',
                                               kind='pipeline-run', license='test-model-only')
        self.plan['ports'].append(dict(model_port='UNUSED', datasheet_field=None, reason='Unknown model interface'))
        packet = self.build()
        self.assertIn('model-port-lexically-unreferenced', {i['code'] for i in packet['issues']})
        self.assertIsNone(packet['ports'][1]['binding'])

    def test_evaluation_model_and_field_ancestry_are_excluded(self):
        excluded = kb.add(self.root, self.fixture['model_path'], 'synthetic://r16/evaluation',
                          kind='evaluation-report')
        child = kb.add(self.root, self.fixture['model_path'], 'synthetic://r16/evaluation-child',
                       kind='pipeline-run', derived_from=excluded)
        self.plan['model_record_id'] = child
        with self.assertRaisesRegex(ValueError, 'evaluation-excluded'):
            self.build()

    def test_archive_reconstruction_history_and_licenses(self):
        archived = self.archive()
        packet_id = archived['packet_record_id']
        first = me.resolve_packet(self.root, packet_id)
        self.assertTrue(first['provenance']['dependencies_active'])
        record, _ = eb.load_record(self.root, packet_id)
        self.assertEqual(record['status'], 'unverified')
        self.fixture['model_path'].write_bytes(self.fixture['model_path'].read_bytes()+b'* new revision\n')
        kb.add(self.root, self.fixture['model_path'], 'synthetic://r16/model', kind='pipeline-run')
        with self.assertRaisesRegex(ValueError, 'superseded'):
            me.resolve_packet(self.root, packet_id)
        historical = me.resolve_packet(self.root, packet_id, require_active=False)
        self.assertFalse(historical['provenance']['dependencies_active'])
        self.assertTrue(historical['provenance']['historical_access'])
        self.assertEqual(historical['packet'], first['packet'])

    def test_immutable_forged_packet_cannot_self_certify(self):
        archived = self.archive()
        original = me.resolve_packet(self.root, archived['packet_record_id'])['packet']
        original['summary']['engineering'] = 'validated'
        file = self.folder/'forged.json'
        file.write_bytes(eb.encode(original))
        forged = kb.add(self.root, file, 'synthetic://r16/forged', kind='pipeline-run',
                        derived_from=archived['plan_record_id'], license=me.COMPOSITE_LICENSE,
                        metadata={'role':'spice-model-evidence-packet-v1'})
        with self.assertRaisesRegex(ValueError, 'authoritative reconstruction'):
            me.resolve_packet(self.root, forged)

    def test_rejected_model_stays_rejected_and_is_never_executed(self):
        file = self.fixture['model_path']
        file.write_bytes(file.read_bytes().replace(b'.ENDS TEST', b'.include secret-file\n.ENDS TEST'))
        self.plan['model_record_id'] = kb.add(self.root, file, 'synthetic://r16/unsafe', kind='pipeline-run')
        packet = self.build()
        self.assertEqual(packet['summary']['association'], 'rejected')
        self.assertEqual(packet['summary']['execution'], 'not-run')

    def test_duplicate_physical_pin_mapping_is_explicit_review(self):
        file = self.fixture['model_path']
        file.write_bytes(file.read_bytes().replace(b'.SUBCKT TEST VIN', b'.SUBCKT TEST VIN EXTRA'))
        self.plan['model_record_id'] = kb.add(self.root, file, 'synthetic://r16/duplicate-pin', kind='pipeline-run')
        self.plan['ports'].append(dict(self.plan['ports'][0], model_port='EXTRA'))
        packet = self.build()
        self.assertIn('multiple-model-ports-same-physical-pin', {i['code'] for i in packet['issues']})
        self.assertEqual(packet['summary']['association'], 'requires-review')

    def test_cumulative_input_and_output_budgets_reject_before_full_packet(self):
        with patch.object(me, 'MAX_ASSERTION_INPUTS', 1), self.assertRaisesRegex(ValueError, 'Cumulative assertion input'):
            self.build()
        real_encode = eb.encode
        with patch.object(eb, 'encode', side_effect=lambda value: b'x' * (me.MAX_PACKET + 1)
                          if isinstance(value, dict) and 'chunk_id' in value else real_encode(value)):
            with self.assertRaisesRegex(ValueError, 'Cumulative field unit'):
                self.build()


if __name__ == '__main__':
    unittest.main()
