"""Synthetic source-row comparisons, not independent model accuracy labels."""
import copy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import evidence_base as eb
import kb
import model_pin_reconciliation as mr
import structure_chunks as sc
from verify_pin_candidates import create_case


class ReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.tmp.cleanup)
        self.folder=Path(self.tmp.name);self.root=self.folder/'store'
        self.sid,self.doc,self.source=create_case(self.root,self.folder)
        self.task=dict(kind='model-field-task',schema_version=1,structure_record_id=self.sid,
            source_sha256=eb.load_record(self.root,self.source)[0]['sha256'],fields=[
                dict(id='pin_01',field='pin_name',category='pin',value_kind='text',unit='',pin='01'),
                dict(id='pin_a1',field='pin_name',category='pin',value_kind='text',unit='',pin='A1')])
        table=self.doc['pages'][0]['tables'][0];text=sc.block_text(table)
        def answer(fid,value):
            start=text.index(value)
            return dict(id=fid,state='known',value=value,reason='Synthetic candidate',evidence=dict(
                page=1,block_id=table['id'],start=0,end=len(text),value_start=start,value_end=start+len(value)))
        self.response=dict(kind='model-field-response',schema_version=1,task_sha256=eb.identity(self.task),
            fields=[answer('pin_01','VIN'),answer('pin_a1','VIN')])

    def build(self):return mr.reconcile(self.root,self.task,self.response)

    def change(self,edit):
        doc=copy.deepcopy(self.doc);edit(doc)
        self.sid=eb.save_artifact(self.root,doc,'test://changed/'+eb.identity(doc),'document-structure',self.source)
        self.task['structure_record_id']=self.sid;self.response['task_sha256']=eb.identity(self.task)

    def test_correct_name_supported_wrong_pin_ownership_contradicted(self):
        report=self.build()
        self.assertEqual([r['status'] for r in report['fields']],['source-supported','contradicted'])
        self.assertEqual([r['deterministic_value'] for r in report['fields']],['VIN','GND'])
        self.assertEqual(report['receiver_receipt']['semantic_checks'][0]['semantic_check']['state'],'requires-review')

    def test_unknown_is_not_wrong_or_nc(self):
        self.response['fields'][0].update(state='unknown',value=None,evidence=None)
        out=self.build()['fields'][0]
        self.assertEqual(out['status'],'unresolved');self.assertEqual(out['deterministic_state'],'known')

    def test_duplicate_rows_or_unsupported_header_remain_unresolved(self):
        for mode in ('header','duplicate'):
            def edit(doc):
                table=doc['pages'][0]['tables'][0]
                if mode=='header':table['header']=None
                else:
                    second=copy.deepcopy(table);second['id']+='-duplicate';doc['pages'][0]['tables'].append(second)
            self.change(edit)
            self.assertTrue(all(f['status']=='unresolved' for f in self.build()['fields']))

    def test_exact_pin_string_not_integer_normalization(self):
        self.task['fields'][0]['pin']='1';self.response['task_sha256']=eb.identity(self.task)
        self.assertEqual(self.build()['fields'][0]['status'],'unresolved')

    def test_response_order_does_not_change_field_ownership(self):
        expected=self.build()
        self.response['fields'].reverse()
        actual=self.build()
        self.assertEqual(actual['fields'],expected['fields'])
        self.assertNotEqual(actual['response_sha256'],expected['response_sha256'])

    def test_equal_name_in_description_or_other_row_is_not_supported(self):
        for row,column in ((1,2),(2,1)):
            with self.subTest(row=row,column=column):
                def edit(doc):doc['pages'][0]['tables'][0]['rows'][row][column]='VIN'
                self.change(edit)
                table=eb.load_structure(self.root,self.sid)[0]['pages'][0]['tables'][0]
                text=sc.block_text(table)
                for field in self.response['fields']:
                    field['evidence']['end']=len(text)
                start=sum(len(sc.rows_text([r]))+1 for r in table['rows'][:row])
                start+=sum(len(sc.cell_text(c))+3 for c in table['rows'][row][:column])
                self.response['fields'][0]['evidence']=dict(page=1,block_id=table['id'],start=0,
                    end=len(text),value_start=start,value_end=start+3)
                result=self.build()['fields'][0]
                self.assertEqual(result['status'],'unresolved')
                self.assertFalse(result['model_name_cell_exact'])

    def test_quote_response_uses_same_exact_cell_rule(self):
        table=self.doc['pages'][0]['tables'][0]
        self.response['kind']='model-field-quotes'
        for field in self.response['fields']:
            field['evidence']=dict(page=1,block_id=table['id'],quote=sc.rows_text([table['rows'][1]]))
        self.assertEqual([r['status'] for r in self.build()['fields']],['source-supported','contradicted'])

    def test_source_hash_mismatch_rejected(self):
        self.task['source_sha256']='0'*64
        self.response['task_sha256']=eb.identity(self.task)
        with self.assertRaises(ValueError):self.build()

    def test_foreign_text_matching_name_is_unresolved(self):
        def edit(doc):doc['pages'][0]['blocks'].append(dict(id='outside',text='VIN',bbox=[30,20,60,30],assessment='extracted'))
        self.change(edit)
        self.response['fields'][0]['evidence']=dict(page=1,block_id='outside',start=0,end=3,value_start=0,value_end=3)
        self.assertEqual(self.build()['fields'][0]['status'],'unresolved')

    def test_duplicate_response_forged_offset_and_hash_rejected(self):
        original=copy.deepcopy(self.response)
        for mode in ('duplicate','offset','hash'):
            self.response=copy.deepcopy(original)
            if mode=='duplicate':self.response['fields'].append(copy.deepcopy(self.response['fields'][0]))
            elif mode=='offset':self.response['fields'][0]['evidence']['value_start']+=1
            else:self.response['task_sha256']='0'*64
            with self.assertRaises(Exception):self.build()

    def test_superseded_source_rejected(self):
        record,path=eb.load_record(self.root,self.source)
        changed=self.folder/'new.pdf';changed.write_bytes(path.read_bytes()+b'\n% changed\n')
        kb.add(self.root,changed,record['source_uri'],kind='datasheet',metadata=record['metadata'])
        with self.assertRaisesRegex(ValueError,'Superseded'):self.build()

    def test_read_only_restore_and_cli_contract(self):
        before={p.name:p.read_bytes() for p in (self.root/'records').iterdir()}
        expected=self.build()
        self.assertEqual(before,{p.name:p.read_bytes() for p in (self.root/'records').iterdir()})
        backup=self.folder/'backup.zip';eb.backup(self.root,backup);restored=self.folder/'restored';eb.restore(backup,restored)
        self.assertEqual(mr.reconcile(restored,self.task,self.response),expected)
        task_path=self.folder/'task.json';task_path.write_bytes(eb.encode(self.task))
        response_path=self.folder/'response.json';response_path.write_bytes(eb.encode(self.response))
        proc=subprocess.run([sys.executable,str(Path(mr.__file__)),'--root',str(restored),'--task',str(task_path),'--response',str(response_path)],capture_output=True)
        self.assertEqual(proc.returncode,0,proc.stderr)
        self.assertEqual(kb.read_json_from_bytes(proc.stdout),expected)

    def test_no_pin_tasks_rejected(self):
        for f in self.task['fields']:f.update(category='package',pin=None,field=f['id'])
        self.response['task_sha256']=eb.identity(self.task)
        with self.assertRaisesRegex(ValueError,'pin_name'):self.build()


if __name__=='__main__':unittest.main()
