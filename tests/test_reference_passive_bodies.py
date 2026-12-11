from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import reference_passive_bodies as bodies
import reference_raster_paths as paths
import test_reference_lead_contacts as fixtures


class PassiveBodyTests(unittest.TestCase):
    def scene(self,x=60,y=40,label_side='right'):
        gray=np.full((140,160),255,dtype=np.uint8)
        gray[y-12:y,x]=0;gray[y+20:y+36,x]=0
        shifts=[0,1,2,1,0,-1,-2,-1,0,1,2,1,0,-1,-2,-1,0,1,0,0]
        for k,shift in enumerate(shifts):
            gray[y+k,x+shift]=0
            # Adjacent diagonal segments need a one-pixel bridge for 4-connectivity.
            if k:gray[y+k,min(x+shift,x+shifts[k-1]):max(x+shift,x+shifts[k-1])+1]=0
        bbox=[(x+10)/2,(y-4)/2,(x+32)/2,(y+12)/2] if label_side=='right' else [(x-32)/2,(y-4)/2,(x-10)/2,(y+12)/2]
        item=dict(id='label',text='RF8',bbox=bbox)
        return gray,[item]

    def test_detects_both_label_sides_and_position_changes(self):
        for x,y,side in [(60,40,'right'),(90,70,'left')]:
            gray,items=self.scene(x,y,side)
            out=bodies.discover(gray,[0,0],2,items)
            self.assertGreater(len(out['body_candidates']),0)
            self.assertTrue(all(c['electrical_identity']=='unknown' for c in out['body_candidates']))

    def test_straight_wire_does_not_become_resistor(self):
        gray,items=self.scene();gray[:]=255;gray[20:90,60]=0
        out=bodies.discover(gray,[0,0],2,items)
        self.assertEqual(out['body_candidates'],[])
        self.assertEqual(out['label_observations'][0]['state'],'no-supported-body-found')

    def test_mask_trial_breaks_pixel_continuity_without_net_claim(self):
        gray,items=self.scene()
        candidate=bodies.discover(gray,[0,0],2,items)['body_candidates'][0]
        out=bodies.masked_observation(gray,[0,0],2,dict(frames=[]),candidate)
        leads=out['frames'][0]['leads']
        self.assertTrue(all(l['electrical_connection']=='unknown' for l in leads))
        self.assertTrue(all(l['pixel_component_ids'] for l in leads))
        self.assertNotEqual(leads[0]['pixel_component_ids'],leads[1]['pixel_component_ids'])

    def test_invalid_label_budgets_unsupported_scale_and_foreign_label(self):
        gray,items=self.scene()
        bad=deepcopy(items);bad[0]['bbox'][0]=float('nan')
        with self.assertRaisesRegex(ValueError,'Finite'):bodies.discover(gray,[0,0],2,bad)
        with patch.object(bodies,'MAX_OPERATIONS',0):
            with self.assertRaisesRegex(ValueError,'operation budget'):bodies.discover(gray,[0,0],2,items)
        bad=deepcopy(items);bad[0]['bbox']=[1,1,10,3]
        self.assertEqual(bodies.discover(gray,[0,0],2,bad)['label_observations'][0]['state'],'unsupported-text-scale')
        items[0]['text']='C1'
        self.assertEqual(bodies.discover(gray,[0,0],2,items)['label_observations'],[])

    def test_deterministic_and_candidate_limit_rejects_truncation(self):
        gray,items=self.scene()
        out=bodies.discover(gray,[0,0],2,items)
        self.assertEqual(bodies.discover(gray,[0,0],2,items),out)
        with patch.object(bodies,'MAX_CANDIDATES',0):
            with self.assertRaisesRegex(ValueError,'candidate budget'):bodies.discover(gray,[0,0],2,items)
        with self.assertRaisesRegex(ValueError,'Duplicate OCR'):bodies.discover(gray,[0,0],2,items+items)


class PassiveStoreTests(unittest.TestCase):
    item=fixtures.ContactStoreTests.item
    store=fixtures.ContactStoreTests.store
    setUp=fixtures.ContactStoreTests.setUp

    def test_rendered_zigzag_positive_and_trial_budget(self):
        import kb,pymupdf
        import ocr_candidates as ocr
        import reference_strokes as raster
        gray,items=PassiveBodyTests().scene()
        # Embed the synthetic pixels in a PDF so the real source/preview/OCR
        # identity and raster-mask consumer are exercised without model answers.
        image=pymupdf.Pixmap(pymupdf.csGRAY,gray.shape[1],gray.shape[0],gray.tobytes(),False)
        pdf=self.folder/'passive-positive.pdf'
        with pymupdf.open() as doc:
            page=doc.new_page(width=80,height=70)
            page.insert_image(page.rect,stream=image.tobytes('png'))
            doc.save(pdf)
        sid=kb.add(self.root,pdf,'test://passive-positive',kind='datasheet',license='test-license')
        structure=eb.parse_pdf(self.root,sid)['structure_record_id']
        sr,_=eb.load_record(self.root,structure);source,_=eb.load_record(self.root,sid)
        png=self.folder/'passive-positive.png'
        with pymupdf.open(pdf) as doc:png.write_bytes(doc[0].get_pixmap(dpi=72).tobytes('png'))
        preview=kb.add(self.root,png,'test://passive-positive-preview',kind='pdf-page-preview',derived_from=sid,license='test-license')
        payload=deepcopy(self.payload)
        payload['source']=dict(record_id=sid,sha256=source['sha256'])
        payload['structure']=dict(record_id=structure,sha256=sr['sha256'])
        page=payload['pages'][0]
        page.update(preview_record_id=preview,rendered_image_sha256=kb.file_digest(png),pixel_size=[80,70],pdf_size_points=[80,70])
        for item in items:
            a,b,c,d=item['bbox'];item.update(pixel_quad=[[a,b],[c,b],[c,d],[a,d]],confidence=.2,assessment='candidate-unreviewed')
        page['items']=items;payload['summary']['candidate_lines']=len(items)
        oid=ocr.import_candidate_payload(self.root,payload)[0]
        stroke=raster.derive(self.root,sid,1,[0,0,80,70])['record_id']
        value=bodies.build(self.root,stroke,oid)
        self.assertGreater(len(value['body_candidates']),0)
        self.assertTrue(value['mask_trials'])
        rid=bodies.derive(self.root,stroke,oid)['record_id']
        self.assertEqual(bodies.resolve(self.root,rid),value)
        eb.backup(self.root,self.folder/'positive-passive.zip')
        eb.restore(self.folder/'positive-passive.zip',self.folder/'positive-passive-restored')
        self.assertEqual(bodies.resolve(self.folder/'positive-passive-restored',rid),value)
        with patch.object(bodies,'MAX_TRIAL_PIXELS',0):
            with self.assertRaisesRegex(ValueError,'trial pixel budget'):bodies.build(self.root,stroke,oid)

    def test_archive_restore_forgery_evaluation_and_revision(self):
        import kb
        rid=bodies.derive(self.root,self.stroke_id,self.ocr_id)['record_id']
        out=bodies.resolve(self.root,rid)
        eb.backup(self.root,self.folder/'bodies.zip');eb.restore(self.folder/'bodies.zip',self.folder/'bodies-restored')
        self.assertEqual(bodies.resolve(self.folder/'bodies-restored',rid),out)
        forged=deepcopy(out);forged['topology']='extracted'
        fid=eb.save_artifact(self.root,forged,'test://forged-bodies','pipeline-run',self.stroke_id,
            metadata={'role':bodies.ROLE,'dependency_record_ids':[self.ocr_id]})
        with self.assertRaisesRegex(ValueError,'replay differs'):bodies.resolve(self.root,fid)
        eb.build_index(self.root);self.assertTrue(eb.doctor(self.root)['ok'])
        evaluation=eb.save_artifact(self.root,{},'test://bodies-eval','evaluation-report',self.stroke_id)
        fid=eb.save_artifact(self.root,out,'test://bodies-poison','pipeline-run',self.stroke_id,
            metadata={'role':bodies.ROLE,'dependency_record_ids':[self.ocr_id,evaluation]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):bodies.resolve(self.root,fid)
        source,pdf=eb.load_record(self.root,self.sid)
        newer=self.folder/'body-newer.pdf';newer.write_bytes(pdf.read_bytes()+b'%revision')
        kb.add(self.root,newer,source['source_uri'],kind=source['kind'],license=source['license'])
        with self.assertRaisesRegex(ValueError,'Inactive'):bodies.resolve(self.root,rid)


if __name__=='__main__':unittest.main()
