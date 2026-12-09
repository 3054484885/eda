from copy import deepcopy
from pathlib import Path
import subprocess
import sys
import unittest
import pymupdf

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import catalog_packages as cp
import ordering_candidates as oc
import mechanical_drawing as md
import test_catalog_packages as fixtures

REF='(Reference LTC DWG # 05-08-1664 Rev I)'


class MechanicalTests(unittest.TestCase):
    def setUp(self):
        self.fixture=fixtures.CatalogTests();self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        self.base=self.fixture.base;self.root=self.fixture.root
        self.prepare_manual([REF])
        self.drawing=self.base/'drawing.pdf';self.pdf(self.drawing,[REF])
        self.source=kb.add(self.root,self.drawing,'https://www.analog.com/package.pdf',kind='document')

    def pdf(self,path,lines):
        with pymupdf.open() as doc:
            p=doc.new_page()
            for i,line in enumerate(lines):p.insert_text((30,60+i*25),line,fontsize=10)
            doc.save(path)

    def prepare_manual(self,lines):
        path=self.base/('manual-'+str(len(list(self.base.glob('manual-*.pdf'))))+'.pdf')
        with pymupdf.open(self.fixture.fixture.path) as doc:
            p=doc.new_page()
            for i,line in enumerate(lines):p.insert_text((30,60+i*25),line,fontsize=10)
            doc.save(path)
        self.manual=kb.add(self.root,path,'test://manual/'+path.name,kind='datasheet')
        sid=eb.parse_pdf(self.root,self.manual,previews=False)['structure_record_id']
        order=oc.derive(self.root,sid,self.fixture.fixture.rp)['record_id']
        self.catalog=cp.derive(self.root,self.fixture.source,order)['record_id']

    def test_reference_identity_original_pages_and_no_electrical_inference(self):
        rid=md.derive(self.root,self.catalog,'A#PBF',self.source)['record_id']
        v=md.resolve(self.root,rid)
        self.assertEqual(v['state'],'unique-reference-candidate')
        self.assertEqual(v['reference_links'][0]['datasheet_references'][0]['page'],2)
        self.assertEqual(v['drawing']['references'][0]['quote'],REF)
        self.assertTrue(v['drawing']['pages'][0]['words'])
        self.assertEqual(v['geometry'],'not-compared');self.assertEqual(v['applicability'],'not-evaluated')
        v['drawing']['pages'].clear();self.assertTrue(md.resolve(self.root,rid)['drawing']['pages'])

    def test_revision_missing_multiple_and_duplicate_manual_references(self):
        for lines in [[],[REF.replace('Rev I','Rev J')],[REF,REF]]:
            self.prepare_manual(lines)
            v=md.build(self.root,self.catalog,'A#PBF',self.source)
            self.assertEqual(v['state'],'withheld')
        path=self.base/'multi.pdf';self.pdf(path,[REF,REF])
        source=kb.add(self.root,path,'https://www.analog.com/package.pdf',kind='document')
        self.prepare_manual([REF])
        self.assertEqual(md.build(self.root,self.catalog,'A#PBF',source)['state'],'withheld')

    def test_uri_parent_and_exact_code_guards(self):
        wrong=kb.add(self.root,self.drawing,'https://www.analog.com/wrong.pdf',kind='document')
        with self.assertRaisesRegex(ValueError,'URI differs'):md.build(self.root,self.catalog,'A#PBF',wrong)
        with self.assertRaisesRegex(ValueError,'Unique exact'):md.build(self.root,self.catalog,'A',self.source)
        derived=eb.save_artifact(self.root,{'data':1},'https://www.analog.com/package.pdf','document',self.manual)
        with self.assertRaisesRegex(ValueError,'Original mechanical'):md.build(self.root,self.catalog,'A#PBF',derived)

    def test_forgery_dependency_restore_and_report_isolation(self):
        rid=md.derive(self.root,self.catalog,'A#PBF',self.source)['record_id'];v=md.resolve(self.root,rid)
        forged=deepcopy(v);forged['drawing']['pages'][0]['text']='forged'
        bad=eb.save_artifact(self.root,forged,'test://forged-mechanical','pipeline-run',self.catalog)
        with self.assertRaisesRegex(ValueError,'full current replay'):md.resolve(self.root,bad)
        wrong=eb.save_artifact(self.root,v,'test://wrong-mechanical','pipeline-run',self.source)
        with self.assertRaisesRegex(ValueError,'parent mismatch'):md.resolve(self.root,wrong)
        eb.build_index(self.root);self.assertFalse(any(u.get('record_id')==rid for u in eb.evaluation_snapshot(self.root)['units']))
        eb.backup(self.root,self.base/'backup.zip');restored=self.base/'restored';eb.restore(self.base/'backup.zip',restored)
        eb.build_index(restored);self.assertTrue(eb.doctor(restored)['ok']);self.assertEqual(md.resolve(restored,rid),v)
        kb.add(self.root,self.drawing,'test://new-mechanical',kind='document',supersedes=[self.source])
        with self.assertRaisesRegex(ValueError,'inactive'):md.resolve(self.root,rid)
        kb.add(restored,self.fixture.html,self.fixture.URI,kind='pipeline-run',metadata={'role':'catalog-page-html-v1'},supersedes=[self.fixture.source])
        with self.assertRaisesRegex(ValueError,'inactive'):md.resolve(restored,rid)

    def test_cli_output_protection_and_bad_pdf(self):
        cmd=[sys.executable,str(md.ROOT/'scripts/mechanical_drawing.py'),'--root',str(self.root)]
        r=subprocess.run(cmd+['derive','--catalog',self.catalog,'--code','A#PBF','--source',self.source],capture_output=True,text=True)
        self.assertEqual(r.returncode,0,r.stdout+r.stderr);rid=kb.read_json_from_bytes(r.stdout.encode())['record_id']
        out=self.base/'resolved.json';args=cmd+['resolve','--record',rid,'--out',str(out)]
        self.assertEqual(subprocess.run(args,capture_output=True).returncode,0)
        original=out.read_bytes();self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0);self.assertEqual(out.read_bytes(),original)
        args[-1]=str(self.root/'unsafe.json');self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0)
        broken=self.base/'broken.pdf';broken.write_bytes(b'not a PDF')
        with self.assertRaises(Exception):md.references(broken)


if __name__=='__main__':unittest.main()
