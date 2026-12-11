import copy
from pathlib import Path
import sys,tempfile,unittest
import numpy as np
import pymupdf
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import reference_strokes as stroke


class StrokeTests(unittest.TestCase):
    def test_gap_not_repaired_and_crossing_not_electrical(self):
        image=np.full((80,100),255,dtype=np.uint8)
        image[20,5:40]=0;image[20,42:90]=0;image[5:65,60]=0
        out=stroke.extract(image)
        horizontal=[s for s in out['strokes'] if s['axis']=='horizontal']
        self.assertEqual(len(horizontal),2)
        self.assertEqual(len(out['contacts']),1)
        self.assertEqual(out['contacts'][0]['electrical_connection'],'unknown')
        self.assertNotIn('nets',out)

    def test_wrong_types_and_resource_budgets_refused(self):
        for image in [np.zeros((2,2),dtype=float),np.zeros((0,2),dtype=np.uint8),np.zeros((2049,2049),dtype=np.uint8)]:
            with self.assertRaises(ValueError):stroke.extract(image)

    def test_grey_line_background_and_symbol_outline_remain_observations(self):
        image=np.full((80,100),245,dtype=np.uint8)
        image[20,5:90]=200
        image[35,20:60]=0;image[60,20:60]=0
        image[35:61,20]=0;image[35:61,59]=0
        out=stroke.extract(image)
        self.assertEqual(len(out['strokes']),5)
        self.assertEqual(len(out['contacts']),4)
        self.assertTrue(all(c['electrical_connection']=='unknown' for c in out['contacts']))
        self.assertNotIn('components',out)

    def test_raster_pdf_replay_tamper_and_source_replacement(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp);self.assertEqual(folder.drive.upper(),'D:');root=folder/'store'
            image=np.full((80,100),255,dtype=np.uint8);image[30,8:90]=0
            pix=pymupdf.Pixmap(pymupdf.csGRAY,100,80,image.tobytes(),False)
            source=folder/'source.pdf'
            with pymupdf.open() as doc:
                page=doc.new_page(width=100,height=80);page.insert_image(page.rect,pixmap=pix);doc.save(source)
            sid=kb.add(root,source,'test://raster-strokes',kind='document')
            rid=stroke.derive(root,sid,1,[0,0,100,80])['record_id']
            resolved=stroke.resolve(root,rid)
            self.assertTrue(resolved['strokes']);self.assertEqual(resolved['design_use'],'not-authorized')
            self.assertEqual(eb.load_record(root,rid)[0]['license'],'unknown')
            wrong=eb.save_artifact(root,resolved,'test://wrong-role','pipeline-run',sid,metadata={'role':'other'})
            with self.assertRaisesRegex(ValueError,'role required'):stroke.resolve(root,wrong)
            bad=copy.deepcopy(resolved);bad['strokes'][0]['pdf_bbox'][0]+=1
            forged=eb.save_artifact(root,bad,'test://forged-strokes','pipeline-run',sid,metadata={'role':stroke.ROLE})
            with self.assertRaisesRegex(ValueError,'replay differs'):stroke.resolve(root,forged)
            bad=copy.deepcopy(resolved);bad['schema_version']=True
            forged=eb.save_artifact(root,bad,'test://forged-bool','pipeline-run',sid,metadata={'role':stroke.ROLE})
            with self.assertRaisesRegex(ValueError,'replay differs'):stroke.resolve(root,forged)
            with self.assertRaises(ValueError):stroke.observe(root,sid,True,[0,0,100,80])
            with self.assertRaises(ValueError):stroke.observe(root,sid,1,[0,0,float('nan'),80])
            eb.backup(root,folder/'backup.zip');eb.restore(folder/'backup.zip',folder/'restored')
            self.assertEqual(resolved,stroke.resolve(folder/'restored',rid))
            changed=folder/'changed.pdf';changed.write_bytes(b'new revision')
            kb.add(root,changed,'test://raster-strokes',kind='document',supersedes=[sid])
            with self.assertRaises(ValueError):stroke.resolve(root,rid)
            self.assertEqual(resolved,stroke.resolve(root,rid,require_active=False))

    def test_fractional_crop_uses_integer_render_origin_and_rotation_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp);root=folder/'store';source=folder/'fractional.pdf'
            with pymupdf.open() as doc:
                page=doc.new_page(width=120,height=100)
                page.draw_line((15,30),(95,30),color=(0,0,0),width=1)
                doc.save(source)
            sid=kb.add(root,source,'test://fractional',kind='document')
            out=stroke.observe(root,sid,1,[10.3,20.7,100.2,70.1])
            self.assertEqual(out['render']['pixel_origin'],[20,41])
            horizontal=[s for s in out['strokes'] if s['axis']=='horizontal']
            self.assertTrue(horizontal)
            for item in horizontal:
                expected=[(v+out['render']['pixel_origin'][i%2])/2 for i,v in enumerate(item['pixel_bbox'])]
                self.assertEqual(item['pdf_bbox'],expected)
            rotated=folder/'rotated.pdf'
            with pymupdf.open(source) as doc:
                doc[0].set_rotation(90);doc.save(rotated)
            rotated_id=kb.add(root,rotated,'test://rotated',kind='document')
            with self.assertRaisesRegex(ValueError,'Rotated page'):
                stroke.observe(root,rotated_id,1,[0,0,50,50])

    def test_render_budget_refused_before_pixmap(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp);root=folder/'store';source=folder/'large.pdf'
            with pymupdf.open() as doc:
                doc.new_page(width=2000,height=2000);doc.save(source)
            sid=kb.add(root,source,'test://large',kind='document')
            with self.assertRaisesRegex(ValueError,'render budget'):
                stroke.observe(root,sid,1,[0,0,2000,2000])

if __name__=='__main__':unittest.main()
