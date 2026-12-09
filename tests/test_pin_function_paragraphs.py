"""Paragraph candidates retain variants/continuations without inventing pinouts."""
from copy import deepcopy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import pin_function_paragraphs as pf


class ParagraphTests(unittest.TestCase):
    def setUp(self):
        import pymupdf
        self.tmp = tempfile.TemporaryDirectory(dir=pf.ROOT/'.runtime')
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        self.root = self.base/'store'
        path = self.base/'synthetic.pdf'
        with pymupdf.open() as pdf:
            page = pdf.new_page()
            for y, text in [(40,'HEADER'), (80,'PIN FUNCTIONS'), (120,'VIN: Supply input.'),
                            (170,'FB (VARIANT-A ONLY): Feedback. For VARIANT-B read VOUT.'),
                            (220,'continued description without a name prefix'), (270,'GND: Exposed pad.'),
                            (320,'NC: Do not connect; name only, not connectivity permission.')]:
                page.insert_text((40,y),text,fontsize=9)
            pdf.save(path)
        self.source = kb.add(self.root,path,'test://paragraphs',kind='datasheet',
                             metadata=dict(manufacturer='Synthetic',device_family='A/B'))
        self.sid = eb.parse_pdf(self.root,self.source)['structure_record_id']
        self.doc,_ = eb.load_structure(self.root,self.sid)
        self.request = dict(schema_version=1,page=1,heading_block_id=self.doc['pages'][0]['blocks'][1]['id'])
        self.request_path = self.base/'request.json'
        self.request_path.write_bytes(eb.encode(self.request))

    def derive(self):
        return pf.derive(self.root,self.sid,self.request_path)['record_id']

    def test_names_raw_qualifiers_continuation_and_nc_not_pinout(self):
        value=pf.propose(self.root,self.sid,self.request)
        self.assertEqual(value['counts'],dict(blocks=7,candidates=4,duplicates=0,uninterpreted=3))
        self.assertEqual([r['text'] for r in value['blocks']], [b['text'] for b in self.doc['pages'][0]['blocks']])
        self.assertEqual(value['blocks'][3]['qualifier'],'(VARIANT-A ONLY)')
        self.assertEqual(value['blocks'][4]['state'],'uninterpreted')
        self.assertTrue(all(r['number'] is None for r in value['blocks']))
        self.assertEqual(value['blocks'][6]['name'],'NC')
        rid=self.derive()
        result=pf.query(self.root,rid,'FB')
        self.assertEqual(result['matches'][0]['text'],self.doc['pages'][0]['blocks'][3]['text'])
        self.assertEqual(len(result['page_context']),7)
        self.assertEqual(result['pin_numbers'],'not-extracted')
        self.assertEqual(result['design_use'],'not-authorized')
        self.assertEqual(pf.query(self.root,rid,'fb')['matches'],[])

    def test_explicit_heading_page_and_request_must_agree(self):
        for req in [dict(self.request,page=2),dict(self.request,heading_block_id='missing'),
                    dict(self.request,heading_block_id=self.doc['pages'][0]['blocks'][0]['id'])]:
            with self.assertRaises(ValueError):pf.propose(self.root,self.sid,req)
        self.request_path.write_text('{"page":1,"page":2}',encoding='utf-8')
        count=len(kb.read_records(self.root))
        with self.assertRaises(ValueError):self.derive()
        self.assertEqual(len(kb.read_records(self.root)),count)

    def test_duplicate_names_are_withheld_without_merging(self):
        doc=deepcopy(self.doc)
        doc['pages'][0]['blocks'][3]['text']='VIN: Another variant description.'
        sid=eb.save_artifact(self.root,doc,'test://duplicate-structure','document-structure',self.source)
        value=pf.propose(self.root,sid,self.request)
        self.assertEqual(value['counts']['duplicates'],2)
        self.assertEqual([r['state'] for r in value['blocks'] if r['name']=='VIN'],['duplicate-name']*2)

    def test_forged_reports_wrong_parent_evaluation_and_supersession_rejected(self):
        rid=self.derive()
        value=pf.resolve(self.root,rid)
        value['blocks'].pop()
        forged=eb.save_artifact(self.root,value,'test://forged','pipeline-run',self.sid)
        with self.assertRaisesRegex(ValueError,'complete current replay'):pf.resolve(self.root,forged)
        wrong=eb.save_artifact(self.root,value,'test://wrong-parent','pipeline-run',self.source)
        with self.assertRaisesRegex(ValueError,'parent mismatch'):pf.resolve(self.root,wrong)
        eval_id=eb.save_artifact(self.root,{},'test://eval','evaluation-report',self.source)
        child=eb.save_artifact(self.root,value,'test://child','pipeline-run',eval_id)
        with self.assertRaisesRegex(ValueError,'evaluation-derived'):pf.resolve(self.root,child)
        _,path=eb.load_record(self.root,self.source)
        kb.add(self.root,path,'test://replacement',kind='datasheet',supersedes=[self.source])
        with self.assertRaisesRegex(ValueError,'inactive'):pf.resolve(self.root,rid)

    def test_cli_archive_restore_and_diagnostic_not_searchable(self):
        run=subprocess.run([sys.executable,str(pf.ROOT/'scripts/pin_function_paragraphs.py'),
                            '--root',str(self.root),'derive','--structure',self.sid,'--request',str(self.request_path)],
                           capture_output=True,text=True)
        self.assertEqual(run.returncode,0,run.stdout+run.stderr)
        result=kb.read_json_from_bytes(run.stdout.encode())
        rid=result['record_id']
        before=pf.resolve(self.root,rid)
        eb.build_index(self.root)
        self.assertFalse(any(u.get('record_id')==rid for u in eb.evaluation_snapshot(self.root)['units']))
        eb.backup(self.root,self.base/'backup.zip')
        restored=self.base/'restored'
        eb.restore(self.base/'backup.zip',restored)
        eb.build_index(restored)
        self.assertEqual(before,pf.resolve(restored,rid))
        self.assertTrue(eb.doctor(restored)['ok'])
        output=self.base/'result.json'
        cmd=[sys.executable,str(pf.ROOT/'scripts/pin_function_paragraphs.py'),'--root',str(restored),
             'query','--record',rid,'--name','VIN','--out',str(output)]
        self.assertEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        raw=output.read_bytes()
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertEqual(output.read_bytes(),raw)
        cmd[-1]=str(restored/'untracked.json')
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertFalse((restored/'untracked.json').exists())


if __name__=='__main__':unittest.main()
