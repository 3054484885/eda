"""Pair membership discovery must preserve ambiguity and complete fanout."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import enet_module_store as em
import kb
import module_peripheral_candidates as discovery
from verify_jlceda_enet_v2 import normalize_source


class PeripheralTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name); self.root = self.folder/'store'
        def component(nets):
            return dict(props={}, pinInfoMap={str(i):dict(name='',number=str(i),net=n)
                                             for i,n in enumerate(nets,1)})
        self.source = dict(version='2.0.0', components={
            'seed':component(['V','G']), 'cap':component(['V','G']),
            'remote-load':component(['V','G','SIG']), 'unknown':component(['V','G','']),
            'other':component(['G','OTHER']), 'case-sensitive':component(['v','G'])},
            designRule={}, differentialPair={},netClass={},equalLengthNetGroup={})
        path=self.folder/'report.json';path.write_bytes(eb.encode(normalize_source(json.dumps(self.source))))
        self.cid=em.import_candidate(self.root,path,['seed'],'test://peripherals','test-license',source_version=2)['candidate_record_id']
        self.plan=dict(schema_version=1,kind='enet-peripheral-discovery',candidate_record_id=self.cid,net_pairs=[['V','G']])

    def test_complete_graph_membership_unknown_and_fanout(self):
        before={p.name:p.read_bytes() for p in (self.root/'records').glob('*.json')}
        result=discovery.build(self.root,self.plan);pair=result['pairs'][0]
        rows={r['component']['id']:r for r in pair['candidates']}
        self.assertEqual(set(rows),{'cap','remote-load','unknown'})
        self.assertEqual(pair['pair_only_count'],1)
        self.assertEqual(rows['cap']['topology'],'pair-only-export')
        self.assertEqual(rows['remote-load']['extra_nets'],['SIG'])
        self.assertEqual(rows['unknown']['unconnected_pin_ids'],['3'])
        self.assertEqual(rows['cap']['component']['pins'][0]['props_state'],'absent-in-source')
        self.assertEqual(rows['cap']['component']['pins'][0]['intentional_nc'],'unknown')
        self.assertEqual({r['ownership'] for r in rows.values()},{'not-established'})
        ground=next(n for n in pair['seed_net_context'] if n['name']=='G')
        self.assertEqual(len(ground['external_pins']),5)
        self.assertEqual(result['design_use'],'not-authorized')
        self.assertEqual(before,{p.name:p.read_bytes() for p in (self.root/'records').glob('*.json')})

    def test_plan_and_exact_seed_net_guards(self):
        for updates in [dict(schema_version=True),dict(net_pairs=[]),dict(extra=1),
                        dict(net_pairs=[['V','G'],['G','V']]),dict(net_pairs=[['V','V']]),
                        dict(net_pairs=[['v','G']]),dict(net_pairs=[['V','OTHER']])]:
            with self.subTest(updates=updates),self.assertRaises(ValueError):
                discovery.build(self.root,dict(self.plan,**updates))
        # A valid pair with no external component on both nets remains explicit.
        source=deepcopy(self.source);source['components']={'seed':source['components']['seed']}
        p=self.folder/'alone.json';p.write_bytes(eb.encode(normalize_source(json.dumps(source))))
        cid=em.import_candidate(self.root,p,['seed'],'test://alone','test-license',source_version=2)['candidate_record_id']
        pair=discovery.build(self.root,dict(self.plan,candidate_record_id=cid))['pairs'][0]
        self.assertEqual(pair['candidates'],[]);self.assertEqual(pair['pair_only_count'],0)
        from verify_jlceda_enet import normalize_source as normalize_v1
        legacy=deepcopy(source)
        for component in legacy['components'].values():
            for pin in component['pinInfoMap'].values(): pin['props']={}
        p.write_bytes(eb.encode(normalize_v1(json.dumps(legacy))))
        old=em.import_candidate(self.root,p,['seed'],'test://legacy','test-license',source_version=1)
        with self.assertRaisesRegex(ValueError,'Observed ENET v2'):
            discovery.build(self.root,dict(self.plan,candidate_record_id=old['candidate_record_id']))
        # Union semantics: each net may touch a different selected component.
        multi=deepcopy(self.source)
        del multi['components']['seed']['pinInfoMap']['2']
        multi['components']['other']['pinInfoMap']={'1':dict(name='',number='1',net='G')}
        p.write_bytes(eb.encode(normalize_source(json.dumps(multi))))
        cid=em.import_candidate(self.root,p,['seed','other'],'test://multi','test-license',source_version=2)['candidate_record_id']
        result=discovery.build(self.root,dict(self.plan,candidate_record_id=cid))
        self.assertEqual(result['seed_component_ids'],['other','seed'])
        self.assertEqual(result['pairs'][0]['candidate_count'],3)

    def test_inactive_and_evaluation_excluded_even_historical(self):
        resolved=em.resolve_candidate(self.root,self.cid)
        p=self.folder/'next';p.write_bytes(b'new')
        kb.add(self.root,p,'test://replacement',kind='pipeline-run',supersedes=[resolved['provenance']['source_record_id']])
        with self.assertRaisesRegex(ValueError,'Inactive'):
            discovery.build(self.root,self.plan)
        self.assertTrue(discovery.build(self.root,self.plan,require_active=False)['provenance']['historical_access'])
        rec,obj=eb.load_record(self.root,self.cid)
        p.write_bytes(b'labels');label=kb.add(self.root,p,'test://labels',kind='retrieval-qrels')
        forged=kb.add(self.root,obj,'test://forged',kind='pipeline-run',derived_from=rec['derived_from'],
            license=rec['license'],metadata=dict(role='enet-module-candidate-v2',dependency_record_ids=[label]))
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):
            discovery.build(self.root,dict(self.plan,candidate_record_id=forged),require_active=False)

    def test_restore_cli_historical_exclusive_and_invalid_no_output(self):
        expected=discovery.build(self.root,self.plan)
        eb.backup(self.root,self.folder/'backup.zip');eb.restore(self.folder/'backup.zip',self.folder/'restored')
        self.assertEqual(discovery.build(self.folder/'restored',self.plan),expected)
        p=self.folder/'plan.json';p.write_bytes(eb.encode(self.plan));out=self.folder/'result.json'
        cmd=[sys.executable,str(Path(discovery.__file__)),'--root',str(self.root),'--plan',str(p),'--output',str(out)]
        completed=subprocess.run(cmd,capture_output=True)
        self.assertEqual(completed.returncode,0,completed.stdout);self.assertEqual(eb.read_json(out),expected)
        saved=out.read_bytes();self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertEqual(out.read_bytes(),saved)
        out.unlink();source_id=em.resolve_candidate(self.root,self.cid)['provenance']['source_record_id']
        next_file=self.folder/'new';next_file.write_bytes(b'new')
        kb.add(self.root,next_file,'test://replacement',kind='pipeline-run',supersedes=[source_id])
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0);self.assertFalse(out.exists())
        completed=subprocess.run(cmd+['--historical'],capture_output=True)
        self.assertEqual(completed.returncode,0,completed.stdout)
        self.assertTrue(eb.read_json(out)['provenance']['historical_access'])
        cmd[-1]=str(self.root/'forbidden.json')
        self.assertNotEqual(subprocess.run(cmd+['--historical'],capture_output=True).returncode,0)
        self.assertFalse((self.root/'forbidden.json').exists())
        out.unlink();cmd[-1]=str(out);p.write_bytes(b'{"kind":"x","kind":"y"}')
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0);self.assertFalse(out.exists())


if __name__ == '__main__':unittest.main()
