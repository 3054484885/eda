from copy import deepcopy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import ordering_candidates as oc


class OrderingTests(unittest.TestCase):
    def setUp(self):
        import pymupdf
        self.tmp=tempfile.TemporaryDirectory(dir=oc.ROOT/'.runtime');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name);self.root=self.base/'store';self.path=self.base/'source.pdf'
        with pymupdf.open() as pdf:
            p=pdf.new_page(width=600,height=300)
            data=[['CODE','REEL','PACKAGE'],['A#PBF','A#TRPBF','MSOP10'],['B#PBF','B#TRPBF','MSOP16']]
            for x in (30,200,370,540):p.draw_line((x,30),(x,150))
            for y in (30,70,110,150):p.draw_line((30,y),(540,y))
            for r,row in enumerate(data):
                for c,text in enumerate(row):p.insert_text((40+c*170,55+r*40),text,fontsize=9)
            pdf.save(self.path)
        self.source=kb.add(self.root,self.path,'test://ordering',kind='datasheet')
        self.sid=eb.parse_pdf(self.root,self.source)['structure_record_id']
        self.req=dict(schema_version=1,headers=['CODE','REEL','PACKAGE'],code_columns=[0,1],package_column=2)
        self.rp=self.base/'request.json';self.rp.write_bytes(eb.encode(self.req))

    def derive(self):return oc.derive(self.root,self.sid,self.rp)['record_id']

    def test_exact_codes_keep_suffixes_and_full_rows(self):
        rid=self.derive();v=oc.resolve(self.root,rid)
        self.assertEqual(v['counts'],dict(tables=1,rows=4,candidates=4))
        self.assertEqual(oc.query(self.root,rid,'A#PBF')['matches'][0]['package_description'],'MSOP10')
        self.assertEqual(oc.query(self.root,rid,'A')['matches'],[])
        self.assertEqual(oc.query(self.root,rid,'a#PBF')['matches'],[])
        self.assertEqual(v['applicability'],'not-evaluated')
        eb.resolve_anchor(self.root,v['rows'][0]['evidence'])

    def test_duplicate_blank_and_compound_not_promoted(self):
        doc,_=eb.load_structure(self.root,self.sid)
        t=doc['pages'][0]['tables'][0]
        t['rows'][2]=['A#PBF','B / C',None]
        sid=eb.save_artifact(self.root,doc,'test://modified','document-structure',self.source)
        v=oc.propose(self.root,sid,self.req)
        # Invalid package blocks that row; first row remains candidate.
        self.assertEqual([r['state'] for r in v['rows']],['ordering-candidate','ordering-candidate','unresolved','unresolved'])
        t['rows'][2]=['A#PBF','B#TRPBF','MSOP16']
        sid=eb.save_artifact(self.root,doc,'test://duplicate','document-structure',self.source)
        v=oc.propose(self.root,sid,self.req)
        self.assertEqual([r['state'] for r in v['rows'] if r['code']=='A#PBF'],['duplicate-code']*2)

    def test_request_and_internal_headers(self):
        for changes in [dict(code_columns=[0,0]),dict(package_column=0),dict(code_columns=[9]),dict(code_columns=[True])]:
            with self.assertRaises(Exception):oc.propose(self.root,self.sid,dict(self.req,**changes))
        v=oc.propose(self.root,self.sid,dict(self.req,headers=['NOT','THE','HEADER']))
        self.assertEqual(v['counts']['candidates'],0)
        self.rp.write_text('{"headers":[],"headers":[]}',encoding='utf-8')
        with self.assertRaises(ValueError):self.derive()

    def test_unrelated_headerless_tables_do_not_hide_ordering_table(self):
        doc,_=eb.load_structure(self.root,self.sid)
        table=doc['pages'][0]['tables'][0]
        unrelated=deepcopy(table)
        unrelated['id']='p1-headerless'
        unrelated['header']=None
        doc['pages'][0]['tables'].insert(0,unrelated)
        sid=eb.save_artifact(self.root,doc,'test://mixed-headerless','document-structure',self.source)
        self.assertEqual(oc.propose(self.root,sid,self.req)['counts'],dict(tables=1,rows=4,candidates=4))
        table['header']=None
        sid=eb.save_artifact(self.root,doc,'test://all-headerless','document-structure',self.source)
        self.assertEqual(oc.propose(self.root,sid,self.req)['counts'],dict(tables=0,rows=0,candidates=0))

    def test_cli_restore_forgery_output_and_inactive(self):
        cmd=[sys.executable,str(oc.ROOT/'scripts/ordering_candidates.py'),'--root',str(self.root)]
        r=subprocess.run(cmd+['derive','--structure',self.sid,'--request',str(self.rp)],capture_output=True,text=True)
        self.assertEqual(r.returncode,0,r.stdout+r.stderr)
        rid=kb.read_json_from_bytes(r.stdout.encode())['record_id'];before=oc.resolve(self.root,rid)
        bad=deepcopy(before);bad['rows'].pop()
        fid=eb.save_artifact(self.root,bad,'test://forged','pipeline-run',self.sid)
        with self.assertRaisesRegex(ValueError,'full current replay'):oc.resolve(self.root,fid)
        eb.build_index(self.root)
        self.assertFalse(any(u.get('record_id')==rid for u in eb.evaluation_snapshot(self.root)['units']))
        eb.backup(self.root,self.base/'backup.zip');restored=self.base/'restored'
        eb.restore(self.base/'backup.zip',restored);eb.build_index(restored)
        self.assertEqual(oc.resolve(restored,rid),before);self.assertTrue(eb.doctor(restored)['ok'])
        output=self.base/'query.json'
        args=cmd+['query','--record',rid,'--code','A#PBF','--out',str(output)]
        self.assertEqual(subprocess.run(args,capture_output=True).returncode,0)
        raw=output.read_bytes();self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0);self.assertEqual(output.read_bytes(),raw)
        args[-1]=str(self.root/'untracked.json');self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0)
        kb.add(self.root,self.path,'test://new',kind='datasheet',supersedes=[self.source])
        with self.assertRaisesRegex(ValueError,'inactive'):oc.resolve(self.root,rid)


if __name__=='__main__':unittest.main()
