"""Real C++ change/range consumers over synthetic immutable evidence."""
import copy
import datetime as dt
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import component_screen as cs
import evidence_base as eb
import kb
import module_evidence as me
import requirement_changes as changes
from test_component_screen import create_fixture, add_packet
from test_range_constraints import kernel_path


def change_kernel_path():
    return ROOT/'.runtime/change-k1-kernel/build/eda_change_cli.exe'


class RequirementChangeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.range=kernel_path();cls.change=change_kernel_path()
        if not cls.change.is_file(): raise RuntimeError('Build core/change/build.ps1 first')

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime');self.addCleanup(self.tmp.cleanup)
        self.folder=Path(self.tmp.name);self.f=create_fixture(self.folder)
        self.root=self.f['root'];self.spec=copy.deepcopy(self.f['spec']);self.rid=self.f['requirements_id']

    def save(self, cid, previous=None, spec=None, locks=()):
        return changes.import_current(self.root,'power',cid,self.rid,previous,eb.encode(spec or self.spec),list(locks),self.range,self.change)['record_id']

    def resolve(self,rid,active=True):
        return changes.resolve_checkpoint(self.root,rid,self.range,self.change,require_active=active)

    def plan(self,previous=None,spec=None,locks=(),cid='change'):
        return dict(schema_version=1,kind='requirement-change-plan',project_id='power',change_id=cid,
            previous_checkpoint_record_id=previous,root_requirements_record_id=self.rid,
            proposed_requirements=copy.deepcopy(spec or self.spec),locked_requirement_ids=list(locks),
            packet_record_ids=cs.discover_packets(self.root)['packet_record_ids'])

    def lower_voltage(self):
        spec=copy.deepcopy(self.spec)
        spec['items'][0]['criterion']['requested']['upper']['value']='2.3'
        return spec

    def forge(self,value,**kw):
        p=self.folder/'forged.json';p.write_bytes(eb.encode(value))
        options=dict(kind='pipeline-run',derived_from=self.rid,license=me.COMPOSITE_LICENSE,
                     metadata={'role':changes.ROLE},supersedes=[] if value['plan']['previous_checkpoint_record_id'] is None else [value['plan']['previous_checkpoint_record_id']])
        options.update(kw)
        return kb.add(self.root,p,'requirement-checkpoint://power',**options)

    def test_revision_rescreens_and_preserves_root_ancestry(self):
        a=self.save('init');b=self.save('rev2',a,self.lower_voltage())
        first=self.resolve(a,False)['result'];second=self.resolve(b)['result']
        self.assertEqual(len(first['shortlist']),1);self.assertEqual(len(second['shortlist']),2)
        self.assertEqual(second['revision'],2)
        self.assertEqual(second['calculation']['response']['recheck_requirement_ids'],['vin'])
        self.assertEqual(eb.load_record(self.root,b)[0]['derived_from'],self.rid)
        with self.assertRaisesRegex(ValueError,'active head'): self.resolve(a)
        c=self.save('rev3',b,self.lower_voltage(),['vin'])
        self.assertTrue(self.resolve(c)['provenance']['active'])

    def test_lock_conflict_build_and_atomic_refusal(self):
        a=self.save('init',locks=['vin']);plan=self.plan(a,self.lower_voltage(),['vin'])
        result=changes.build_frozen(self.root,eb.encode(plan),self.range,self.change)['result']
        self.assertEqual(result['calculation']['response']['status'],'lock-conflict')
        self.assertEqual(result['screening_state'],'not-run-lock-conflict')
        count=len(eb.verified_records(self.root))
        with self.assertRaisesRegex(ValueError,'Locked requirement conflict'):
            changes.import_frozen(self.root,eb.encode(plan),self.range,self.change)
        self.assertEqual(count,len(eb.verified_records(self.root)))
        self.assertTrue(self.resolve(a)['provenance']['active'])

    def test_locks_cover_priority_origin_criterion_delete_and_rename(self):
        a=self.save('init',locks=['vin'])
        for kind in ['priority','origin','criterion','rename','remove']:
            spec=copy.deepcopy(self.spec)
            if kind=='priority': spec['items'][0]['priority']='preference'
            elif kind=='origin': spec['items'][0]['origin']={'kind':'system-assumption','text':'changed origin'}
            elif kind=='criterion': spec=self.lower_voltage()
            elif kind=='rename': spec['items'][0]['id']='renamed'
            else:
                spec['items'][0]['id']='replacement'
            with self.subTest(kind=kind):
                with self.assertRaisesRegex(ValueError,'Locked requirement conflict'):
                    self.save('reject-'+kind,a,spec,['vin'])

    def test_no_unlock_and_new_lock_target_required(self):
        a=self.save('init',locks=['vin'])
        with self.assertRaisesRegex(ValueError,'Locks cannot be removed'): self.save('unlock',a)
        with self.assertRaisesRegex(ValueError,'New lock target missing'): self.save('unknown',a,locks=['missing','vin'])
        spec=copy.deepcopy(self.spec)
        item=copy.deepcopy(spec['items'][0]);item['id']='vout';spec['items'].append(item)
        b=self.save('new-lock',a,spec,['vin','vout'])
        value=self.resolve(b)['result']
        self.assertEqual(value['inherited_lock_ids'],['vin']);self.assertEqual(value['added_lock_ids'],['vout'])

    def test_global_intent_and_order_are_reported_not_item_lock(self):
        a=self.save('init',locks=['vin'])
        spec=copy.deepcopy(self.spec);spec['product_intent']+=' Extra context.'
        b=self.save('context',a,spec,['vin'])
        self.assertEqual(self.resolve(b)['result']['calculation']['response']['global_changes'],['product_intent'])

    def test_idempotent_retry_before_stale_and_discovery(self):
        a=self.save('init');self.save('rev2',a,self.lower_voltage())
        add_packet(self.folder/'third',self.root,'THIRD','5','third')
        with patch.object(cs,'_discover',side_effect=AssertionError('retry rediscovered')):
            response=changes.import_current(self.root,'power','init',self.rid,None,eb.encode(self.spec),[],self.range,self.change)
        self.assertEqual(response,dict(record_id=a,idempotent=True,active=False))
        with self.assertRaisesRegex(ValueError,'different intent'):
            self.save('init',spec=self.lower_voltage())

    def test_stale_writer_and_genesis_reset(self):
        a=self.save('init');self.save('rev2',a,self.lower_voltage())
        with self.assertRaisesRegex(ValueError,'Stale predecessor'): self.save('stale',a)
        with self.assertRaisesRegex(ValueError,'genesis reset'): self.save('reset')

    def test_hidden_branch_detected(self):
        a=self.save('init');b=self.save('rev2',a,self.lower_voltage())
        value=self.resolve(b)['result'];value['plan']['change_id']='sibling'
        branch=self.forge(value)
        with self.assertRaisesRegex(ValueError,'branch'): self.resolve(branch,False)
        with self.assertRaisesRegex(ValueError,'branch'): self.save('rev3',b,self.lower_voltage())

    def test_rehashed_semantic_forgery_and_wrong_envelope(self):
        a=self.save('init');stored=self.resolve(a)['result']
        for field,replacement in [('shortlist',[]),('revision',2),('canonical_plan_sha256','0'*64)]:
            value=copy.deepcopy(stored);value[field]=replacement
            # Separate project avoids introducing an unrelated genesis branch.
            value['plan']['project_id']='forged-'+field
            p=self.folder/'forged.json';p.write_bytes(eb.encode(value))
            rid=kb.add(self.root,p,'requirement-checkpoint://'+value['plan']['project_id'],kind='pipeline-run',
                derived_from=self.rid,license=me.COMPOSITE_LICENSE,metadata={'role':changes.ROLE})
            with self.subTest(field=field),self.assertRaises(ValueError): self.resolve(rid,False)
        self.forge(stored,metadata={'role':'wrong'})
        with self.assertRaisesRegex(ValueError,'Wrong checkpoint role'): self.resolve(a,False)

    def test_evaluation_root_and_packet_cannot_escape_historical_isolation(self):
        # Evaluation records retain content but cannot become checkpoint authority.
        p=self.folder/'eval.json';p.write_bytes(eb.encode(self.spec))
        isolated=kb.add(self.root,p,'eval://requirements',kind='evaluation-report',license='test')
        plan=self.plan();plan['root_requirements_record_id']=isolated
        with self.assertRaisesRegex(ValueError,'Evaluation-excluded requirements'):
            changes.import_frozen(self.root,eb.encode(plan),self.range,self.change)
        p.write_bytes(b'{}')
        excluded=kb.add(self.root,p,'eval://packet',kind='evaluation-report',license='test')
        plan=self.plan();plan['packet_record_ids']=[excluded]
        with self.assertRaisesRegex(ValueError,'Evaluation-excluded candidate'):
            changes.import_frozen(self.root,eb.encode(plan),self.range,self.change)

    def test_numeric_loss_duplicate_keys_and_version_are_rejected(self):
        for raw in [b'{"a":1.00000000000000001}',b'{"a":1e-999}',b'{"a":1,"a":2}']:
            with self.subTest(raw=raw),self.assertRaises((ValueError,OverflowError)): changes.load_json(raw)
        self.assertFalse(changes.exact({'a':1},{'a':1.0}))
        self.assertFalse(changes.exact({'a':1},{'a':True}))
        self.assertEqual(changes.load_json(b'{"a":1.00}'),{'a':1.0})
        plan=self.plan();plan['schema_version']=1.0
        with self.assertRaisesRegex(ValueError,'Integer plan'): changes.import_frozen(self.root,eb.encode(plan),self.range,self.change)

    def test_failure_does_not_append_and_returns_are_isolated(self):
        a=self.save('init');count=len(eb.verified_records(self.root))
        with patch.object(changes,'invoke_change',side_effect=TimeoutError('kernel timeout')):
            with self.assertRaises(TimeoutError): self.save('rev2',a,self.lower_voltage())
        self.assertEqual(count,len(eb.verified_records(self.root)))
        value=self.resolve(a);value['result']['shortlist'].clear()
        self.assertEqual(len(self.resolve(a)['result']['shortlist']),1)

    def test_budgets_and_logical_identity(self):
        plan=self.plan();plan['packet_record_ids']=['a'*64]*33
        with self.assertRaises(Exception): changes.build_frozen(self.root,eb.encode(plan),self.range,self.change)
        a=self.save('init');spec=self.lower_voltage();spec['requirements_id']='another'
        with self.assertRaisesRegex(ValueError,'identity changed'): self.save('identity',a,spec)
        with patch.object(changes,'MAX_RANGE_CALLS',0):
            with self.assertRaisesRegex(ValueError,'calculation budget'): self.resolve(a)

    def test_old_stale_dependencies_do_not_block_fresh_revision(self):
        a=self.save('init')
        # A new datasheet revision invalidates its old packet, not its historic bytes.
        source,path=eb.load_record(self.root,self.f['good']['source_id'])
        kb.add(self.root,path,source['source_uri'],kind='datasheet',license=source['license'],
               metadata=source['metadata'],supersedes=[source['record_id']])
        with self.assertRaises(ValueError): self.resolve(a)
        self.assertFalse(self.resolve(a,False)['provenance']['active'])
        retry=changes.import_current(self.root,'power','init',self.rid,None,eb.encode(self.spec),[],self.range,self.change)
        self.assertFalse(retry['active'])
        b=self.save('fresh',a,self.lower_voltage())
        value=self.resolve(b)
        self.assertTrue(value['provenance']['active'])
        self.assertEqual(value['result']['plan']['packet_record_ids'],[self.f['bad']['packet_id']])

    def test_executable_identity_changes_fail_closed(self):
        real_hash=changes._hash
        calls={'n':0}
        def changing(path):
            value=real_hash(path)
            if Path(path)==self.change:
                calls['n']+=1
                if calls['n']>=3: return '0'*64
            return value
        count=len(eb.verified_records(self.root))
        with patch.object(changes,'_hash',side_effect=changing):
            with self.assertRaisesRegex(ValueError,'executable replaced'): self.save('init')
        self.assertEqual(count,len(eb.verified_records(self.root)))

    def test_schema_embedded_contracts_do_not_drift(self):
        read=lambda name:json.loads((ROOT/'knowledge/schemas'/name).read_text())
        original=read('product-requirements-v1.schema.json')
        original.pop('$schema');original.pop('title')
        request=read('requirement-change-request-v1.schema.json')
        plan=read('requirement-change-plan-v1.schema.json')
        result=read('requirement-checkpoint-v1.schema.json')
        self.assertEqual(request['properties']['baseline'],original)
        self.assertEqual(request['properties']['proposed'],original)
        self.assertEqual(plan['properties']['proposed_requirements'],original)
        plan.pop('$schema');plan.pop('title')
        self.assertEqual(result['properties']['plan'],plan)
        request.pop('$schema');request.pop('title')
        self.assertEqual(result['properties']['calculation']['properties']['request'],request)

    def test_clock_rollback_refuses_before_authority_write(self):
        a=self.save('init');count=len(eb.verified_records(self.root))
        with patch.object(changes.dt,'datetime',wraps=dt.datetime) as clock:
            clock.now.return_value=dt.datetime(2000,1,1,tzinfo=dt.timezone.utc)
            with self.assertRaisesRegex(ValueError,'Clock rollback'): self.save('rev2',a,self.lower_voltage())
        self.assertEqual(count,len(eb.verified_records(self.root)))

    def test_mixed_kernel_results_rejected_even_if_final_executable_restored(self):
        import range_constraints as rc
        original=rc.invoke_kernel
        counter={'n':0}
        def mixed(*args,**kwargs):
            value=original(*args,**kwargs);counter['n']+=1
            if counter['n']==1: value['executable_sha256']='0'*64
            return value
        count=len(eb.verified_records(self.root))
        with patch.object(rc,'invoke_kernel',side_effect=mixed):
            with self.assertRaisesRegex(ValueError,'Range executable differs'): self.save('init')
        self.assertEqual(count,len(eb.verified_records(self.root)))


if __name__=='__main__': unittest.main()
