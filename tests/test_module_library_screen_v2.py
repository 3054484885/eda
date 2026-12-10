"""Synthetic module consumption of v2 deletion evidence, not hardware acceptance."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import kb
import enet_module_store as em
import library_page_store_v2 as library
import library_page_store as old_library
import module_library_screen_v2 as screen
import module_library_screen as old_screen
from test_library_page_store import native_source
from verify_jlceda_enet_v2 import normalize_source


@unittest.skipUnless(sys.platform == 'win32', 'Native replay requires D paths')
class ModuleLibraryV2Tests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name); self.root = self.folder/'store'
        self.source = dict(version='2.0.0', components={
            'core': dict(props={'Unique ID':'core','Designator':'U01','Symbol':'sym'},
                         pinInfoMap={'01':dict(name='GND',number='01',net='GND')}),
            'peer': dict(props={'Designator':'P1'},pinInfoMap={'1':dict(name='',number='1',net='GND')})},
            designRule={},differentialPair={},netClass={},equalLengthNetGroup={})
        self.cid = self.candidate(self.source)

    def candidate(self, source):
        p=self.folder/'enet.json'; p.write_bytes(eb.encode(normalize_source(json.dumps(source))))
        return em.import_candidate(self.root,p,['core'],'test://enet/'+kb.file_digest(p),'enet-license',source_version=2)['candidate_record_id']

    def archive(self, *, deleted_pad=False, deleted_name=False, unrelated=False):
        raw=native_source().decode('utf-8')
        if deleted_pad: raw=raw.replace('{"num": "01"}|','|')
        name=json.dumps(dict(type='ATTR',id='name',ticket=1))+'||'+('' if deleted_name else json.dumps(dict(parentId='pin',key='Pin Name',value='GND')))+'|\n'
        marker='{"type": "DOCHEAD"}||{"docType": "SCH_PAGE"'
        raw=raw.replace(marker,name+marker)
        for key,value in [('Unique ID','core'),('Designator','U01')]:
            raw+=json.dumps(dict(type='ATTR',id=key,ticket=1))+'||'+json.dumps(dict(parentId='c',key=key,value=value))+'|\n'
        if unrelated:
            raw+=json.dumps(dict(type='DOCHEAD'))+'||'+json.dumps(dict(docType='FOOTPRINT',uuid='other',client='test'))+'|\n'
            raw+=json.dumps(dict(type='PAD',id='otherpad',ticket=1))+'|||\n'
        p=self.folder/'native.epru';p.write_text(raw,encoding='utf-8')
        self.sid=kb.add(self.root,p,'test://native/'+kb.file_digest(p),kind='pipeline-run',license='native-license')
        p=self.folder/'library-plan.json';p.write_bytes(eb.encode(dict(schema_version=2,kind='jlceda-library-page-archive-plan',source_record_id=self.sid,page_uuid='page')))
        self.lid=library.archive(self.root,p)['evidence_record_id']
        self.plan=dict(schema_version=2,kind='jlceda-module-library-screen-plan',candidate_record_id=self.cid,
            library_record_id=self.lid,components=[dict(enet_component_id='core',native_component_id='c')])

    def test_selected_deletion_withholds_module_retains_boundary_and_licenses(self):
        self.archive(deleted_pad=True,deleted_name=True)
        before={p.name:p.read_bytes() for p in (self.root/'records').glob('*.json')}
        result=screen.build(self.root,self.plan);row=result['components'][0]
        self.assertEqual(result['summary'],dict(selected_components=1,withheld_components=1,boundary_nets=1,external_components=1))
        self.assertEqual(len(result['library_page_deletions']),2)
        self.assertFalse(row['library_binding']['footprint']['pads'])
        self.assertIn('library-deleted-library-records-require-review',row['shortages'])
        self.assertIn('pin-name-unknown',row['shortages'])
        self.assertEqual(result['candidate']['nets'][0]['external_pins'][0]['component_id'],'peer')
        self.assertEqual(result['provenance']['module']['license'],'enet-license')
        self.assertEqual(result['provenance']['library']['source']['license'],'native-license')
        self.assertEqual(result['design_use'],'not-authorized')
        self.assertEqual(before,{p.name:p.read_bytes() for p in (self.root/'records').glob('*.json')})

    def test_unrelated_deletion_kept_without_inventing_selected_failure(self):
        self.archive(unrelated=True);result=screen.build(self.root,self.plan)
        self.assertEqual(len(result['library_page_deletions']),1)
        self.assertFalse(result['components'][0]['library_binding']['deleted_records'])
        self.assertEqual(result['components'][0]['state'],'exact-key-number-candidate')
        self.assertEqual(result['design_use'],'not-authorized')

    def test_exact_version_complete_coverage_and_leading_zero_guards(self):
        self.archive()
        for changes in [dict(schema_version=1),dict(schema_version=True),dict(components=[]),
                        dict(components=self.plan['components']*2),dict(extra='unsupported'),
                        dict(components=[dict(enet_component_id='peer',native_component_id='c')])]:
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                screen.build(self.root,dict(self.plan,**changes))
        with self.assertRaises(ValueError): old_screen.build(self.root,self.plan)
        with self.assertRaisesRegex(ValueError,'role'):
            old_screen.build(self.root,dict(self.plan,schema_version=1))
        old_plan=self.folder/'old-library-plan.json'
        old_plan.write_bytes(eb.encode(dict(schema_version=1,kind='jlceda-library-page-archive-plan',
            source_record_id=self.sid,page_uuid='page',scalar_context=None)))
        old_id=old_library.archive(self.root,old_plan)['evidence_record_id']
        with self.assertRaisesRegex(ValueError,'role'):
            screen.build(self.root,dict(self.plan,library_record_id=old_id))
        changed=deepcopy(self.source);pin=changed['components']['core']['pinInfoMap'].pop('01');pin['number']='1'
        changed['components']['core']['pinInfoMap']['1']=pin
        cid=self.candidate(changed)
        row=screen.build(self.root,dict(self.plan,candidate_record_id=cid))['components'][0]
        self.assertIn('native-enet-pin-set-difference',row['shortages'])
        self.assertEqual(row['state'],'withheld')

    def test_history_never_bypasses_implementation_or_evaluation_policy(self):
        self.archive();p=self.folder/'next';p.write_bytes(b'next')
        kb.add(self.root,p,'test://next',kind='pipeline-run',supersedes=[self.sid])
        with self.assertRaisesRegex(ValueError,'Inactive'):screen.build(self.root,self.plan)
        self.assertTrue(screen.build(self.root,self.plan,require_active=False)['provenance']['library']['historical_access'])
        node,fingerprints=library.implementation()
        with patch.object(library,'implementation',return_value=(node,dict(fingerprints,changed='0'*64))):
            with self.assertRaisesRegex(ValueError,'fingerprint'):screen.build(self.root,self.plan,require_active=False)
        p.write_bytes(b'labels');label=kb.add(self.root,p,'test://labels',kind='retrieval-qrels')
        rec,obj=eb.load_record(self.root,self.cid)
        forged=kb.add(self.root,obj,'test://forged',kind='pipeline-run',derived_from=rec['derived_from'],license=rec['license'],
            metadata={'role':'enet-module-candidate-v2','dependency_record_ids':[label]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):
            screen.build(self.root,dict(self.plan,candidate_record_id=forged),require_active=False)

    def test_rehashed_deleted_evidence_forgery_rejected(self):
        self.archive(deleted_pad=True)
        record,obj=eb.load_record(self.root,self.lid);packet=eb.read_json(obj)
        packet['observation']['deleted_records']=[]
        p=self.folder/'forged.json';p.write_bytes(eb.encode(packet))
        forged=kb.add(self.root,p,'test://forged',kind='pipeline-run',derived_from=record['derived_from'],license=record['license'],metadata=record['metadata'])
        with self.assertRaisesRegex(ValueError,'differs'):
            screen.build(self.root,dict(self.plan,library_record_id=forged))

    def test_backup_restore_cli_exclusive_output_and_store_protection(self):
        self.archive(deleted_pad=True);expected=screen.build(self.root,self.plan)
        eb.backup(self.root,self.folder/'backup.zip');eb.restore(self.folder/'backup.zip',self.folder/'restored')
        self.assertEqual(screen.build(self.folder/'restored',self.plan),expected)
        p=self.folder/'plan.json';p.write_bytes(eb.encode(self.plan));out=self.folder/'screen.json'
        command=[sys.executable,str(Path(screen.__file__)),'--root',str(self.root),'--plan',str(p),'--output',str(out)]
        first=subprocess.run(command,capture_output=True)
        self.assertEqual(first.returncode,0,first.stdout)
        self.assertEqual(eb.read_json(out),expected)
        saved=out.read_bytes();self.assertNotEqual(subprocess.run(command,capture_output=True).returncode,0)
        self.assertEqual(out.read_bytes(),saved)
        command[-1]=str(self.root/'forbidden.json')
        self.assertNotEqual(subprocess.run(command,capture_output=True).returncode,0)
        self.assertFalse((self.root/'forbidden.json').exists())
        out.unlink();p.write_bytes(b'{"schema_version":2,"schema_version":2}')
        command[-1]=str(out)
        self.assertNotEqual(subprocess.run(command,capture_output=True).returncode,0)
        self.assertFalse(out.exists())


if __name__ == '__main__':unittest.main()
