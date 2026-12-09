"""Module v3 replays exact package-column pin evidence and propagates its limits."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import module_evidence as me
import package_pins as pp
from test_module_evidence import create_fixture


def package_table():
    rows=[['No. (VFDFPN)','No. (HSOP)','Type','Description'],
          ['1 - 2','1','OUT','Output'],['3','2','EN','Enable'],['','','Exposed pad','Read note']]
    xs=[0,80,160,240,400]
    return dict(id='package-module-table',bbox=[0,0,400,80],rows=rows,
                row_cells=[[[xs[c],r*20,xs[c+1],(r+1)*20] for c in range(4)] for r in range(4)],
                header=dict(external=False,bbox=[0,0,400,20],names=rows[0].copy()))


class ModulePackagePinConsumptionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name);self.f=create_fixture(self.base);self.root=self.f['root']
        original=self.f['assertions']['structure_record_id'];doc,_=eb.load_structure(self.root,original)
        old,source_path=eb.load_record(self.root,self.f['source_id'])
        source=kb.add(self.root,source_path,'test://module/package-source',kind='datasheet',
                      metadata={'manufacturer':'Synthetic','mpn':'TEST-MODULE','revision':'A'})
        doc['source_record_id']=source;doc['source_sha256']=old['sha256']
        doc['pages'][0]['tables']=[package_table()]
        self.sid=eb.save_artifact(self.root,doc,'test://module/package-structure','document-structure',source)
        self.report_result=pp.export(self.root,self.sid,'HSOP',self.base/'package-fields.json',self.base/'package-report.json')
        self.payload=eb.read_json(self.base/'package-fields.json')
        self.fid=eb.import_assertions(self.root,self.base/'package-fields.json')['record_id']
        self.plan=copy.deepcopy(self.f['plan']);self.plan['schema_version']=3;self.plan['binding_id']='module-package-v3'
        self.plan['links'][0].update(field_record_id=self.fid,field_index=0,pin_id=None,pin_proposal_record_id=self.report_result['run_record_id'])
        self.plan['links'][0]['identity_properties']['package']=None

    def build(self):return me.build_packet(self.root,eb.encode(self.plan))

    def test_package_rows_bound_and_only_selected_package_rows_propagated(self):
        packet=self.build();guard=packet['associations'][0]['pin_consumption']
        self.assertEqual(packet['schema_version'],3)
        self.assertEqual(guard['state'],'bound-candidate')
        self.assertEqual(guard['completeness'],'not-proven')
        self.assertEqual([r['state'] for r in guard['row_states']],['candidate','candidate','unresolved-identifier'])
        self.assertTrue(all(r['page']==1 for r in guard['row_states']))
        self.assertIn(self.report_result['run_record_id'],{d['record_id'] for d in packet['dependencies']})
        self.assertEqual(guard['design_use'],'not-authorized')

    def test_report_adapter_mismatch_and_partial_field_set_rejected(self):
        self.plan['links'][0]['pin_id']=None
        self.plan['schema_version']=2
        with self.assertRaisesRegex(ValueError,'requires interpreted'):self.build()
        self.plan['schema_version']=3
        self.plan['links'][0]['pin_id']=None
        altered=copy.deepcopy(self.payload);altered['fields'].pop()
        path=self.base/'partial.json';path.write_bytes(eb.encode(altered));record=eb.import_assertions(self.root,path)
        self.plan['links'][0]['field_record_id']=record['record_id']
        with self.assertRaisesRegex(ValueError,'complete pin proposal'):self.build()

    def test_replay_restore_and_supersession(self):
        path=self.base/'plan.json';path.write_bytes(eb.encode(self.plan));archived=me.import_packet(self.root,path)
        before=me.resolve_packet(self.root,archived['packet_record_id'])
        eb.backup(self.root,self.base/'backup.zip');restored=self.base/'restored';eb.restore(self.base/'backup.zip',restored)
        self.assertEqual(before,me.resolve_packet(restored,archived['packet_record_id']))
        kb.add(self.root,self.base/'package-report.json','test://replacement-package-report',kind='pipeline-run',supersedes=[self.report_result['run_record_id']])
        with self.assertRaisesRegex(ValueError,'superseded'):me.resolve_packet(self.root,archived['packet_record_id'])


if __name__=='__main__':unittest.main()
