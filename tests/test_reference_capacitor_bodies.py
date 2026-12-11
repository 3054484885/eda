from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import reference_capacitor_bodies as caps
import reference_strokes as raster
import reference_passive_bodies_v3 as passive
import evidence_base as eb
import test_reference_lead_contacts as fixtures


class CapacitorTests(unittest.TestCase):
    def scene(self,horizontal=False,curved=False):
        gray=np.full((160,180),255,np.uint8)
        gray[25:61,70]=0;gray[68:105,70]=0
        gray[59:61,61:80]=0
        if curved:
            for x in range(61,80):
                y=67+int(((x-70)/5)**2)
                gray[y:y+2,x]=0
            gray[67:73,70]=0
        else:gray[68:70,61:80]=0
        if horizontal:gray=gray.T.copy()
        item=dict(id='label',text='C12',bbox=[40,26,54,35] if not horizontal else [26,40,48,49])
        return gray,[item]

    def observe(self,gray,items,origin=None):
        return caps.discover(gray,origin or [0,0],2,raster.extract(gray)['strokes'],items)

    def test_two_orientations_flat_and_curved_plates_feed_existing_paths(self):
        for horizontal in (False,True):
            for curved in (False,True):
                gray,items=self.scene(horizontal,curved)
                before=gray.copy();out=self.observe(gray,items)
                self.assertTrue(out['body_candidates'])
                for c in out['body_candidates']:
                    self.assertEqual(c['orientation'],'horizontal' if horizontal else 'vertical')
                    self.assertEqual(c['electrical_identity'],'unknown')
                    self.assertEqual(c['polarity'],'unknown')
                    trial=passive.masked_observation(gray,[0,0],2,dict(frames=[]),c)
                    leads=trial['frames'][0]['leads']
                    self.assertTrue(all(l['pixel_component_ids'] for l in leads))
                    self.assertNotEqual(leads[0]['pixel_component_ids'],leads[1]['pixel_component_ids'])
                np.testing.assert_array_equal(gray,before)

    def test_broken_wire_single_plate_and_bridge_do_not_become_capacitor(self):
        for mode in ('no-plates','one-plate','bridge'):
            gray,items=self.scene()
            if mode=='no-plates':gray[59:70,:]=255;gray[59:61,70]=0;gray[68:70,70]=0
            elif mode=='one-plate':gray[68:70,:]=255;gray[68:70,70]=0
            else:gray[59:70,70]=0
            self.assertEqual(self.observe(gray,items)['body_candidates'],[],mode)

    def test_disconnected_ink_cannot_supply_a_plate_or_widen_mask(self):
        gray,items=self.scene()
        baseline=self.observe(gray,items)['body_candidates']
        self.assertTrue(baseline)
        gray[59:61,83:86]=0;gray[68:70,83:86]=0
        observed=self.observe(gray,items)['body_candidates']
        self.assertEqual([c['bbox_pixel'] for c in observed],[c['bbox_pixel'] for c in baseline])
        gray[59:61,68:73]=255;gray[68:70,68:73]=255
        gray[58:61,70]=0;gray[68:72,70]=0
        self.assertEqual(self.observe(gray,items)['body_candidates'],[])

    def test_nonzero_origin_translation_both_axes(self):
        for horizontal in (False,True):
            gray,items=self.scene(horizontal)
            original=self.observe(gray,items)['body_candidates']
            gray=np.pad(gray,((9,4),(11,6)),constant_values=255)
            items[0]['bbox']=[v+([55.5,104.5]*2)[i] for i,v in enumerate(items[0]['bbox'])]
            observed=self.observe(gray,items,[100,200])['body_candidates']
            self.assertEqual(len(observed),len(original))
            for old,new in zip(original,observed):
                self.assertEqual(new['bbox_pdf'],[v+([55.5,104.5]*2)[i] for i,v in enumerate(old['bbox_pdf'])])
                self.assertEqual(new['port_observations'],[[x+55.5,y+104.5] for x,y in old['port_observations']])

    def test_label_sign_is_not_polarity_and_competing_labels_survive(self):
        gray,items=self.scene();other=deepcopy(items[0]);other.update(id='other',text='C7+')
        out=self.observe(gray,items+[other]);rev=self.observe(gray,[other]+items)
        self.assertEqual(out,rev)
        self.assertEqual({c['label_item_id'] for c in out['body_candidates']},{'label','other'})
        self.assertTrue(all(c['polarity']=='unknown' for c in out['body_candidates']))

    def test_invalid_coordinates_budget_and_foreign_labels(self):
        gray,items=self.scene()
        with patch.object(caps,'MAX_OPERATIONS',0):
            with self.assertRaisesRegex(ValueError,'operation budget'):self.observe(gray,items)
        with patch.object(caps,'MAX_CANDIDATES',0):
            with self.assertRaisesRegex(ValueError,'candidate budget'):self.observe(gray,items)
        with self.assertRaisesRegex(ValueError,'Duplicate OCR'):self.observe(gray,items+items)
        bad=deepcopy(items);bad[0]['bbox'][0]=float('nan')
        with self.assertRaisesRegex(ValueError,'Finite'):self.observe(gray,bad)
        items[0]['text']='R12';self.assertEqual(self.observe(gray,items)['label_observations'],[])


class CapacitorStoreTests(unittest.TestCase):
    item=fixtures.ContactStoreTests.item
    store=fixtures.ContactStoreTests.store
    setUp=fixtures.ContactStoreTests.setUp

    def test_vertical_pdf_archive_restore_and_forgery(self):
        self.rendered(False)

    def test_horizontal_pdf_archive_restore_and_forgery(self):
        self.rendered(True)

    def rendered(self,horizontal):
        import kb,pymupdf,ocr_candidates as ocr
        gray,items=CapacitorTests().scene(horizontal,curved=True)
        width,height=gray.shape[1]/2,gray.shape[0]/2
        image=pymupdf.Pixmap(pymupdf.csGRAY,gray.shape[1],gray.shape[0],gray.tobytes(),False)
        pdf=self.folder/'capacitor.pdf'
        with pymupdf.open() as doc:
            page=doc.new_page(width=width,height=height)
            page.insert_image(page.rect,stream=image.tobytes('png'));doc.save(pdf)
        sid=kb.add(self.root,pdf,'test://capacitor',kind='datasheet',license='test-license')
        structure=eb.parse_pdf(self.root,sid)['structure_record_id']
        sr,_=eb.load_record(self.root,structure);source,_=eb.load_record(self.root,sid)
        png=self.folder/'capacitor.png'
        with pymupdf.open(pdf) as doc:png.write_bytes(doc[0].get_pixmap(dpi=72).tobytes('png'))
        preview=kb.add(self.root,png,'test://capacitor-preview',kind='pdf-page-preview',derived_from=sid,license='test-license')
        payload=deepcopy(self.payload)
        payload['source']=dict(record_id=sid,sha256=source['sha256'])
        payload['structure']=dict(record_id=structure,sha256=sr['sha256'])
        page=payload['pages'][0]
        page.update(preview_record_id=preview,rendered_image_sha256=kb.file_digest(png),pixel_size=[int(width),int(height)],pdf_size_points=[width,height])
        for item in items:
            a,b,c,d=item['bbox'];item.update(pixel_quad=[[a,b],[c,b],[c,d],[a,d]],confidence=.2,assessment='candidate-unreviewed')
        page['items']=items;payload['summary']['candidate_lines']=len(items)
        oid=ocr.import_candidate_payload(self.root,payload)[0]
        stroke=raster.derive(self.root,sid,1,[0,0,width,height])['record_id']
        rid=caps.derive(self.root,stroke,oid)['record_id']
        value=caps.resolve(self.root,rid)
        self.assertTrue(value['body_candidates']);self.assertTrue(value['mask_trials'])
        self.assertTrue(all(c['orientation']==('horizontal' if horizontal else 'vertical') for c in value['body_candidates']))
        eb.backup(self.root,self.folder/'capacitor.zip')
        eb.restore(self.folder/'capacitor.zip',self.folder/'restored-capacitor')
        self.assertEqual(caps.resolve(self.folder/'restored-capacitor',rid),value)
        for field,replacement in [('polarity','positive'),('support_stroke_ids',['fake','other']),('plate_separation_pixel',99)]:
            forged=deepcopy(value);forged['body_candidates'][0][field]=replacement
            fid=eb.save_artifact(self.root,forged,'test://forged-capacitor/'+field,'pipeline-run',stroke,
                metadata={'role':caps.ROLE,'dependency_record_ids':[oid]})
            with self.assertRaisesRegex(ValueError,'replay differs'):caps.resolve(self.root,fid)
        with patch.object(caps,'MAX_TRIAL_PIXELS',0):
            with self.assertRaisesRegex(ValueError,'trial pixel budget'):caps.build(self.root,stroke,oid)

    def test_empty_candidate_evaluation_dependency_and_source_revision(self):
        import kb
        rid=caps.derive(self.root,self.stroke_id,self.ocr_id)['record_id']
        value=caps.resolve(self.root,rid)
        self.assertEqual(value['body_candidates'],[])
        evaluation=eb.save_artifact(self.root,{},'test://capacitor-eval','evaluation-report',self.stroke_id)
        fid=eb.save_artifact(self.root,value,'test://capacitor-poison','pipeline-run',self.stroke_id,
            metadata={'role':caps.ROLE,'dependency_record_ids':[self.ocr_id,evaluation]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):caps.resolve(self.root,fid)
        eb.build_index(self.root);self.assertTrue(eb.doctor(self.root)['ok'])
        source,pdf=eb.load_record(self.root,self.sid)
        newer=self.folder/'newer-capacitor.pdf';newer.write_bytes(pdf.read_bytes()+b'%revision')
        kb.add(self.root,newer,source['source_uri'],kind=source['kind'],license=source['license'])
        with self.assertRaisesRegex(ValueError,'Inactive'):caps.resolve(self.root,rid)

    def test_failed_cli_resolve_leaves_no_empty_output(self):
        output=self.folder/'failed-capacitor.json'
        with patch.object(sys,'argv',['reference_capacitor_bodies','--root',str(self.root),
                'resolve','--record','0'*64,'--out',str(output)]):
            with self.assertRaises((ValueError,FileNotFoundError)):
                caps.main()
        self.assertFalse(output.exists())


if __name__=='__main__':unittest.main()
