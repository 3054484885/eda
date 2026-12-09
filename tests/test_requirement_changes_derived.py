"""Synthetic explicit corrections; no semantic acceptance or real EDA approval."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import kb
import module_evidence as me
import requirement_changes as changes
import test_wish_requirements as fixtures
from test_requirement_changes import change_kernel_path
from test_wish_candidates import quantity
from test_component_screen import add_packet


class DerivedCheckpointTests(unittest.TestCase):
    def setUp(self):
        self.f = fixtures.WishRequirementsTests('test_corrected_model_claim_preserves_full_lineage_and_guard')
        self.f.setUp(); self.addCleanup(self.f.doCleanups)
        self.root, self.kernel, self.change = self.f.root, self.f.kernel, change_kernel_path()
        self.review = deepcopy(self.f.plan)
        self.review['corrected_response']['claims'] += [
            dict(id='negation', quote='不要并联', assertion=dict(kind='intent', polarity='forbid', description='并联')),
            dict(id='usb', quote='保持USB位置', assertion=dict(kind='lock', entity_quote='USB', property='position')),
            dict(id='peak', quote='峰值3A持续10ms', assertion=quantity('output_current','exact',['3'],'A',
                [dict(quote='峰值3A持续10ms',mode='peak',duration=dict(value='10',unit='ms'))])),
            dict(id='cost',quote='成本未知',assertion=dict(kind='unresolved',reason='Unknown cost'))]
        self.root_id = self.f.import_review(self.review)
        self.bindings = sorted([dict(requirement_id=stable, claim_id=claim) for stable,claim in
            [('voltage','fixed-voltage'),('no-parallel','negation'),('usb-position','usb'),('peak','peak'),('cost','cost')]],
            key=lambda b:b['requirement_id'])

    def plan(self, previous=None, proposed=None, bindings=None, locks=None, change_id='init'):
        return dict(schema_version=3,kind='requirement-change-plan',project_id='derived-power',change_id=change_id,
            previous_checkpoint_record_id=previous,root_requirements_record_id=self.root_id,
            proposed_requirements_record_id=proposed or self.root_id,requirement_bindings=deepcopy(bindings or self.bindings),
            locked_requirement_ids=sorted(locks or []),packet_record_ids=[])

    def build(self, plan):
        return changes.build_frozen(self.root,eb.encode(plan),self.kernel,self.change)['result']

    def save(self, plan):
        return changes.import_frozen(self.root,eb.encode(plan),self.kernel,self.change)['record_id']

    def revised(self, mutate=None):
        plan=deepcopy(self.review);plan['requirements_id']='revision'
        if mutate: mutate(plan)
        return self.f.import_review(plan)

    def test_genesis_guard_idempotency_and_full_provenance(self):
        plan=self.plan(locks=['no-parallel','usb-position']);rid=self.save(plan)
        self.assertEqual(rid,self.save(plan))
        resolved=changes.resolve_checkpoint(self.root,rid,self.kernel,self.change)
        self.assertTrue(resolved['provenance']['active'])
        value=resolved['result']; self.assertEqual(value['shortlist'],[])
        guard=value['materialized_requirements']['items'][0]
        self.assertEqual(guard['origin']['text'],self.f.source)
        self.assertEqual(guard['priority'],'required')
        self.assertEqual(guard['criterion']['kind'],'unimplemented')
        self.assertEqual(len(value['requirement_bindings']),5)
        self.assertFalse(value['derived_requirements']['engineering_authorized'])
        self.assertTrue(set(self.f.run['input_record_ids'].values()) <= {d['record_id'] for d in value['source_dependencies']})
        kinds={b['requirement_id']:b['projection'] for b in value['requirement_bindings']}
        self.assertEqual(kinds['peak'],'unimplemented');self.assertEqual(kinds['cost'],'unimplemented')

    def test_locked_reorder_and_relabel_preserve_typed_footprints(self):
        first=self.save(self.plan(locks=['no-parallel','usb-position']))
        def reorder(p):
            claims=p['corrected_response']['claims'];claims.reverse()
            for c in claims:c['id']='new-'+c['id']
            p['decisions'][0]['replacement_claim_ids']=['new-fixed-voltage']
        new=self.revised(reorder)
        bindings=[dict(b,claim_id='new-'+b['claim_id']) for b in self.bindings]
        value=self.build(self.plan(first,new,bindings,['no-parallel','usb-position'],'reorder'))
        self.assertEqual(value['calculation']['response']['status'],'unchanged')
        self.assertEqual(value['baseline'],value['materialized_requirements'])

    def test_same_quote_polarity_or_peak_duration_change_conflicts_without_write(self):
        first=self.save(self.plan(locks=['no-parallel','peak']))
        for field in ('polarity','duration'):
            def mutate(p):
                p['requirements_id']='change-'+field
                for c in p['corrected_response']['claims']:
                    if field=='polarity' and c['id']=='negation':c['assertion']['polarity']='require'
                    if field=='duration' and c['id']=='peak':c['assertion']['conditions'][0]['duration']['value']='20'
            new=self.revised(mutate);plan=self.plan(first,new,locks=['no-parallel','peak'],change_id=field)
            value=self.build(plan);self.assertEqual(value['calculation']['response']['status'],'lock-conflict')
            with patch.object(kb,'_add',wraps=kb._add) as add:
                with self.assertRaisesRegex(ValueError,'Locked requirement conflict'):self.save(plan)
                self.assertEqual(add.call_count,0)

    def test_binding_alias_laundering_conflicts(self):
        first=self.save(self.plan(locks=['no-parallel']))
        bindings=deepcopy(self.bindings)
        for b in bindings:
            if b['claim_id']=='negation':b['claim_id']='usb'
            elif b['claim_id']=='usb':b['claim_id']='negation'
        value=self.build(self.plan(first,bindings=bindings,locks=['no-parallel'],change_id='alias'))
        self.assertEqual(value['calculation']['response']['status'],'lock-conflict')

    def test_incomplete_duplicate_reserved_and_wrong_genesis_reject(self):
        plans=[]
        p=self.plan();p['requirement_bindings'].pop();plans.append(p)
        p=self.plan();p['requirement_bindings'][0]['claim_id']=p['requirement_bindings'][1]['claim_id'];plans.append(p)
        p=self.plan();p['requirement_bindings'][0]['requirement_id']='model-semantic-review-required';p['requirement_bindings'].sort(key=lambda b:b['requirement_id']);plans.append(p)
        p=self.plan();p['requirement_bindings'][0]['requirement_id']=p['requirement_bindings'][1]['requirement_id'];plans.append(p)
        p=self.plan(proposed=self.revised());plans.append(p)
        for p in plans:
            with self.assertRaises(ValueError):self.build(p)

    def test_new_locks_branch_stale_and_no_unlock(self):
        first=self.save(self.plan(locks=['no-parallel']))
        def change(p):p['corrected_response']['claims'][0]['assertion']['values']=['1.2','2.3']
        new=self.revised(change)
        second=self.save(self.plan(first,new,locks=['no-parallel','voltage'],change_id='newlock'))
        with self.assertRaisesRegex(ValueError,'Locks cannot be removed'):
            self.build(self.plan(second,new,locks=['voltage'],change_id='unlock'))
        with self.assertRaisesRegex(ValueError,'Stale predecessor'):
            self.build(self.plan(first,new,locks=['no-parallel'],change_id='branch'))

    def test_unlocked_quantity_rescreens_packet_outside_and_guard_stays_unresolved(self):
        p=deepcopy(self.review);p['requirements_id']='scenario-root'
        p['diagnostic_conditions']=[dict(claim_id='fixed-voltage',conditions={'temperature':'25 degC'},reason='Synthetic scenario')]
        self.root_id=self.f.import_review(p)
        packet=add_packet(self.f.folder,self.root,'SYNTHETIC-GOOD','3.6','good')
        plan=self.plan();plan['packet_record_ids']=[packet['packet_id']]
        first=self.save(plan)
        revised=deepcopy(p);revised['requirements_id']='scenario-changed'
        revised['corrected_response']['claims'][0]['assertion']['values']=['1.2','5']
        new=self.f.import_review(revised)
        plan=self.plan(first,new,change_id='outside');plan['packet_record_ids']=[packet['packet_id']]
        value=self.build(plan)
        checks={c['requirement_id']:c['status'] for c in value['candidates'][0]['checks']}
        self.assertEqual(checks['voltage'],'outside')
        self.assertEqual(checks['model-semantic-review-required'],'unimplemented')
        self.assertEqual(value['shortlist'],[])

    def test_budgets_preflight_and_replay_output_bounds(self):
        with patch.object(changes,'MAX_RANGE_CALLS',100):
            with self.assertRaisesRegex(ValueError,'calculation budget'):self.build(self.plan())
        with patch.object(changes,'MAX_REPORT_BYTES',1024):
            with self.assertRaisesRegex(ValueError,'budget'):self.build(self.plan())

    def test_hidden_input_inactive_and_evaluation_isolation_historical(self):
        rid=self.save(self.plan())
        prompt_id=self.f.run['input_record_ids']['prompt']
        record,path=eb.load_record(self.root,prompt_id)
        replacement=self.f.folder/'replacement.txt';replacement.write_bytes(b'new prompt')
        kb.add(self.root,replacement,record['source_uri'],kind=record['kind'],supersedes=[prompt_id])
        with self.assertRaisesRegex(ValueError,'inactive'):
            changes.resolve_checkpoint(self.root,rid,self.kernel,self.change)
        historical=changes.resolve_checkpoint(self.root,rid,self.kernel,self.change,require_active=False)
        self.assertFalse(historical['provenance']['active'])
        with patch.object(kb,'evaluation_record_ids',side_effect=lambda records:{prompt_id}):
            with self.assertRaisesRegex(ValueError,'evaluation-excluded'):
                changes.resolve_checkpoint(self.root,rid,self.kernel,self.change,require_active=False)

    def test_forged_stored_materialization_or_footprint_rejects_replay(self):
        value=self.build(self.plan())
        value['requirement_bindings'][0]['footprint']['quote']='forged'
        p=self.f.folder/'forged.json';p.write_bytes(eb.encode(value))
        rid=kb.add(self.root,p,'requirement-checkpoint://derived-power',kind='pipeline-run',
            derived_from=self.root_id,license=me.COMPOSITE_LICENSE,metadata={'role':'requirement-checkpoint-v3'})
        with self.assertRaisesRegex(ValueError,'recomputation'):
            changes.resolve_checkpoint(self.root,rid,self.kernel,self.change)


if __name__=='__main__':unittest.main()
