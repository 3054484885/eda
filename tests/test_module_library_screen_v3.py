"""Synthetic OCR consumer tests, not recognition accuracy or hardware approval."""
from copy import deepcopy
from pathlib import Path
import json
import subprocess
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import library_page_store_v2 as library
import module_library_screen_v2 as old
import module_library_screen_v3 as screen
import test_ocr_pin_labels as fixture
from test_library_page_store import native_source


class ScreenTests(unittest.TestCase):
    item=fixture.LabelTests.item
    store=fixture.LabelTests.store

    def setUp(self):
        fixture.LabelTests.setUp(self)
        self.label_plan=deepcopy(self.plan)
        raw=self.folder/'native.epru';raw.write_bytes(native_source())
        sid=kb.add(self.root,raw,'test://native',kind='pipeline-run',license='native-license')
        p=self.folder/'library-plan.json';p.write_bytes(eb.encode(dict(schema_version=2,
            kind='jlceda-library-page-archive-plan',source_record_id=sid,page_uuid='page')))
        lid=library.archive(self.root,p)['evidence_record_id']
        self.plan=dict(schema_version=3,kind='jlceda-module-library-screen-plan',candidate_record_id=self.cid,
            library_record_id=lid,components=[dict(enet_component_id='seed',native_component_id='c')],ocr_labels=[self.label_plan])

    def test_replayed_exact_labels_retain_native_shortages_and_no_approval(self):
        base=deepcopy(self.plan);base.pop('ocr_labels');base['schema_version']=2
        before=old.build(self.root,base);result=screen.build(self.root,self.plan)
        row=result['components'][0]
        self.assertTrue(set(before['components'][0]['shortages'])<=set(row['shortages']))
        self.assertEqual([r['state'] for r in row['ocr_pin_labels']['rows']],['literal-exact']*2)
        self.assertIn('ocr-physical-applicability-unverified',row['shortages'])
        self.assertEqual(row['state'],'withheld');self.assertEqual(result['design_use'],'not-authorized')
        self.assertEqual(result['candidate']['nets'],before['candidate']['nets'])
        self.assertEqual(row['ocr_pin_labels']['source']['license'],'pdf-license')

    def test_absent_partial_and_clipped_labels_withheld(self):
        p=deepcopy(self.plan);p['ocr_labels']=[]
        self.assertIn('ocr-source-not-supplied',screen.build(self.root,p)['components'][0]['shortages'])
        p=deepcopy(self.plan);p['ocr_labels'][0]['ocr_record_id']=self.store([self.item('a','1: V IN',20)])
        r=screen.build(self.root,p)['components'][0]
        self.assertIn('ocr-literal-different',r['shortages']);self.assertIn('ocr-unmatched-export-pins',r['shortages'])
        p['ocr_labels'][0]['region']=[25,10,150,100]
        self.assertIn('ocr-region-clipped',screen.build(self.root,p)['components'][0]['shortages'])

    def test_wrong_record_component_version_duplicates_and_stale_ocr_rejected(self):
        for key,value in [('candidate_record_id','0'*64),('component_id','absent'),('schema_version',True),('extra',1)]:
            p=deepcopy(self.plan);p['ocr_labels'][0][key]=value
            with self.subTest(key=key),self.assertRaises(Exception):screen.build(self.root,p)
        p=deepcopy(self.plan);p['ocr_labels']*=2
        with self.assertRaisesRegex(ValueError,'unique'):screen.build(self.root,p)
        with self.assertRaises(Exception):screen.build(self.root,dict(self.plan,schema_version=True))
        self.store([self.item('new','1: VIN',20)])
        with self.assertRaisesRegex(ValueError,'Inactive'):screen.build(self.root,self.plan)

    def test_restore_cli_no_overwrite_and_authority_protection(self):
        expected=screen.build(self.root,self.plan)
        eb.backup(self.root,self.folder/'b.zip');eb.restore(self.folder/'b.zip',self.folder/'restored')
        self.assertEqual(screen.build(self.folder/'restored',self.plan),expected)
        p=self.folder/'p.json';p.write_bytes(eb.encode(self.plan));out=self.folder/'out.json'
        cmd=[sys.executable,str(Path(screen.__file__)),'--root',str(self.root),'--plan',str(p),'--output',str(out)]
        done=subprocess.run(cmd,capture_output=True);self.assertEqual(done.returncode,0,done.stdout)
        self.assertEqual(eb.read_json(out),expected)
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        cmd[-1]=str(self.root/'forbidden')
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertFalse((self.root/'forbidden').exists())


if __name__=='__main__':unittest.main()
