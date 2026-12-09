from copy import deepcopy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import native_pinout as np
import pin_function_paragraphs as pf
import pin_function_links as links


class LinkTests(unittest.TestCase):
    def setUp(self):
        import pymupdf
        self.tmp=tempfile.TemporaryDirectory(dir=links.ROOT/'.runtime');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name);self.root=self.base/'store';self.path=self.base/'source.pdf'
        with pymupdf.open() as pdf:
            page=pdf.new_page(width=200,height=200)
            for pos,text in [((55,60),'1'),((20,60),'FB'),((125,60),'2'),((145,60),'FB'),((55,80),'3'),((20,80),'NC')]:
                page.insert_text(pos,text,fontsize=8)
            page=pdf.new_page(width=400,height=400)
            for y,text in [(40,'PIN FUNCTIONS'),(80,'FB (VARIANT-A ONLY): Feedback, not for VARIANT-B.'),(120,'SYNC: Mode control.'),(150,'GND: Exposed pad.')]:page.insert_text((20,y),text,fontsize=8)
            pdf.save(self.path)
        self.source=kb.add(self.root,self.path,'test://source',kind='datasheet')
        self.sid=eb.parse_pdf(self.root,self.source)['structure_record_id']
        doc,_=eb.load_structure(self.root,self.sid)
        req=dict(schema_version=1,page=1,scope_label='Declared variant',crop=[10,30,180,100],left_band=[54,62],right_band=[124,132],tolerance=1)
        rp=self.base/'pins.json';rp.write_bytes(eb.encode(req));self.pid=np.derive(self.root,self.sid,rp)['record_id']
        req=dict(schema_version=1,page=2,heading_block_id=doc['pages'][1]['blocks'][0]['id'])
        rp=self.base/'functions.json';rp.write_bytes(eb.encode(req));self.fid=pf.derive(self.root,self.sid,rp)['record_id']

    def test_same_name_multiple_pins_raw_qualifier_and_missing(self):
        v=links.build(self.root,self.pid,self.fid)
        self.assertEqual(v['counts'],dict(rows=3,linked=2,withheld=1))
        rows={r['number']:r for r in v['links']}
        self.assertEqual(rows['1']['paragraph_blocks'],rows['2']['paragraph_blocks'])
        self.assertEqual(rows['3']['state'],'description-missing')
        self.assertEqual(v['paragraphs']['blocks'][1]['qualifier'],'(VARIANT-A ONLY)')
        self.assertEqual(len(v['unmatched_paragraph_blocks']),2)
        self.assertEqual(v['applicability'],'not-evaluated')
        self.assertEqual(v['design_use'],'not-authorized')
        self.assertEqual(len(v['dependencies']),4)

    def test_different_source_revision_rejected(self):
        source=kb.add(self.root,self.path,'test://other',kind='datasheet',metadata={'revision':'B'})
        sid=eb.parse_pdf(self.root,source)['structure_record_id']
        doc,_=eb.load_structure(self.root,sid)
        rp=self.base/'other.json';rp.write_bytes(eb.encode(dict(schema_version=1,page=2,heading_block_id=doc['pages'][1]['blocks'][0]['id'])))
        fid=pf.derive(self.root,sid,rp)['record_id']
        with self.assertRaisesRegex(ValueError,'Same source revision'):links.build(self.root,self.pid,fid)

    def test_duplicate_paragraph_names_not_linked(self):
        doc,_=eb.load_structure(self.root,self.sid)
        doc['pages'][1]['blocks'][2]['text']='FB: Other variant description.'
        sid=eb.save_artifact(self.root,doc,'test://changed-structure','document-structure',self.source)
        rp=self.base/'duplicates.json';rp.write_bytes(eb.encode(dict(schema_version=1,page=2,heading_block_id=doc['pages'][1]['blocks'][0]['id'])))
        fid=pf.derive(self.root,sid,rp)['record_id']
        v=links.build(self.root,self.pid,fid)
        self.assertEqual(v['counts']['linked'],0)
        self.assertEqual(v['links'][0]['state'],'description-ambiguous')
        self.assertEqual(len(v['links'][0]['paragraph_blocks']),2)

    def test_archive_cli_restore_forgery_and_all_dependencies(self):
        rid=links.derive(self.root,self.pid,self.fid)['record_id'];before=links.resolve(self.root,rid)
        forged=deepcopy(before);forged['links'][0]['state']='description-missing'
        fid=eb.save_artifact(self.root,forged,'test://forged','pipeline-run',self.pid)
        with self.assertRaisesRegex(ValueError,'full current replay'):links.resolve(self.root,fid)
        eb.build_index(self.root)
        self.assertFalse(any(u.get('record_id')==rid for u in eb.evaluation_snapshot(self.root)['units']))
        eb.backup(self.root,self.base/'backup.zip');restored=self.base/'restored'
        eb.restore(self.base/'backup.zip',restored);eb.build_index(restored)
        self.assertEqual(links.resolve(restored,rid),before);self.assertTrue(eb.doctor(restored)['ok'])
        output=self.base/'out.json'
        cmd=[sys.executable,str(links.ROOT/'scripts/pin_function_links.py'),'--root',str(restored),'query','--record',rid,'--number','1','--out',str(output)]
        self.assertEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        raw=output.read_bytes();self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0);self.assertEqual(output.read_bytes(),raw)
        cmd[-1]=str(restored/'untracked.json');self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        # The second parent is not in derived_from: its own active check is essential.
        _,path=eb.load_record(self.root,self.fid)
        kb.add(self.root,path,'test://supersede-functions',kind='pipeline-run',supersedes=[self.fid])
        with self.assertRaisesRegex(ValueError,'inactive'):links.resolve(self.root,rid)


if __name__=='__main__':unittest.main()
