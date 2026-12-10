"""Literal placement association, not geometric or functional correctness."""
from copy import deepcopy
import sys
import subprocess
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import evidence_base as eb
import kb
import module_placement_context as placement
import test_module_peripheral_candidates as peripheral_fixture
from test_library_page_store import native_source


@unittest.skipUnless(sys.platform=='win32','Native observer requires D paths')
class PlacementTests(unittest.TestCase):
    def setUp(self):
        # Reuse fixture setup, not its tests.
        peripheral_fixture.PeripheralTests.setUp(self)
        source=native_source().decode('utf-8')
        source=source.replace('{"partId": "part"}|','{"partId":"part","x":0,"y":-42,"rotation":90,"isMirror":false,"groupId":""}|')
        source+='{"type":"ATTR","id":"uid","ticket":1}||{"parentId":"c","key":"Unique ID","value":"cap"}|\n'
        p=self.folder/'native';p.write_text(source,encoding='utf-8')
        sid=kb.add(self.root,p,'test://native',kind='pipeline-run',license='native-license')
        self.context=dict(schema_version=1,kind='module-placement-context',peripheral_plan=self.plan,
                          source_record_id=sid,page_uuid='page')

    def test_unique_missing_declarations_and_restore(self):
        result=placement.build(self.root,self.context)
        self.assertEqual(result['summary'],dict(requested=4,unique=1,missing=3,ambiguous=0))
        cap=next(r for r in result['associations'] if r['enet_component_id']=='cap')
        self.assertEqual(cap['matches'][0]['declarations']['x'],dict(state='reported',value=0))
        self.assertEqual(cap['matches'][0]['declarations']['isMirror']['value'],False)
        self.assertEqual(result['native_source']['license'],'native-license')
        self.assertEqual(result['discovery']['provenance']['license'],'test-license')
        self.assertEqual(result['design_use'],'not-authorized')
        eb.backup(self.root,self.folder/'backup.zip');eb.restore(self.folder/'backup.zip',self.folder/'restored')
        self.assertEqual(placement.build(self.folder/'restored',self.context),result)
        plan_path=self.folder/'plan.json';plan_path.write_bytes(eb.encode(self.context))
        out=self.folder/'cli.json'
        cmd=[sys.executable,str(Path(placement.__file__)),'--root',str(self.root),'--plan',str(plan_path),'--output',str(out)]
        completed=subprocess.run(cmd,capture_output=True)
        self.assertEqual(completed.returncode,0,completed.stdout);self.assertEqual(eb.read_json(out),result)
        saved=out.read_bytes();self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertEqual(out.read_bytes(),saved)
        cmd[-1]=str(self.root/'forbidden.json')
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertFalse((self.root/'forbidden.json').exists())

    def test_duplicate_uid_stays_ambiguous_and_wrong_page_rejected(self):
        _,p=eb.load_record(self.root,self.context['source_record_id'])
        raw=p.read_text('utf-8')+'{"type":"COMPONENT","id":"c2","ticket":1}||{"partId":"part"}|\n'
        raw+='{"type":"ATTR","id":"uid2","ticket":1}||{"parentId":"c2","key":"Unique ID","value":"cap"}|\n'
        f=self.folder/'duplicate';f.write_text(raw,encoding='utf-8')
        sid=kb.add(self.root,f,'test://duplicate',kind='pipeline-run')
        r=placement.build(self.root,dict(self.context,source_record_id=sid))
        self.assertEqual(r['summary']['ambiguous'],1)
        self.assertEqual(len(next(x for x in r['associations'] if x['state']=='ambiguous')['matches']),2)
        with self.assertRaisesRegex(ValueError,'observer failed'):
            placement.build(self.root,dict(self.context,page_uuid='missing'))

    def test_history_evaluation_schema_and_implementation_guards(self):
        for changes in [dict(schema_version=True),dict(extra='x'),dict(page_uuid='')]:
            with self.assertRaises(ValueError):placement.build(self.root,dict(self.context,**changes))
        p=self.folder/'next';p.write_bytes(b'new')
        kb.add(self.root,p,'test://replacement',kind='pipeline-run',supersedes=[self.context['source_record_id']])
        with self.assertRaisesRegex(ValueError,'Inactive'):placement.build(self.root,self.context)
        self.assertEqual(placement.build(self.root,self.context,require_active=False)['summary']['unique'],1)
        p.write_bytes(b'labels');label=kb.add(self.root,p,'test://labels',kind='retrieval-qrels')
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):
            placement.build(self.root,dict(self.context,source_record_id=label),require_active=False)
        real=placement.implementation;calls=[]
        def changed():
            node,hashes=real();calls.append(1)
            return node,dict(hashes,changed='x') if len(calls)>1 else hashes
        with patch.object(placement,'implementation',side_effect=changed):
            with self.assertRaisesRegex(ValueError,'changed during'):
                placement.build(self.root,self.context,require_active=False)


if __name__=='__main__':unittest.main()
