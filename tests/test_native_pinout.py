from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import native_pinout as np
from native_stat_geometry import word


class PinoutTests(unittest.TestCase):
    def setUp(self):
        self.request=dict(schema_version=1,page=1,scope_label='Synthetic package',crop=[0,0,100,100],
                          left_band=[30,40],right_band=[60,70],tolerance=1)
        self.words=[word((31,10,35,14,'1',0,0,0)),word((10,10,20,14,'FB',1,0,0)),
                    word((61,10,65,14,'2',2,0,0)),word((75,10,85,14,'FB',3,0,0)),
                    word((46,45,50,49,'3',4,0,0)),word((43,52,53,56,'GND',5,0,0))]

    def test_repeated_names_and_unpaired_pad(self):
        g=np.pair(self.words,self.request)
        self.assertEqual(g['counts'],dict(rows=2,candidates=2,withheld=0))
        self.assertEqual([r['name'] for r in g['rows']],['FB','FB'])
        self.assertEqual(g['unassigned_words'],[4,5])
        self.assertEqual(g['exposed_pads'],'not-paired')

    def test_duplicate_numbers_withheld_across_sides(self):
        self.words[2]=word((61,10,65,14,'1',2,0,0))
        g=np.pair(self.words,self.request)
        self.assertEqual([r['state'] for r in g['rows']],['duplicate-number']*2)
        self.assertTrue(all(r['name'] is None for r in g['rows']))
        self.assertEqual(g['unassigned_words'],list(range(6)))

    def test_ambiguous_name_or_shared_name_not_matched(self):
        words=self.words+[word((10,11,20,15,'VIN',6,0,0))]
        self.assertEqual(np.pair(words,self.request)['rows'][0]['state'],'unresolved-alignment')
        words=self.words+[word((31,11,35,15,'4',6,0,0))]
        rows=np.pair(words,self.request)['rows']
        self.assertEqual(rows[0]['state'],'unresolved-alignment')
        self.assertEqual(rows[1]['state'],'unresolved-alignment')

    def test_clipped_word_withholds_whole_crop_and_no_mutation(self):
        words=self.words+[word((-1,1,2,5,'NC',6,0,0))]
        before=deepcopy(words)
        g=np.pair(words,self.request)
        self.assertEqual(g['clipped_words'],[6])
        self.assertEqual(g['counts']['candidates'],0)
        self.assertEqual(words,before)

    def test_invalid_bands_tolerance_and_nonfinite_rejected(self):
        for changes in [dict(left_band=[30,80]),dict(right_band=[101,110]),dict(tolerance=0),dict(tolerance=True),dict(tolerance=float('nan'))]:
            with self.assertRaises(Exception):np.pair(self.words,dict(self.request,**changes))
        words=deepcopy(self.words);words[0]['bbox'][0]=float('nan')
        with self.assertRaises(ValueError):np.pair(words,self.request)

    def test_real_pdf_cli_replay_restore_and_forgery(self):
        import pymupdf
        with tempfile.TemporaryDirectory(dir=np.ROOT/'.runtime') as temp:
            base=Path(temp);root=base/'store';path=base/'test.pdf'
            with pymupdf.open() as pdf:
                page=pdf.new_page(width=200,height=200)
                page.insert_text((55,60),'1',fontsize=8)
                page.insert_text((20,60),'NC',fontsize=8)
                page.insert_text((125,60),'2',fontsize=8)
                page.insert_text((145,60),'FB',fontsize=8)
                pdf.save(path)
            source=kb.add(root,path,'test://pinout',kind='datasheet')
            sid=eb.parse_pdf(root,source)['structure_record_id']
            req=dict(self.request,crop=[10,30,180,100],left_band=[54,62],right_band=[124,132])
            rp=base/'request.json';rp.write_bytes(eb.encode(req))
            cmd=[sys.executable,str(np.ROOT/'scripts/native_pinout.py'),'--root',str(root)]
            run=subprocess.run(cmd+['derive','--structure',sid,'--request',str(rp)],capture_output=True,text=True)
            self.assertEqual(run.returncode,0,run.stdout+run.stderr)
            rid=json.loads(run.stdout)['record_id'];before=np.resolve(root,rid)
            self.assertEqual(before['geometry']['counts']['candidates'],2)
            self.assertEqual(np.query(root,rid,'1')['matches'][0]['name'],'NC')
            output=base/'query.json'
            args=cmd+['query','--record',rid,'--number','1','--out',str(output)]
            self.assertEqual(subprocess.run(args,capture_output=True).returncode,0)
            original=output.read_bytes()
            self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0)
            self.assertEqual(output.read_bytes(),original)
            args[-1]=str(root/'untracked.json')
            self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0)
            self.assertFalse((root/'untracked.json').exists())
            forged=deepcopy(before);forged['words'].pop()
            fid=eb.save_artifact(root,forged,'test://forged','pipeline-run',sid)
            with self.assertRaisesRegex(ValueError,'full current replay'):np.resolve(root,fid)
            wrong=eb.save_artifact(root,before,'test://parent','pipeline-run',source)
            with self.assertRaisesRegex(ValueError,'parent mismatch'):np.resolve(root,wrong)
            ev=eb.save_artifact(root,{},'test://eval','evaluation-report',source)
            child=eb.save_artifact(root,before,'test://child','pipeline-run',ev)
            with self.assertRaisesRegex(ValueError,'evaluation-derived'):np.resolve(root,child)
            eb.build_index(root)
            self.assertFalse(any(u.get('record_id')==rid for u in eb.evaluation_snapshot(root)['units']))
            eb.backup(root,base/'backup.zip');restored=base/'restored'
            eb.restore(base/'backup.zip',restored);eb.build_index(restored)
            self.assertEqual(np.resolve(restored,rid),before)
            self.assertTrue(eb.doctor(restored)['ok'])
            kb.add(root,path,'test://revision',kind='datasheet',supersedes=[source])
            with self.assertRaisesRegex(ValueError,'inactive'):np.resolve(root,rid)


if __name__=='__main__':unittest.main()
