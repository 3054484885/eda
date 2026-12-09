"""Replay and row completeness failures must survive pin field generation."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import pin_headers as ph
import interpreted_pins as ip
import kb
from test_pin_headers import table_fixture
from verify_pin_candidates import create_case


class InterpretedPinsTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name);self.root=self.base/'store'
        _,self.doc,self.source=create_case(self.root,self.base)

    def case(self, change=None, second=False):
        doc=copy.deepcopy(self.doc);t=table_fixture()
        if change: change(t)
        doc['pages'][0]['tables']=[t]
        if second:
            other=copy.deepcopy(t);other['id']='second'
            doc['pages'][0]['tables'].append(other)
        sid=eb.save_artifact(self.root,doc,'test://interpreted/structure','document-structure',self.source)
        return sid,ph.derive(self.root,sid)['record_id']

    def test_exact_pin_unresolved_pad_and_unknown_import_resolve(self):
        sid,hid=self.case()
        payload,report=ip.propose(self.root,hid,['9'])
        self.assertEqual(report['counts'],{'known':1,'unknown':1,'interpreted_tables':1})
        self.assertEqual([f['entity']['pin'] for f in payload['fields']],['01','9'])
        self.assertEqual(payload['fields'][1]['value_state'],'unknown')
        self.assertEqual([r['state'] for r in report['tables'][0]['rows']],['candidate','unresolved-identifier'])
        self.assertEqual(report['completeness'],'not-proven')
        self.assertTrue(any('Exposed pad' in a['quote'] for a in payload['fields'][0]['supporting_evidence']))
        out=self.base/'fields.json';out.write_bytes(eb.encode(payload))
        imported=eb.import_assertions(self.root,out)
        self.assertTrue(all(c['semantic_check']['state'] in ('unknown','requires-review') for c in imported['semantic_checks']))
        eb.build_index(self.root)
        found=eb.fields(self.root,{'pin':'01'})['results']
        self.assertEqual(len(found),1)
        eb.resolve(self.root,found[0]['chunk_id'])
        self.assertTrue(eb.doctor(self.root)['ok'])
        self.assertEqual(eb.load_structure(self.root,sid)[0]['pages'][0]['tables'][0]['rows'][-1][1],'')

    def test_literal_nc_and_null_identifier_preserved(self):
        _,hid=self.case(lambda t:(t['rows'][2].__setitem__(0,'NC'),t['rows'][3].__setitem__(1,None)))
        payload,report=ip.propose(self.root,hid)
        self.assertEqual(payload['fields'][0]['value'],'NC')
        self.assertEqual(payload['fields'][0]['value_state'],'known')
        self.assertIsNone(report['tables'][0]['rows'][-1]['raw_cells'][1])

    def test_compound_or_nontext_identifier_withholds_table(self):
        for pin in ('1-2','1,2','EP',True,1,{'pin':'2'}):
            with self.subTest(pin=pin):
                _,hid=self.case(lambda t:t['rows'][3].__setitem__(1,pin))
                payload,report=ip.propose(self.root,hid,['01'])
                self.assertEqual(report['counts']['known'],0)
                self.assertEqual(payload['fields'][0]['value_state'],'unknown')
                self.assertEqual(report['tables'][0]['rows'][0]['state'],'table-withheld')

    def test_duplicate_with_invalid_name_still_withheld(self):
        _,hid=self.case(lambda t:(t['rows'][3].__setitem__(1,'01'),t['rows'][3].__setitem__(0,'')))
        payload,report=ip.propose(self.root,hid)
        self.assertIsNone(payload)
        self.assertEqual(report['tables'][0]['rows'][0]['state'],'duplicate-pin')
        _,hid=self.case(second=True)
        self.assertEqual(ip.propose(self.root,hid)[1]['counts']['known'],0)

    def test_name_and_geometry_failures_keep_raw_rows(self):
        for change in (lambda t:t['rows'][2].__setitem__(0,'VIN\nGND'),
                       lambda t:t['row_cells'][2][0].__setitem__(2,110)):
            _,hid=self.case(change)
            payload,report=ip.propose(self.root,hid)
            self.assertIsNone(payload)
            self.assertEqual(len(report['tables'][0]['rows']),2)
            self.assertIn(report['tables'][0]['rows'][0]['state'],('invalid-name','ambiguous-geometry'))

    def test_rehashed_header_forgery_and_wrong_parent_rejected(self):
        sid,hid=self.case();record,path=eb.load_record(self.root,hid)
        for key,value in (('implementation_sha256','0'*64),('tables',[])):
            report=eb.read_json(path);report[key]=value
            forged=eb.save_artifact(self.root,report,'test://forged/'+key,'pipeline-run',sid)
            with self.assertRaisesRegex(ValueError,'replay'):ip.propose(self.root,forged)
        report=eb.read_json(path)
        wrong=eb.save_artifact(self.root,report,'test://wrong-parent','pipeline-run',self.source)
        with self.assertRaisesRegex(ValueError,'parent'):ip.propose(self.root,wrong)

    def test_wrong_record_requested_pin_and_output_collisions_rejected(self):
        _,hid=self.case()
        with self.assertRaises(ValueError):ip.propose(self.root,self.source)
        for requested in (['1','1'],[' 1'],[True]):
            with self.assertRaises(ValueError):ip.propose(self.root,hid,requested)
        out=self.base/'out.json';out.write_text('keep')
        with self.assertRaises(ValueError):ip.export(self.root,hid,out,self.base/'report.json')
        self.assertEqual(out.read_text(),'keep')
        with self.assertRaises(ValueError):ip.export(self.root,hid,self.root/'out.json',self.base/'report.json')

    def test_export_run_exclusion_and_replay(self):
        _,hid=self.case()
        result=ip.export(self.root,hid,self.base/'fields.json',self.base/'report.json')
        record,_=eb.load_record(self.root,result['run_record_id'])
        self.assertEqual(record['derived_from'],hid)
        self.assertEqual(record['kind'],'pipeline-run')
        eb.build_index(self.root)
        self.assertNotIn(record['record_id'],{u['record_id'] for u in eb.evaluation_snapshot(self.root)['units']})
        self.assertEqual(eb.encode(ip.propose(self.root,hid)[0]),(self.base/'fields.json').read_bytes())

    def test_superseded_source_and_evaluation_ancestry_rejected(self):
        _,hid=self.case()
        new=self.base/'new.txt';new.write_text('New source revision')
        kb.add(self.root,new,'test://new-source',kind='datasheet',supersedes=[self.source])
        with self.assertRaisesRegex(ValueError,'inactive'):ip.propose(self.root,hid)
        label=eb.save_artifact(self.root,{'label':'must not train'},'test://labels','evaluation-report',self.source)
        pdf=self.base/'pin-table.pdf'
        source=kb.add(self.root,pdf,'test://evaluation-derived-source',kind='datasheet',derived_from=label)
        parsed=eb.parse_pdf(self.root,source)
        doc,_=eb.load_structure(self.root,parsed['structure_record_id'])
        doc['pages'][0]['tables']=[table_fixture()]
        sid=eb.save_artifact(self.root,doc,'test://evaluation-structure','document-structure',source)
        hid=ph.derive(self.root,sid)['record_id']
        with self.assertRaisesRegex(ValueError,'evaluation-derived'):ip.propose(self.root,hid)


if __name__=='__main__':unittest.main()
