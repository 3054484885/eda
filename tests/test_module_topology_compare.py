"""Complete pin mapping and independent net-partition failure baselines."""
from copy import deepcopy
import json
from pathlib import Path
import random
import subprocess
import sys
import unittest
from unittest.mock import patch
from jsonschema.exceptions import ValidationError

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import evidence_base as eb
import enet_module_store as em
import kb
import module_topology_compare as compare
import test_module_peripheral_candidates as fixture
from verify_jlceda_enet_v2 import normalize_source


class TopologyTests(unittest.TestCase):
    def setUp(self):
        fixture.PeripheralTests.setUp(self)
        self.target=deepcopy(self.source)
        self.target['components']={
            'renamed':deepcopy(self.source['components']['seed']),
            'outside':deepcopy(self.source['components']['cap'])}
        for component in self.target['components'].values():
            for pin in component['pinInfoMap'].values():pin['net']={'V':'VIN','G':'RETURN'}[pin['net']]
        self.tid=self.store(self.target,['renamed'],'test://target')
        self.plan=dict(schema_version=1,kind='module-topology-comparison',reference_record_id=self.cid,
            target_record_id=self.tid,components=[dict(reference_component_id='seed',target_component_id='renamed',
                pins=[dict(reference_pin_id=str(i),target_pin_id=str(i)) for i in (1,2)])])

    def store(self,source,selection,uri):
        path=self.folder/'normalization.json';path.write_bytes(eb.encode(normalize_source(json.dumps(source))))
        return em.import_candidate(self.root,path,selection,uri,'fixture-license',source_version=2)['candidate_record_id']

    def test_renamed_nets_equal_full_fanout_restore_cli(self):
        result=compare.compare(self.root,self.plan)
        self.assertEqual(result['topology']['state'],'equal')
        self.assertEqual(result['topology']['compared_count'],2)
        self.assertEqual(result['target']['candidate']['summary']['external_component_count'],1)
        self.assertEqual(result['reference']['candidate']['summary']['external_component_count'],5)
        self.assertEqual(result['design_use'],'not-authorized')
        eb.backup(self.root,self.folder/'backup.zip');eb.restore(self.folder/'backup.zip',self.folder/'restored')
        self.assertEqual(compare.compare(self.folder/'restored',self.plan),result)
        plan=self.folder/'plan';plan.write_bytes(eb.encode(self.plan));out=self.folder/'result'
        cmd=[sys.executable,str(Path(compare.__file__)),'--root',str(self.root),'--plan',str(plan),'--output',str(out)]
        self.assertEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertEqual(eb.read_json(out),result)
        saved=out.read_bytes();self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertEqual(saved,out.read_bytes())
        cmd[-1]=str(self.root/'forbidden');self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertFalse((self.root/'forbidden').exists())
        out.unlink();cmd[-1]=str(out);plan.write_bytes(b'{"kind":"a","kind":"b"}')
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0);self.assertFalse(out.exists())
        plan.write_bytes(eb.encode(dict(self.plan,extra='invalid')))
        failure=subprocess.run(cmd,capture_output=True)
        self.assertNotEqual(failure.returncode,0);self.assertFalse(failure.stderr)
        self.assertEqual(json.loads(failure.stdout)['ok'],False);self.assertFalse(out.exists())

    def test_merge_and_unknown_are_not_equal(self):
        self.target['components']['renamed']['pinInfoMap']['2']['net']='VIN'
        tid=self.store(self.target,['renamed'],'test://merged')
        result=compare.compare(self.root,dict(self.plan,target_record_id=tid))
        self.assertEqual(result['topology']['state'],'different')
        self.assertEqual(len(result['topology']['merged_groups']),1)
        swapped=dict(self.plan,reference_record_id=tid,target_record_id=self.cid,components=[dict(
            reference_component_id='renamed',target_component_id='seed',pins=self.plan['components'][0]['pins'])])
        self.assertEqual(len(compare.compare(self.root,swapped)['topology']['split_groups']),1)
        self.target['components']['renamed']['pinInfoMap']['2']['net']=''
        tid=self.store(self.target,['renamed'],'test://unconnected')
        result=compare.compare(self.root,dict(self.plan,target_record_id=tid))
        self.assertEqual(result['topology']['state'],'unresolved');self.assertEqual(result['topology']['unresolved_ids'],['1'])

    def test_complete_mapping_dependency_and_fingerprint_guards(self):
        for mutation in ('pin-omitted','pin-duplicate','wrong-component','extra','bool'):
            p=deepcopy(self.plan)
            if mutation=='pin-omitted':p['components'][0]['pins'].pop()
            if mutation=='pin-duplicate':p['components'][0]['pins'][1]=p['components'][0]['pins'][0]
            if mutation=='wrong-component':p['components'][0]['target_component_id']='other'
            if mutation=='extra':p['extra']=1
            if mutation=='bool':p['schema_version']=True
            with self.subTest(mutation=mutation),self.assertRaises((ValueError,ValidationError)):compare.compare(self.root,p)
        larger=self.store(self.source,['seed','cap'],'test://larger-module')
        with self.assertRaisesRegex(ValueError,'All selected module components'):
            compare.compare(self.root,dict(self.plan,reference_record_id=larger))
        calls=[];real=compare.implementation
        def changed():
            hashes=real();calls.append(1)
            return dict(hashes,changed='yes') if len(calls)>1 else hashes
        with patch.object(compare,'implementation',side_effect=changed),self.assertRaisesRegex(ValueError,'changed'):
            compare.compare(self.root,self.plan)
        replacement=self.folder/'new';replacement.write_bytes(b'new')
        kb.add(self.root,replacement,'test://revision',kind='pipeline-run',supersedes=[self.cid])
        with self.assertRaisesRegex(ValueError,'Inactive'):compare.compare(self.root,self.plan)
        self.assertEqual(compare.compare(self.root,self.plan,require_active=False)['topology']['state'],'equal')
        label=kb.add(self.root,replacement,'test://qrels',kind='retrieval-qrels')
        rec,path=eb.load_record(self.root,self.tid)
        forged=kb.add(self.root,path,'test://excluded',kind='pipeline-run',derived_from=rec['derived_from'],
            license=rec['license'],metadata=dict(role='enet-module-candidate-v2',dependency_record_ids=[label]))
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):
            compare.compare(self.root,dict(self.plan,target_record_id=forged),require_active=False)

    def kernel(self,payload):
        raw=payload if isinstance(payload,bytes) else eb.encode(payload)
        result=subprocess.run([str(compare.KERNEL)],input=raw,capture_output=True,timeout=20)
        self.assertFalse(result.stderr);return result.returncode,json.loads(result.stdout)

    def test_kernel_independent_pairwise_random_baseline(self):
        rng=random.Random(116)
        for _ in range(40):
            rows=[dict(id=str(i),reference_net=rng.choice([None,'A','B','C']),target_net=rng.choice([None,'X','Y','Z'])) for i in range(25)]
            code,out=self.kernel(dict(schema_version=1,endpoints=rows));self.assertEqual(code,0)
            known=[r for r in rows if r['reference_net'] is not None and r['target_net'] is not None]
            differs=any((a['reference_net']==b['reference_net'])!=(a['target_net']==b['target_net']) for a in known for b in known)
            expected='different' if differs else 'unresolved' if len(known)<len(rows) else 'equal'
            self.assertEqual(out['state'],expected)
            self.assertEqual(out['compared_count'],len(known))
            for key,left,right in [('split_groups','reference_net','target_net'),('merged_groups','target_net','reference_net')]:
                expected_groups={n for n in {r[left] for r in known} if len({r[right] for r in known if r[left]==n})>1}
                self.assertEqual({g[left] for g in out[key]},expected_groups)
                for group in out[key]:
                    members=[r for r in known if r[left]==group[left]]
                    self.assertEqual(group['endpoint_ids'],[r['id'] for r in members])
                    other_key='target_nets' if key=='split_groups' else 'reference_nets'
                    self.assertEqual(group[other_key],sorted({r[right] for r in members}))

    def test_kernel_strict_json_and_budget(self):
        valid=dict(schema_version=1,endpoints=[dict(id='0',reference_net='A',target_net='B')])
        self.assertEqual(self.kernel(valid)[1]['state'],'equal')
        # Two singleton nets retain their partition after a pin-role swap.
        # This limitation must not be sold as functional pin compatibility.
        swapped=dict(schema_version=1,endpoints=[dict(id='1',reference_net='VIN',target_net='OUT'),
            dict(id='2',reference_net='OUT',target_net='VIN')])
        self.assertEqual(self.kernel(swapped)[1]['state'],'equal')
        invalid=[b'{"schema_version":1,"schema_version":1}',b'\xff',b'{"a":'+b'['*30+b'0'+b']'*30+b'}',b' '* (4*1024*1024+1)]
        for version in (True,1.0,2):invalid.append(dict(valid,schema_version=version))
        invalid.extend([dict(valid,endpoints=[]),dict(valid,endpoints=valid['endpoints']*2),dict(valid,extra=1)])
        for raw in invalid:
            with self.subTest(case=str(raw)[:60]):self.assertNotEqual(self.kernel(raw)[0],0)


if __name__=='__main__':unittest.main()
