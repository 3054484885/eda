"""Source relation tests; model responses below are synthetic, not model scores."""
import copy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import hashlib
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import evidence_base as eb
import kb
import model_pin_routed as routed
import pin_headers
import structure_chunks as sc
from verify_pin_candidates import create_case
from test_pin_headers import table_fixture
from test_package_pins import table as package_table


class RoutedTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime');self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name);self.root=self.folder/'store'
        self.sid,self.doc,self.source=create_case(self.root,self.folder)

    def setup_table(self,table,pin,name,row,column):
        # No claim of a package in this synthetic source; caller chooses source column explicitly.
        rec,path=eb.load_record(self.root,self.source)
        self.source=kb.add(self.root,path,'test://routed/source',kind='datasheet',metadata={'manufacturer':'Synthetic','mpn':'TEST','revision':'A'})
        doc=copy.deepcopy(self.doc);doc['source_record_id']=self.source;doc['source_sha256']=rec['sha256']
        doc['pages'][0]['tables']=[table]
        self.sid=eb.save_artifact(self.root,doc,'test://routed/structure','document-structure',self.source)
        self.task=dict(schema_version=1,kind='model-field-task',structure_record_id=self.sid,source_sha256=rec['sha256'],
            fields=[dict(id='pin',pin=pin,field='pin_name',category='pin',unit='',value_kind='text')])
        text=sc.block_text(table)
        start=sum(len(sc.rows_text([r]))+1 for r in table['rows'][:row])
        start+=sum(len(sc.cell_text(c))+3 for c in table['rows'][row][:column])
        self.response=dict(schema_version=1,kind='model-field-response',task_sha256=eb.identity(self.task),fields=[
            dict(id='pin',state='known',value=name,reason='Synthetic test candidate',evidence=dict(page=1,block_id=table['id'],
                start=0,end=len(text),value_start=start,value_end=start+len(name)))])

    def test_two_row_header_exact_cell_and_read_only_restore(self):
        self.setup_table(table_fixture(),'01','VIN',2,0)
        hid=pin_headers.derive(self.root,self.sid)['record_id']
        opts=dict(selected_adapter='interpreted-pin-table-v1',header_record_id=hid)
        before={p.name:p.read_bytes() for p in (self.root/'records').glob('*.json')}
        result=routed.reconcile(self.root,self.task,self.response,**opts)
        self.assertEqual(result['fields'][0]['status'],'source-supported')
        self.assertEqual(result['fields'][0]['row_location']['row'],2)
        self.assertEqual(before,{p.name:p.read_bytes() for p in (self.root/'records').glob('*.json')})
        eb.backup(self.root,self.folder/'backup.zip');eb.restore(self.folder/'backup.zip',self.folder/'restored')
        self.assertEqual(result,routed.reconcile(self.folder/'restored',self.task,self.response,**opts))
        task=self.folder/'task.json';task.write_bytes(eb.encode(self.task))
        response=self.folder/'response.json';response.write_bytes(eb.encode(self.response))
        proc=subprocess.run([sys.executable,str(Path(routed.__file__)),'--root',str(self.root),'--task',str(task),
            '--response',str(response),'--adapter',opts['selected_adapter'],'--header-record',hid],capture_output=True)
        self.assertEqual(proc.returncode,0,proc.stdout);self.assertEqual(eb.identity(kb.read_json_from_bytes(proc.stdout)),eb.identity(result))

    def test_package_multiline_literal_and_wrong_name(self):
        table=package_table()
        self.setup_table(table,'2','F\nSW',2,2)
        opts=dict(selected_adapter='explicit-package-pin-table-v1',package_label='HSOP')
        out=routed.reconcile(self.root,self.task,self.response,**opts)
        self.assertEqual(out['fields'][0]['status'],'source-supported')
        self.assertEqual(out['fields'][0]['deterministic_value'],'F\nSW')
        text=sc.block_text(table);pos=text.index('Frequency')
        self.response['fields'][0].update(value='Frequency')
        self.response['fields'][0]['evidence'].update(value_start=pos,value_end=pos+9)
        self.assertEqual(routed.reconcile(self.root,self.task,self.response,**opts)['fields'][0]['status'],'contradicted')

    def test_wrong_column_equal_name_and_unknown_remain_unresolved(self):
        table=table_fixture();table['rows'][2][3]='VIN'
        self.setup_table(table,'01','VIN',2,3)
        hid=pin_headers.derive(self.root,self.sid)['record_id']
        opts=dict(selected_adapter='interpreted-pin-table-v1',header_record_id=hid)
        self.assertEqual(routed.reconcile(self.root,self.task,self.response,**opts)['fields'][0]['status'],'unresolved')
        self.response['fields'][0].update(state='unknown',value=None,evidence=None)
        self.assertEqual(routed.reconcile(self.root,self.task,self.response,**opts)['fields'][0]['status'],'unresolved')

    def test_missing_route_and_forged_source_are_rejected(self):
        self.setup_table(table_fixture(),'01','VIN',2,0)
        with self.assertRaisesRegex(ValueError,'not routed'):
            routed.reconcile(self.root,self.task,self.response,selected_adapter='interpreted-pin-table-v1')
        self.task['source_sha256']='0'*64;self.response['task_sha256']=eb.identity(self.task)
        with self.assertRaisesRegex(ValueError,'hash mismatch'):
            routed.reconcile(self.root,self.task,self.response,selected_adapter='explicit-pin-table-v1')

    def test_quote_and_compound_package_identifier_do_not_bypass_rules(self):
        table=package_table();self.setup_table(table,'2','F\nSW',2,2)
        self.response['kind']='model-field-quotes'
        self.response['fields'][0]['evidence']=dict(page=1,block_id=table['id'],quote=sc.rows_text([table['rows'][2]]))
        out=routed.reconcile(self.root,self.task,self.response,selected_adapter='explicit-package-pin-table-v1',package_label='HSOP')
        self.assertEqual(out['fields'][0]['status'],'source-supported')
        out=routed.reconcile(self.root,self.task,self.response,selected_adapter='explicit-package-pin-table-v1',package_label='QFN')
        self.assertEqual(out['fields'][0]['status'],'unresolved')

    def test_explicit_table_and_native_block_cell_ownership(self):
        table=copy.deepcopy(self.doc['pages'][0]['tables'][0])
        self.setup_table(table,'01','VIN',1,1)
        opts=dict(selected_adapter='explicit-pin-table-v1')
        self.assertEqual(routed.reconcile(self.root,self.task,self.response,**opts)['fields'][0]['status'],'source-supported')
        for column,expected in ((1,'source-supported'),(2,'unresolved')):
            doc=copy.deepcopy(eb.load_structure(self.root,self.sid)[0])
            box=table['row_cells'][1][column]
            doc['pages'][0]['blocks'].append(dict(id='native-name',text='VIN',bbox=box,assessment='extracted'))
            self.sid=eb.save_artifact(self.root,doc,'test://native/'+str(column),'document-structure',self.source)
            self.task['structure_record_id']=self.sid;self.response['task_sha256']=eb.identity(self.task)
            self.response['fields'][0]['evidence']=dict(page=1,block_id='native-name',start=0,end=3,value_start=0,value_end=3)
            result=routed.reconcile(self.root,self.task,self.response,**opts)
            self.assertEqual(result['fields'][0]['status'],expected)
            # Next case starts from the original structure, avoiding duplicate block IDs.
            doc['pages'][0]['blocks']=[b for b in doc['pages'][0]['blocks'] if b['id']!='native-name']
            self.sid=eb.save_artifact(self.root,doc,'test://native/base/'+str(column),'document-structure',self.source)

    def test_field_contract_fingerprint_uses_validated_bytes(self):
        self.setup_table(table_fixture(),'01','VIN',2,0)
        hid=pin_headers.derive(self.root,self.sid)['record_id']
        original=eb.configuration_bytes
        contract=routed.basic.SCHEMA.read_bytes()+b'\n'
        def snapshot(path):
            return contract if Path(path)==routed.basic.SCHEMA else original(path)
        with patch.object(eb,'configuration_bytes',side_effect=snapshot):
            out=routed.reconcile(self.root,self.task,self.response,selected_adapter='interpreted-pin-table-v1',header_record_id=hid)
        self.assertEqual(out['fields'][0]['status'],'source-supported')
        self.assertEqual(out['field_contract_sha256'],hashlib.sha256(contract).hexdigest())
        self.assertNotEqual(out['field_contract_sha256'],kb.file_digest(routed.basic.SCHEMA))


if __name__=='__main__':unittest.main()
