from __future__ import annotations
import copy
import datetime
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
from verify_jlceda_enet import ROOT, normalize_source
import enet_module_store as store


def report_bytes(net='GND'):
    def part(cid, pairs):
        return dict(props={'Unique ID':cid,'Designator':'U1'},pinInfoMap={n:dict(name=n,number=n,net=v,props={}) for n,v in pairs})
    source=dict(version='2.0.0',components={'core':part('core',[('01',net),('2','')]),'peer':part('peer',[('1',net)])},designRule={},differentialPair={},netClass={},equalLengthNetGroup={})
    return json.dumps(normalize_source('\ufeff'+json.dumps(source)+'\r\n')).encode('utf-8')


class ModuleStoreTests(unittest.TestCase):
    def setUp(self):
        runtime=ROOT/'.runtime'
        runtime.mkdir(exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=runtime)
        self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name)
        self.root=self.folder/'store'
        self.input=self.folder/'input.json'
        self.input.write_bytes(report_bytes())

    def import_one(self,uri='test://module'):
        return store.import_candidate(self.root,self.input,['core'],uri,'test-license')

    def import_at(self, second):
        instant=datetime.datetime(2026,1,1,0,0,second,tzinfo=datetime.timezone.utc)
        with patch.object(kb.dt,'datetime') as clock:
            clock.now.return_value=instant
            return self.import_one()

    def test_import_resolve_exact_lookup_restore_and_indexes(self):
        ids=self.import_one()
        resolved=store.resolve_candidate(self.root,ids['candidate_record_id'])
        self.assertEqual(resolved['candidate']['assessment'],'candidate-unreviewed')
        self.assertEqual(resolved['candidate']['summary']['boundary_net_count'],1)
        self.assertEqual(resolved['candidate']['external_components'][0]['id'],'peer')
        queried=store.query_candidate(self.root,ids['candidate_record_id'],net_name='GND')
        self.assertEqual(queried['result']['nets'][0]['external_pins'][0]['component_id'],'peer')
        with self.assertRaises(Exception):
            store.query_candidate(self.root,ids['candidate_record_id'],net_name='gnd')
        eb.build_index(self.root)
        self.assertEqual(eb.evaluation_snapshot(self.root)['units'],[])
        kb.rebuild(self.root)
        self.assertEqual(kb.search(self.root,'core peer GND'),[])
        eb.backup(self.root,self.folder/'backup.zip')
        restored=self.folder/'restored'
        eb.restore(self.folder/'backup.zip',restored)
        eb.build_index(restored)
        self.assertEqual(resolved,store.resolve_candidate(restored,ids['candidate_record_id']))
        self.assertTrue(eb.doctor(self.root)['ok'])
        self.assertTrue(eb.doctor(restored)['ok'])

    def test_revision_default_rejects_old_but_explicit_history_preserved(self):
        first=self.import_at(0)
        self.input.write_bytes(report_bytes('NEW'))
        second=self.import_at(1)
        self.assertNotEqual(first['candidate_record_id'],second['candidate_record_id'])
        with self.assertRaisesRegex(ValueError,'superseded'):
            store.resolve_candidate(self.root,first['candidate_record_id'])
        history=store.resolve_candidate(self.root,first['candidate_record_id'],require_active=False)
        self.assertFalse(history['provenance']['active'])
        self.assertEqual(history['candidate']['nets'][0]['name'],'GND')
        self.assertEqual(store.resolve_candidate(self.root,second['candidate_record_id'])['candidate']['nets'][0]['name'],'NEW')

    def test_tied_source_clock_uses_source_record_identity_not_import_order(self):
        first=self.import_at(0)
        self.input.write_bytes(report_bytes('NEW'))
        second=self.import_at(0)
        winner=max((first,second),key=lambda ids:ids['source_record_id'])
        loser=second if winner is first else first
        self.assertTrue(store.resolve_candidate(self.root,winner['candidate_record_id'])['provenance']['active'])
        with self.assertRaisesRegex(ValueError,'superseded'):
            store.resolve_candidate(self.root,loser['candidate_record_id'])
        self.assertFalse(store.resolve_candidate(self.root,loser['candidate_record_id'],require_active=False)['provenance']['active'])

    def test_no_authority_writes_for_invalid_selection_and_read_scope(self):
        for selection in ([],['missing'],['core','core']):
            with self.assertRaises(Exception):
                store.import_candidate(self.root,self.input,selection,'test://module')
        self.assertFalse((self.root/'records').exists())
        with eb.verification_scope(self.root):
            with self.assertRaisesRegex(ValueError,'mutation'):
                self.import_one()
        self.assertFalse((self.root/'records').exists())

    def test_corrupt_source_and_valid_but_wrong_parent_rejected(self):
        ids=self.import_one()
        record,path=eb.load_record(self.root,ids['source_record_id'])
        original=path.read_bytes()
        path.write_bytes(b'corrupt')
        with self.assertRaises(ValueError):
            store.resolve_candidate(self.root,ids['candidate_record_id'])
        path.write_bytes(original)
        # A separately valid immutable candidate record cannot claim an arbitrary parent.
        good,good_path=eb.load_record(self.root,ids['candidate_record_id'])
        wrong=kb.add(self.root,good_path,'test://wrong-parent',kind='pipeline-run',derived_from=ids['source_record_id'],
                     license='test-license',metadata={'role':'enet-module-candidate-v1'})
        with self.assertRaisesRegex(ValueError,'parent role'):
            store.resolve_candidate(self.root,wrong)

    def test_content_recomputed_tamper_and_license_forgery_rejected(self):
        ids=self.import_one()
        record,path=eb.load_record(self.root,ids['candidate_record_id'])
        value=json.loads(path.read_bytes())
        value['nets'][0]['external_pins']=[]
        value['nets'][0]['scope']='internal-export'
        forged=self.folder/'forged.json'
        forged.write_text(json.dumps(value),encoding='utf-8')
        fid=kb.add(self.root,forged,'test://forged',kind='pipeline-run',derived_from=ids['report_record_id'],
                   license='test-license',metadata={'role':'enet-module-candidate-v1'})
        with self.assertRaises(Exception):
            store.resolve_candidate(self.root,fid)
        lid=kb.add(self.root,path,'test://license',kind='pipeline-run',derived_from=ids['report_record_id'],
                   license='other',metadata={'role':'enet-module-candidate-v1'})
        with self.assertRaisesRegex(ValueError,'License'):
            store.resolve_candidate(self.root,lid)

    def test_partial_import_preserves_history_and_retry_completes_chain(self):
        first=self.import_at(0)
        self.input.write_bytes(report_bytes('AFTER-FAILURE'))
        original=kb._add
        def failed_report(root,path,*args,**kwargs):
            if path.name=='report.json':
                raise OSError('injected report write failure')
            return original(root,path,*args,**kwargs)
        with patch.object(kb,'_add',side_effect=failed_report):
            with self.assertRaisesRegex(OSError,'injected'):
                self.import_at(1)
        self.assertEqual(len(kb.read_records(self.root)),4)
        with self.assertRaisesRegex(ValueError,'superseded'):
            store.resolve_candidate(self.root,first['candidate_record_id'])
        history=store.resolve_candidate(self.root,first['candidate_record_id'],require_active=False)
        self.assertEqual(history['candidate']['nets'][0]['name'],'GND')
        retry=self.import_at(1)
        self.assertEqual(len(kb.read_records(self.root)),6)
        self.assertEqual(store.resolve_candidate(self.root,retry['candidate_record_id'])['candidate']['nets'][0]['name'],'AFTER-FAILURE')
        self.assertTrue(kb.verify(self.root)['ok'])

    @unittest.skipUnless(sys.platform == 'win32', 'Windows drive policy')
    def test_public_resolver_rejects_c_drive_before_any_lock(self):
        with patch.object(kb, 'store_lock') as lock:
            with self.assertRaisesRegex(ValueError, 'D:'):
                store.resolve_candidate(Path('C:/must-not-create-r6'), '0'*64)
            lock.assert_not_called()
            with self.assertRaisesRegex(ValueError, 'D:'):
                store.query_candidate(Path('C:/must-not-create-r6'), '0'*64)
            lock.assert_not_called()

    def test_cli_optimized_import_query_and_unknown_identity(self):
        selection=self.folder/'selection.json'
        selection.write_text('["core"]',encoding='utf-8')
        command=[sys.executable,'-O',str(ROOT/'scripts/enet_module_store.py'),'--root',str(self.root)]
        result=subprocess.run(command+['import','--report',str(self.input),'--selection',str(selection),'--source-uri','test://cli'],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        rid=json.loads(result.stdout)['candidate_record_id']
        result=subprocess.run(command+['query','--record',rid,'--component-id','core','--pin-id','01'],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        result=subprocess.run(command+['query','--record',rid,'--component-id','U1'],capture_output=True,text=True)
        self.assertNotEqual(result.returncode,0)

if __name__=='__main__':
    unittest.main()
