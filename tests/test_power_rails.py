"""Synthetic single-component star-rail evidence, not engineering acceptance."""
import copy
import json
import os
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch
import unittest
from jsonschema import ValidationError

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import evidence_base as eb
import kb
import module_evidence as me
import power_connections as pc
from enet_module_store import import_candidate
from requirement_changes import exact
from test_power_connections import add_port, authority


def kernel_path():
    return Path(os.environ.get('EDA_RAIL_KERNEL',ROOT/'.runtime/rail-k1-kernel/build/eda_rail_cli.exe'))


def coverage(source=False):
    common=dict(state='caller-declared-complete',rationale='Synthetic single-component declared DC model only')
    if source:
        return dict(**common,output_scope='single-modeled-output',capacity_scope='net-available-to-this-rail',
                    existing_loads='accounted-in-net-capacity')
    return dict(**common,input_scope='single-modeled-input',demand_scope='complete-at-this-input',
                internal_generation='absent-in-declared-model')


def create_fixture(folder):
    root=folder/'store'
    source=add_port(folder/'source',root,'source')
    sink=add_port(folder/'sink',root,'sink',voltage=('3','3.6'),current='0.4')
    for fixture in (source,sink):
        fixture['profile_id']=pc.import_profile(root,fixture['plan_path'])['record_id']
    plan=dict(schema_version=1,kind='power-rail-plan',rail_id='qa-rail',
        source=dict(instance_id='supply-1',profile_record_id=source['profile_id'],coverage=coverage(True)),
        sinks=[dict(instance_id='load-'+str(i),profile_record_id=sink['profile_id'],coverage=coverage()) for i in (1,2)],
        positive_connection='direct-common-positive',reference_connection='direct-common-reference',
        scenario=dict(state='caller-declared-applicable',rationale='Synthetic simultaneous maximum demands'))
    path=folder/'rail-plan.json';path.write_bytes(eb.encode(plan))
    return dict(root=root,source=source,sink=sink,plan=plan,plan_path=path)


class PowerRailTests(unittest.TestCase):
    def setUp(self):
        import power_rails
        self.pr=power_rails
        self.tmp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime');self.addCleanup(self.tmp.cleanup)
        self.folder=Path(self.tmp.name);self.fixture=create_fixture(self.folder);self.root=self.fixture['root']
        self.kernel=kernel_path()
        if not self.kernel.is_file(): raise RuntimeError('Build actual rail kernel first')

    def build(self,plan=None):
        return self.pr.build_rail(self.root,eb.encode(plan or self.fixture['plan']),self.kernel)

    def archive(self):
        return self.pr.import_rail(self.root,self.fixture['plan_path'],self.kernel)['record_id']

    def extra(self,name='extra',**options):
        fixture=add_port(self.folder/name,self.root,'sink',voltage=('3','3.6'),**options)
        fixture['profile_id']=pc.import_profile(self.root,fixture['plan_path'])['record_id']
        return fixture

    def test_same_profile_distinct_instances_count_twice(self):
        value=self.build();result=value['calculation']['response']
        self.assertEqual(result['status'],'compatible-under-declared-model')
        self.assertEqual(result['normalized']['total_demand'],'0.8')
        self.assertEqual(len(value['sinks']),2)
        self.assertEqual(value['assessment'],'candidate-unreviewed')

    def test_individually_acceptable_loads_can_exceed_total_budget(self):
        fixture=self.extra(current='0.8');plan=copy.deepcopy(self.fixture['plan'])
        for sink in plan['sinks']: sink['profile_record_id']=fixture['profile_id']
        result=self.build(plan)['calculation']['response']
        self.assertEqual(result['status'],'incompatible');self.assertEqual(result['current_status'],'outside')
        self.assertEqual(result['normalized']['total_demand'],'1.6')

    def test_duplicate_instances_empty_and_257_items_fail_without_writes(self):
        for mode in ('duplicate','different-profile-same-instance','source-alias','wrong-source-role','empty','too-many'):
            plan=copy.deepcopy(self.fixture['plan'])
            if mode=='duplicate': plan['sinks'][1]['instance_id']=plan['sinks'][0]['instance_id']
            elif mode=='different-profile-same-instance':
                plan['sinks'][1].update(instance_id=plan['sinks'][0]['instance_id'],
                                        profile_record_id=plan['source']['profile_record_id'])
            elif mode=='source-alias': plan['sinks'][1]['instance_id']=plan['source']['instance_id']
            elif mode=='wrong-source-role': plan['source']['profile_record_id']=plan['sinks'][0]['profile_record_id']
            elif mode=='empty': plan['sinks']=[]
            else: plan['sinks']=[dict(plan['sinks'][0],instance_id='load-'+str(i)) for i in range(257)]
            path=self.folder/(mode+'.json');path.write_bytes(eb.encode(plan));before=authority(self.root)
            with self.assertRaises((ValueError,ValidationError)): self.pr.import_rail(self.root,path,self.kernel)
            self.assertEqual(before,authority(self.root))

    def test_terminal_newline_in_rail_or_instance_id_rejected_before_kernel_and_writes(self):
        for mode in ('rail','source','sink'):
            plan=copy.deepcopy(self.fixture['plan'])
            if mode=='rail': plan['rail_id']+='\n'
            elif mode=='source': plan['source']['instance_id']+='\n'
            else: plan['sinks'][-1]['instance_id']+='\n'
            path=self.folder/('newline-'+mode+'.json');path.write_bytes(eb.encode(plan));before=authority(self.root)
            with patch.object(self.pr,'invoke_kernel',side_effect=AssertionError('kernel must not run')) as invoke:
                with self.assertRaisesRegex(ValueError,'identity'):
                    self.pr.import_rail(self.root,path,self.kernel)
                invoke.assert_not_called()
            self.assertEqual(before,authority(self.root))

    def test_256_declared_sink_instances_are_not_truncated(self):
        plan=copy.deepcopy(self.fixture['plan']);plan['rail_id']='boundary-256'
        plan['sinks']=[dict(plan['sinks'][0],instance_id='load-'+str(i)) for i in range(256)]
        value=self.build(plan)
        self.assertEqual(len(value['sinks']),256)
        self.assertEqual(len(value['calculation']['response']['sinks']),256)
        self.assertEqual(value['calculation']['response']['normalized']['total_demand'],'102.4')
        self.assertEqual(value['calculation']['response']['status'],'incompatible')

    def test_known_unsupported_scope_rejected_not_indeterminate(self):
        cases=[('source','output_scope','multiple-outputs'),('source','capacity_scope','shared-budget'),
               ('source','existing_loads','unaccounted'),('sink','input_scope','multiple-inputs'),
               ('sink','demand_scope','shared-demand'),('sink','internal_generation','present')]
        for side,key,value in cases:
            plan=copy.deepcopy(self.fixture['plan'])
            item=plan['source'] if side=='source' else plan['sinks'][0]
            item['coverage'][key]=value
            with self.assertRaisesRegex(ValueError,'[Uu]nsupported'): self.build(plan)

    def test_unknown_or_incomplete_coverage_prevents_compatible(self):
        for side,key,value in [('source','capacity_scope','unknown'),('sink','internal_generation','unknown'),
                               ('sink','state','incomplete')]:
            plan=copy.deepcopy(self.fixture['plan']);item=plan['source'] if side=='source' else plan['sinks'][0]
            item['coverage'][key]=value
            self.assertEqual(self.build(plan)['calculation']['response']['status'],'indeterminate')

    def test_unknown_demand_not_zero_known_overage_still_outside(self):
        unknown=self.extra('unknown',unknown_current=True)
        heavy=self.extra('heavy',current='1.2')
        for over in (False,True):
            plan=copy.deepcopy(self.fixture['plan']);plan['sinks'][1]['profile_record_id']=unknown['profile_id']
            if over: plan['sinks'][0]['profile_record_id']=heavy['profile_id']
            result=self.build(plan)['calculation']['response'];normalized=result['normalized']
            self.assertEqual(result['status'],'incompatible' if over else 'indeterminate')
            self.assertIsNone(normalized['total_demand']);self.assertEqual(normalized['unknown_demand_count'],1)
            self.assertEqual(normalized['unknown_instance_ids'],[plan['sinks'][1]['instance_id']])
            self.assertEqual(normalized['known_demand_subtotal'],'1.2' if over else '0.4')

    def test_external_boundary_profile_blocks_rail(self):
        fixture=self.extra('external',current='0.1',external=True)
        plan=copy.deepcopy(self.fixture['plan']);plan['sinks'][1]['profile_record_id']=fixture['profile_id']
        value=self.build(plan)
        self.assertEqual(value['calculation']['response']['status'],'indeterminate')
        self.assertIn('outside',json.dumps(value['sinks'][1]['profile']['positive']['net']))

    def test_last_sink_voltage_counterexample_is_identified(self):
        fixture=add_port(self.folder/'voltage-outside',self.root,'sink',voltage=('3.3','3.6'),current='0.1')
        rid=pc.import_profile(self.root,fixture['plan_path'])['record_id']
        plan=copy.deepcopy(self.fixture['plan']);plan['sinks'][-1]['profile_record_id']=rid
        result=self.build(plan)['calculation']['response']
        self.assertEqual(result['status'],'incompatible')
        by_id={sink['instance_id']:sink for sink in result['sinks']}
        self.assertEqual(by_id[plan['sinks'][-1]['instance_id']]['voltage_status'],'outside')
        self.assertEqual(by_id[plan['sinks'][0]['instance_id']]['voltage_status'],'covered')

    def test_sink_permutation_preserves_budget_and_per_instance_results(self):
        fixture=self.extra('different-demand',current='0.2')
        plan=copy.deepcopy(self.fixture['plan']);plan['sinks'][-1]['profile_record_id']=fixture['profile_id']
        first=self.build(plan)['calculation']['response']
        plan['sinks'].reverse();second=self.build(plan)['calculation']['response']
        self.assertEqual(first['normalized'],second['normalized'])
        self.assertEqual(first['status'],second['status'])
        self.assertEqual({s['instance_id']:s for s in first['sinks']},{s['instance_id']:s for s in second['sinks']})

    def test_multi_selected_component_not_whole_module_budget(self):
        fixture=self.extra('multicomponent',current='0.1',external=True)
        cid=import_candidate(self.root,self.folder/'multicomponent/enet.json',['core','outside'],
                             'synthetic://r12/multicomponent','test-only')['candidate_record_id']
        packet=copy.deepcopy(fixture['packet_plan']);packet.update(binding_id='multi',candidate_record_id=cid)
        path=self.folder/'multi-packet.json';path.write_bytes(eb.encode(packet))
        pid=me.import_packet(self.root,path)['packet_record_id']
        profile=copy.deepcopy(fixture['plan']);profile.update(profile_id='multi',packet_record_id=pid)
        path=self.folder/'multi-profile.json';path.write_bytes(eb.encode(profile))
        rid=pc.import_profile(self.root,path)['record_id']
        plan=copy.deepcopy(self.fixture['plan']);plan['sinks'][1]['profile_record_id']=rid
        with self.assertRaisesRegex(ValueError,'[Uu]nsupported'): self.build(plan)

    def test_last_sink_and_source_supersession_require_history(self):
        for side in ('last','source'):
            fixture=self.extra('last-'+side,current='0.1')
            plan=copy.deepcopy(self.fixture['plan']);plan['rail_id']='history-'+side
            plan['sinks'][-1]['profile_record_id']=fixture['profile_id']
            path=self.folder/('history-'+side+'.json');path.write_bytes(eb.encode(plan))
            rid=self.pr.import_rail(self.root,path,self.kernel)['record_id']
            before=self.pr.resolve_rail(self.root,rid,self.kernel)['rail']
            target=fixture if side=='last' else self.fixture['source']
            record,original=eb.load_record(self.root,target['source_id'])
            path=self.folder/('revision-'+side+'.pdf');path.write_bytes(original.read_bytes()+b'\n% synthetic revision\n')
            kb.add(self.root,path,record['source_uri'],kind=record['kind'],license=record['license'],
                   metadata=record['metadata'],supersedes=[record['record_id']])
            with self.assertRaises(ValueError): self.pr.resolve_rail(self.root,rid,self.kernel)
            history=self.pr.resolve_rail(self.root,rid,self.kernel,require_active=False)
            self.assertTrue(exact(before,history['rail']));self.assertFalse(history['provenance']['active'])

    def test_rehashed_total_or_list_tamper_rejected_by_recomputation(self):
        rid=self.archive();record,path=eb.load_record(self.root,rid);original=json.loads(path.read_bytes())
        for mode in ('total','list','unknown'):
            value=copy.deepcopy(original)
            if mode=='total': value['calculation']['response']['normalized']['total_demand']='0'
            elif mode=='list': value['sinks'].reverse()
            else: value['calculation']['response']['normalized']['unknown_demand_count']=1
            path=self.folder/('fake-'+mode+'.json');path.write_bytes(eb.encode(value))
            fake=kb.add(self.root,path,record['source_uri'],kind=record['kind'],derived_from=record['derived_from'],
                        license=record['license'],metadata=record['metadata'])
            with self.assertRaisesRegex(ValueError,'recomputation'):
                self.pr.resolve_rail(self.root,fake,self.kernel)

    def test_evaluation_derived_rail_is_excluded_in_current_and_history(self):
        rid=self.archive();record,path=eb.load_record(self.root,rid)
        evaluation=self.folder/'evaluation.json';evaluation.write_bytes(b'{}')
        eid=kb.add(self.root,evaluation,'synthetic://r12/evaluation',kind='evaluation-report')
        fake=kb.add(self.root,path,record['source_uri'],kind=record['kind'],derived_from=eid,
                    license=record['license'],metadata=record['metadata'])
        for active in (True,False):
            with self.assertRaisesRegex(ValueError,'[Ee]valuation-excluded'):
                self.pr.resolve_rail(self.root,fake,self.kernel,require_active=active)

    def test_return_isolation_and_retrieval_exclusion(self):
        eb.build_index(self.root)
        units=eb.evaluation_snapshot(self.root)['units'];rid=self.archive()
        original=self.pr.resolve_rail(self.root,rid,self.kernel)['rail']
        with eb.verification_scope(self.root):
            changed=self.pr.resolve_rail(self.root,rid,self.kernel)
            changed['rail']['sinks'][0]['profile']['quantities']['current']['value']='999'
            self.assertTrue(exact(original,self.pr.resolve_rail(self.root,rid,self.kernel)['rail']))
        eb.build_index(self.root)
        self.assertTrue(exact(units,eb.evaluation_snapshot(self.root)['units']))

    def test_embedded_contracts_match_canonical_schemas(self):
        def schema(name):
            value=json.loads((ROOT/'knowledge/schemas'/(name+'-v1.schema.json')).read_bytes())
            return {k:v for k,v in value.items() if k not in ('$schema','title')}
        archive=schema('power-rail');props=archive['properties']
        self.assertEqual(props['plan'],schema('power-rail-plan'))
        self.assertEqual(props['source']['properties']['profile'],schema('power-port-profile'))
        self.assertEqual(props['sinks']['items']['properties']['profile'],schema('power-port-profile'))
        calculation=props['calculation']['properties']
        self.assertEqual(calculation['request'],schema('power-rail-request'))
        self.assertEqual(calculation['response'],schema('power-rail-result'))


if __name__=='__main__': unittest.main()
