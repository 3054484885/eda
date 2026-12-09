"""Declared corrections and synthetic numeric scenarios, not human or AI accuracy."""
from copy import deepcopy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import component_screen as cs
import evidence_base as eb
import kb
import module_evidence as me
import wish_candidate_store as store
import wish_requirements as wr
from test_component_screen import add_packet
from test_range_constraints import kernel_path
from test_wish_candidates import response, quantity


class WishRequirementsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.root = self.folder/'knowledge'
        self.kernel = kernel_path()
        self.source = '供电1.2到3.3V；四层板；不要并联；峰值3A持续10ms；保持USB位置；成本未知。'
        self.original = response(('供电1.2到3.3V', quantity('output_voltage', 'exact', ['5'])))
        self.original['questions'] = ['成本如何确定？']
        inputs = dict(source='wish.txt', prompt='prompt.txt', stdout='stdout.txt', stderr='stderr.txt', response_schema='schema.json')
        contents = dict(source=self.source.encode(), prompt=b'Untrusted wish input.', stdout=eb.encode(self.original),
                        stderr=b'', response_schema=(ROOT/'knowledge/schemas/wish-candidates-v1.schema.json').read_bytes())
        for name, filename in inputs.items(): (self.folder/filename).write_bytes(contents[name])
        bundle = dict(schema_version=1, kind='wish-run-bundle', run_id='run', wish_id='wish', **inputs,
                      model=dict(identity='synthetic', revision='test', sha256='1'*64),
                      runtime=dict(identity='synthetic', revision='test', sha256='2'*64), settings={},
                      process=dict(state='completed', returncode=0, elapsed_seconds=1), normalization='none')
        p = self.folder/'bundle.json'; p.write_bytes(eb.encode(bundle))
        self.run = store.import_run(self.root, p)
        self.inspection = store.import_inspection(self.root, self.run['run_record_id'], 'candidate', 'original', self.kernel)
        self.inspection_id = self.inspection['inspection_record_id']
        self.corrected = response(('供电1.2到3.3V', quantity('supply_voltage', 'closed-range', ['1.2', '3.3'])))
        self.corrected['claims'][0]['id'] = 'fixed-voltage'
        self.corrected['questions'] = self.original['questions'].copy()
        self.plan = dict(schema_version=1, kind='wish-requirement-review', requirements_id='derived',
                         inspection_record_id=self.inspection_id,
                         inspection_sha256=eb.load_record(self.root, self.inspection_id)[0]['sha256'],
                         reviewer=dict(kind='ai', identity='synthetic-reviewer'),
                         decisions=[dict(claim_id='c0', claim_sha256=eb.identity(self.original['claims'][0]),
                                         action='replace', replacement_claim_ids=['fixed-voltage'])],
                         corrected_response=self.corrected, additional_questions=['工程工况仍待确定'], diagnostic_conditions=[])
        self.plan_path = self.folder/'review.json'

    def import_review(self, plan=None):
        self.plan_path.write_bytes(eb.encode(self.plan if plan is None else plan))
        return wr.import_review(self.root, self.plan_path, self.kernel)['record_id']

    def resolve(self, rid):
        return wr.resolve_requirements(self.root, rid, self.kernel)

    def test_corrected_model_claim_preserves_full_lineage_and_guard(self):
        rid = self.import_review()
        self.assertEqual(rid, self.import_review())
        resolved = self.resolve(rid)
        derived = resolved['derived_requirements']
        self.assertTrue(resolved['provenance']['active'])
        self.assertFalse(derived['engineering_authorized'])
        self.assertEqual(derived['semantic_state'], 'not-evaluated')
        self.assertEqual(derived['reviewer_authentication'], 'caller-declared-unverified')
        self.assertEqual(derived['requirements']['product_intent'], self.source)
        self.assertEqual(derived['requirements']['items'][0]['origin']['text'], self.source)
        self.assertEqual(derived['requirements']['items'][0]['criterion']['kind'], 'unimplemented')
        self.assertEqual(derived['requirements']['items'][1]['origin']['kind'], 'system-assumption')
        self.assertEqual(derived['requirements']['items'][1]['criterion']['parameter'], 'supply_voltage')
        ids = {d['record_id'] for d in derived['dependencies']}
        self.assertTrue(set(self.run['input_record_ids'].values()) <= ids)
        self.assertIn(self.inspection_id, ids)
        self.assertEqual(derived['claim_origins']['fixed-voltage']['original_claim_id'], 'c0')
        old = store.resolve_inspection(self.root, self.inspection_id, self.kernel)['inspection']['result']
        self.assertEqual(old['response']['claims'][0]['assertion']['values'], ['5'])

    def test_old_root_only_consumer_does_not_accept_derived_record(self):
        rid = self.import_review()
        with self.assertRaises(ValueError): cs._requirements(self.root, rid, self.kernel, True)

    def test_single_assignment_conflict_writes_nothing(self):
        self.import_review()
        before = {p.name: p.read_bytes() for p in (self.root/'records').glob('*.json')}
        changed = deepcopy(self.plan); changed['reviewer']['identity'] = 'other'
        with patch.object(kb, '_add', wraps=kb._add) as add:
            with self.assertRaisesRegex(ValueError, 'already assigned'): self.import_review(changed)
        self.assertEqual(add.call_count, 0)
        self.assertEqual(before, {p.name: p.read_bytes() for p in (self.root/'records').glob('*.json')})

    def test_incomplete_decisions_changed_claim_hash_and_inspection_hash_reject_prewrite(self):
        mutations = [lambda p: p.update(decisions=[]),
                     lambda p: p['decisions'][0].update(claim_sha256='0'*64),
                     lambda p: p.update(inspection_sha256='0'*64),
                     lambda p: p['decisions'].append(deepcopy(p['decisions'][0]))]
        for change in mutations:
            plan = deepcopy(self.plan); change(plan)
            with patch.object(kb, '_add', wraps=kb._add) as add:
                with self.assertRaises(ValueError): self.import_review(plan)
                self.assertEqual(add.call_count, 0)

    def test_retained_claim_must_remain_exact(self):
        plan = deepcopy(self.plan)
        plan['decisions'][0].update(action='retain', replacement_claim_ids=['c0'])
        plan['corrected_response'] = deepcopy(self.original)
        rid = self.import_review(plan)
        self.assertEqual(self.resolve(rid)['derived_requirements']['claim_origins']['c0']['kind'], 'retain')
        plan['requirements_id'] = 'forged-retain'
        plan['corrected_response']['claims'][0]['assertion']['values'] = ['3.3']
        with self.assertRaisesRegex(ValueError, 'Retain'): self.import_review(plan)

    def test_replacement_cannot_drop_hijack_or_reassign_existing_claim(self):
        mutations = [lambda p: p['decisions'][0].update(replacement_claim_ids=[]),
                     lambda p: p['decisions'][0].update(replacement_claim_ids=['c0']),
                     lambda p: p['decisions'][0].update(replacement_claim_ids=['absent']),
                     lambda p: p['corrected_response']['claims'].append(deepcopy(p['corrected_response']['claims'][0]))]
        for change in mutations:
            plan = deepcopy(self.plan); change(plan)
            with self.assertRaises(Exception): self.import_review(plan)

    def test_two_original_claims_cannot_share_one_corrected_target(self):
        original = deepcopy(self.original)
        original['claims'].append(dict(id='c1', quote='成本未知', assertion=dict(kind='unresolved', reason='Unknown cost')))
        (self.folder/'stdout.txt').write_bytes(eb.encode(original))
        bundle_path = self.folder/'bundle.json'
        bundle = eb.read_json(bundle_path); bundle['run_id'] = 'two-originals'
        bundle_path.write_bytes(eb.encode(bundle))
        run = store.import_run(self.root, bundle_path)
        inspection = store.import_inspection(self.root, run['run_record_id'], 'two-originals', 'original-two', self.kernel)
        plan = deepcopy(self.plan)
        plan['inspection_record_id'] = inspection['inspection_record_id']
        plan['inspection_sha256'] = eb.load_record(self.root, inspection['inspection_record_id'])[0]['sha256']
        plan['decisions'].append(dict(claim_id='c1', claim_sha256=eb.identity(original['claims'][1]),
                                      action='replace', replacement_claim_ids=['fixed-voltage']))
        with self.assertRaisesRegex(ValueError, 'assigned more than once'): self.import_review(plan)

    def test_split_replace_and_additional_negation_are_preserved(self):
        plan = deepcopy(self.plan)
        split = dict(id='layer-split', quote='四层板', assertion=quantity('pcb_layers', 'exact', ['4'], 'count'))
        plan['corrected_response']['claims'].append(split)
        plan['decisions'][0]['replacement_claim_ids'].append('layer-split')
        extra = dict(id='negation', quote='不要并联', assertion=dict(kind='intent', polarity='forbid', description='不要并联'))
        plan['corrected_response']['claims'].append(extra)
        rid = self.import_review(plan)
        derived = self.resolve(rid)['derived_requirements']
        self.assertEqual(derived['claim_origins']['negation']['kind'], 'additional')
        self.assertEqual(derived['claim_origins']['layer-split']['kind'], 'replace')
        self.assertEqual(derived['requirements']['items'][-1]['criterion']['kind'], 'unimplemented')
        self.assertEqual(derived['corrected_inspection']['response']['claims'][-1]['assertion']['polarity'], 'forbid')

    def test_questions_preserved_and_bad_nested_schema_rejected(self):
        for change in [lambda p: p['corrected_response'].update(questions=[]),
                       lambda p: p['corrected_response']['claims'][0]['assertion'].update(unit='volts'),
                       lambda p: p.update(engineering_authorized=True),
                       lambda p: p.update(schema_version=1.0)]:
            plan = deepcopy(self.plan); change(plan)
            with self.assertRaises(Exception): self.import_review(plan)

    def test_new_quote_absent_or_ambiguous_rejected(self):
        plan = deepcopy(self.plan); plan['corrected_response']['claims'][0]['quote'] = '不存在'
        with self.assertRaisesRegex(ValueError, 'unique'): self.import_review(plan)
        plan['corrected_response']['claims'][0]['quote'] = '；'
        with self.assertRaisesRegex(ValueError, 'unique'): self.import_review(plan)

    def test_alternatives_peak_layers_cost_and_lock_remain_unimplemented(self):
        plan = deepcopy(self.plan)
        plan['corrected_response']['claims'] = [
            dict(id='alternatives', quote='供电1.2到3.3V', assertion=quantity('supply_voltage', 'one-of', ['1.2', '3.3'])),
            dict(id='peak', quote='峰值3A持续10ms', assertion=quantity('output_current', 'exact', ['3'], 'A',
                 [dict(quote='峰值3A持续10ms', mode='peak', duration=dict(value='10', unit='ms'))])),
            dict(id='layers', quote='四层板', assertion=quantity('pcb_layers', 'exact', ['4'], 'count')),
            dict(id='cost', quote='成本未知', assertion=dict(kind='unresolved', reason='成本未知')),
            dict(id='lock', quote='保持USB位置', assertion=dict(kind='lock', entity_quote='USB', property='position'))]
        plan['decisions'][0]['replacement_claim_ids'] = ['alternatives']
        rid = self.import_review(plan)
        derived = self.resolve(rid)['derived_requirements']
        self.assertTrue(all(i['criterion']['kind'] == 'unimplemented' for i in derived['requirements']['items']))
        self.assertEqual(len(derived['corrected_inspection']['response']['claims']), 5)

    def test_condition_assumption_cannot_override_peak_or_alternatives_or_missing_target(self):
        for mode in ('peak', 'alternative', 'missing', 'duplicate', 'empty'):
            plan = deepcopy(self.plan)
            assumption = dict(claim_id='fixed-voltage', conditions={'temperature': '25 degC'}, reason='Synthetic diagnostic scenario')
            plan['diagnostic_conditions'] = [assumption]
            if mode == 'peak':
                plan['corrected_response']['claims'][0]['assertion']['conditions'] = [dict(quote='供电', mode='unknown', duration=None)]
            elif mode == 'alternative': plan['corrected_response']['claims'][0]['assertion']['relation'] = 'one-of'
            elif mode == 'missing': assumption['claim_id'] = 'absent'
            elif mode == 'duplicate': plan['diagnostic_conditions'].append(deepcopy(assumption))
            else: assumption['conditions'] = {}
            with self.subTest(mode=mode), self.assertRaises(Exception): self.import_review(plan)

    def _packets(self):
        good = add_packet(self.folder/'good', self.root, 'TEST-GOOD', '3.6', 'r68-good')
        bad = add_packet(self.folder/'bad', self.root, 'TEST-BAD', '2.5', 'r68-bad')
        return good, bad

    def test_explicit_synthetic_condition_yields_numeric_covered_and_outside_but_no_selection(self):
        self.plan['diagnostic_conditions'] = [dict(claim_id='fixed-voltage', conditions={'temperature':'25 degC'},
                                                  reason='Developer synthetic scenario, not user supplied temperature')]
        rid = self.import_review()
        good, bad = self._packets()
        ids = sorted([good['packet_id'], bad['packet_id']])
        result = wr.screen_requirements(self.root, rid, 'screen', ids, self.kernel)
        candidates = {c['packet_record_id']: c for c in result['candidates']}
        self.assertEqual(candidates[good['packet_id']]['checks'][1]['status'], 'covered')
        self.assertEqual(candidates[bad['packet_id']]['checks'][1]['status'], 'outside')
        self.assertEqual(candidates[good['packet_id']]['decision_state'], 'needs-evidence')
        self.assertEqual(candidates[bad['packet_id']]['decision_state'], 'ruled-out-by-range')
        self.assertEqual(result['shortlist'], [])
        self.assertFalse(result['engineering_authorized'])
        self.assertEqual(result['persistence'], 'returned-diagnostic-not-archived')
        self.assertTrue(result['provenance']['active'])

    def test_absent_scenario_conditions_are_not_inferred_from_candidate_datasheet(self):
        rid = self.import_review(); good, _ = self._packets()
        result = wr.screen_requirements(self.root, rid, 'screen', [good['packet_id']], self.kernel)
        self.assertEqual(result['candidates'][0]['checks'][1]['status'], 'indeterminate')
        self.assertEqual(result['shortlist'], [])

    def test_stale_hidden_prompt_requires_history_and_history_retains_inactive(self):
        rid = self.import_review()
        raw_id = self.run['input_record_ids']['prompt']
        raw, _ = eb.load_record(self.root, raw_id)
        path = self.folder/'prompt.bin'; path.write_bytes(b'changed prompt')
        kb.add(self.root, path, raw['source_uri'], kind=raw['kind'], derived_from=raw['derived_from'],
               license=raw['license'], metadata=raw['metadata'])
        with self.assertRaisesRegex(ValueError, 'inactive'): self.resolve(rid)
        old = wr.resolve_requirements(self.root, rid, self.kernel, require_active=False)
        self.assertFalse(old['provenance']['active'])
        with self.assertRaises(ValueError): self.import_review()

    def test_superseded_inspection_makes_derived_review_stale(self):
        rid = self.import_review()
        store.import_inspection(self.root, self.run['run_record_id'], 'candidate', 'new-original', self.kernel, self.inspection_id)
        with self.assertRaises(ValueError): self.resolve(rid)
        self.assertFalse(wr.resolve_requirements(self.root, rid, self.kernel, require_active=False)['provenance']['active'])

    def test_evaluation_excluded_secondary_input_rejected_even_historically(self):
        rid = self.import_review()
        excluded = kb.evaluation_record_ids
        hidden = self.run['input_record_ids']['stderr']
        with patch.object(kb, 'evaluation_record_ids', side_effect=lambda records: excluded(records) | {hidden}):
            for policy in (True, False):
                with self.assertRaisesRegex(ValueError, 'evaluation-excluded'):
                    wr.resolve_requirements(self.root, rid, self.kernel, require_active=policy)

    def _forge(self, rid, mutate=None, **options):
        record, path = eb.load_record(self.root, rid)
        value = strict_value = eb.read_json(path)
        if mutate is not None: mutate(value)
        source = self.folder/'requirements.json'; source.write_bytes(eb.encode(strict_value))
        kwargs = dict(kind='pipeline-run', derived_from=record['derived_from'], license=record['license'], metadata=record['metadata'])
        kwargs.update(options)
        return kb.add(self.root, source, record['source_uri'], **kwargs)

    def test_rehashed_guard_authorization_dependency_and_fingerprint_forgeries_rejected(self):
        rid = self.import_review()
        mutations = [lambda v: v.update(engineering_authorized=True),
                     lambda v: v.update(semantic_state='validated'),
                     lambda v: v['requirements']['items'].pop(0),
                     lambda v: v.update(dependencies=[]),
                     lambda v: v.update(kernel_sha256='0'*64),
                     lambda v: v.update(implementation={}),
                     lambda v: v['corrected_inspection']['response']['claims'][0]['assertion'].update(values=['999'])]
        for mutation in mutations:
            forged = self._forge(rid, mutation)
            with self.assertRaises(ValueError): wr.resolve_requirements(self.root, forged, self.kernel, require_active=False)

    def test_wrong_license_parent_or_role_rejected(self):
        rid = self.import_review()
        for options in [dict(license='MIT'), dict(derived_from=None), dict(metadata={'role':'human-validated'})]:
            forged = self._forge(rid, **options)
            with self.assertRaises(ValueError): wr.resolve_requirements(self.root, forged, self.kernel, require_active=False)

    def test_strict_json_and_explicit_screen_version_and_packet_budget(self):
        for payload in [b'{"schema_version":1,"schema_version":1}', b'{"x":NaN}', b'{}trailer']:
            self.plan_path.write_bytes(payload)
            with self.assertRaises(ValueError): wr.import_review(self.root, self.plan_path, self.kernel)
        rid = self.import_review()
        for ids, version in [([], True), (['b','a'], 2), (['a','a'],2), (['x']*33,2)]:
            with self.assertRaises(ValueError): wr.screen_requirements(self.root, rid, 'screen', ids, self.kernel, version=version)

    def test_lossy_numeric_review_token_rejected_before_any_write(self):
        plan = deepcopy(self.plan)
        plan['diagnostic_conditions'] = [dict(claim_id='fixed-voltage', conditions={'temperature':0.1},
                                             reason='Synthetic exact decimal scenario')]
        payload = eb.encode(plan)
        self.assertIn(b'0.1', payload)
        self.plan_path.write_bytes(payload.replace(b'0.1', b'0.1000000000000000001'))
        before = {p.name:p.read_bytes() for p in (self.root/'records').glob('*.json')}
        with patch.object(kb, '_add', wraps=kb._add) as add:
            with self.assertRaisesRegex(ValueError, 'precision would be lost'):
                wr.import_review(self.root, self.plan_path, self.kernel)
            self.assertEqual(add.call_count, 0)
        self.assertEqual(before, {p.name:p.read_bytes() for p in (self.root/'records').glob('*.json')})
        rid = self.import_review(plan)
        self.assertEqual(self.resolve(rid)['derived_requirements']['review_plan']['diagnostic_conditions'][0]['conditions']['temperature'], 0.1)


if __name__ == '__main__':
    unittest.main()
