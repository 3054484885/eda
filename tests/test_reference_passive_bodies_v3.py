from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import reference_passive_bodies_v3 as bodies
import reference_raster_paths as paths
import test_reference_lead_contacts as fixtures


class PassiveBodyTests(unittest.TestCase):
    def test_ocr_box_overlap_retained_with_exact_conflict_geometry(self):
        for horizontal in (False,True):
            gray,items=self.horizontal() if horizontal else self.scene()
            if horizontal:
                items[0]['bbox']=[20,29,42,37]
            else:
                items[0]['bbox']=[29,18,40,26]
            observed=bodies.discover(gray,[0,0],2,items)
            candidates=[c for c in observed['body_candidates'] if c['label_geometry_relation']=='overlapping']
            self.assertTrue(candidates)
            for c in candidates:
                a,b,cx,d=[v*2 for v in items[0]['bbox']]
                x,y,z,t=c['bbox_pixel']
                expected=[max(a,x),max(b,y),min(cx,z),min(d,t)]
                self.assertEqual(c['label_overlap_bbox_pixel'],expected)
                self.assertEqual(c['label_overlap_area_pixel2'],(expected[2]-expected[0])*(expected[3]-expected[1]))
                self.assertEqual(c['electrical_identity'],'unknown')
                trial=bodies.masked_observation(gray,[0,0],2,dict(frames=[]),c)
                self.assertTrue(all(l['electrical_connection']=='unknown' for l in trial['frames'][0]['leads']))

    def test_disjoint_and_empty_ocr_box_do_not_fabricate_body(self):
        gray,items=self.scene()
        candidates=bodies.discover(gray,[0,0],2,items)['body_candidates']
        self.assertTrue(candidates)
        for c in candidates:
            self.assertEqual(c['label_geometry_relation'],'disjoint')
            self.assertIsNone(c['label_overlap_bbox_pixel'])
            self.assertEqual(c['label_overlap_area_pixel2'],0)
        gray[:]=255
        items[0]['bbox']=[29,18,40,26]
        self.assertEqual(bodies.discover(gray,[0,0],2,items)['body_candidates'],[])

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

    def horizontal(self,x=60,y=40):
        # The glyph rotates while the OCR label remains upright and wide.
        gray,_=self.scene(x,y)
        return gray.T.copy(),[dict(id='label',text='RF8',bbox=[(y-6)/2,(x+10)/2,(y+38)/2,(x+26)/2])]

    def test_horizontal_original_text_height_and_mask(self):
        gray,items=self.horizontal()
        before=gray.copy();original=deepcopy(items)
        candidates=bodies.discover(gray,[0,0],2,items)['body_candidates']
        self.assertTrue(candidates)
        self.assertTrue(all(c['orientation']=='horizontal' for c in candidates))
        for candidate in candidates:
            self.assertEqual(candidate['text_height_pixel'],16)
            left,right=candidate['port_observations']
            self.assertEqual(left[1],right[1]);self.assertLess(left[0],right[0])
            out=bodies.masked_observation(gray,[0,0],2,dict(frames=[]),candidate)
            leads=out['frames'][0]['leads']
            self.assertEqual({l['side'] for l in leads},{'left','right'})
            self.assertTrue(all(l['pixel_component_ids'] for l in leads))
            self.assertNotEqual(leads[0]['pixel_component_ids'],leads[1]['pixel_component_ids'])
        np.testing.assert_array_equal(gray,before);self.assertEqual(items,original)

    def test_nonzero_origin_translation_and_nonsquare_coordinate_roundtrip(self):
        for factory in (self.scene,self.horizontal):
            gray,items=factory()
            original=bodies.discover(gray,[0,0],2,items)['body_candidates']
            shifted=np.pad(gray,((7,11),(13,17)),constant_values=255)
            origin=[100,200]
            translated=deepcopy(items)
            for item in translated:
                a,b,c,d=item['bbox'];item['bbox']=[a+56.5,b+103.5,c+56.5,d+103.5]
            observed=bodies.discover(shifted,origin,2,translated)['body_candidates']
            self.assertEqual(len(observed),len(original))
            for old,new in zip(original,observed):
                self.assertEqual(new['orientation'],old['orientation'])
                self.assertEqual(new['bbox_pdf'],[v+([56.5,103.5]*2)[i] for i,v in enumerate(old['bbox_pdf'])])
                self.assertEqual(new['port_observations'],[[x+56.5,y+103.5] for x,y in old['port_observations']])
                trial=bodies.masked_observation(shifted,origin,2,dict(frames=[]),new)
                self.assertTrue(all(l['pixel_component_ids'] for l in trial['frames'][0]['leads']))

    def test_overlap_translation_preserves_local_intersection_and_area(self):
        for horizontal in (False,True):
            gray,items=self.horizontal() if horizontal else self.scene()
            items[0]['bbox']=[20,29,42,37] if horizontal else [29,18,40,26]
            original=bodies.discover(gray,[0,0],2,items)['body_candidates']
            shifted=np.pad(gray,((7,11),(13,17)),constant_values=255)
            translated=deepcopy(items)
            translated[0]['bbox']=[v+([56.5,103.5]*2)[i] for i,v in enumerate(items[0]['bbox'])]
            observed=bodies.discover(shifted,[100,200],2,translated)['body_candidates']
            self.assertEqual(len(observed),len(original))
            self.assertTrue(any(c['label_geometry_relation']=='overlapping' for c in original))
            for old,new in zip(original,observed):
                self.assertEqual(new['label_geometry_relation'],old['label_geometry_relation'])
                self.assertEqual(new['label_overlap_area_pixel2'],old['label_overlap_area_pixel2'])
                if old['label_overlap_bbox_pixel'] is not None:
                    self.assertEqual(new['label_overlap_bbox_pixel'],[
                        v+([13,7]*2)[i] for i,v in enumerate(old['label_overlap_bbox_pixel'])])

    def test_shared_budget_cannot_reset_for_second_orientation(self):
        gray,items=self.scene()
        box=[v*2 for v in items[0]['bbox']]
        _,vertical_cost=bodies._scan(gray,box,16,bodies.MAX_OPERATIONS)
        with patch.object(bodies,'MAX_OPERATIONS',vertical_cost):
            with self.assertRaisesRegex(ValueError,'operation budget'):
                bodies.discover(gray,[0,0],2,items)

    def test_mixed_orientations_and_overlapping_label_searches_keep_ambiguity(self):
        gray,vertical=self.scene()
        horizontal,hlabels=self.horizontal()
        canvas=np.full((280,320),255,np.uint8)
        canvas[:140,:160]=gray
        canvas[100:260,150:290]=horizontal
        for item in hlabels:
            a,b,c,d=item['bbox'];item.update(id='horizontal-label',text='R2',bbox=[a+75,b+50,c+75,d+50])
        # A second nearby label can observe the same geometry. Do not silently
        # collapse label ownership or assert one-to-one resistor identity.
        duplicate=deepcopy(vertical[0]);duplicate.update(id='other-label',text='R9')
        duplicate['bbox']=[v+(1 if i%2==0 else 0) for i,v in enumerate(duplicate['bbox'])]
        items=hlabels+[duplicate]+vertical
        out=bodies.discover(canvas,[0,0],2,items)
        self.assertEqual(bodies.discover(canvas,[0,0],2,list(reversed(items))),out)
        by_label={item['id']:[] for item in items}
        for c in out['body_candidates']:
            by_label[c['label_item_id']].append(c)
            self.assertEqual(c['electrical_identity'],'unknown')
        self.assertTrue(by_label['horizontal-label'])
        self.assertTrue(all(c['orientation']=='horizontal' for c in by_label['horizontal-label']))
        self.assertTrue(by_label['label']);self.assertTrue(by_label['other-label'])
        self.assertEqual(by_label['label'][0]['bbox_pixel'],by_label['other-label'][0]['bbox_pixel'])

    def test_horizontal_straight_wire_and_invalid_orientation(self):
        gray,items=self.horizontal();gray[:]=255;gray[60,20:90]=0
        self.assertEqual(bodies.discover(gray,[0,0],2,items)['body_candidates'],[])
        gray,items=self.horizontal()
        c=bodies.discover(gray,[0,0],2,items)['body_candidates'][0]
        c['orientation']='oblique'
        with self.assertRaisesRegex(ValueError,'Unsupported body orientation'):
            bodies.masked_observation(gray,[0,0],2,dict(frames=[]),c)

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

    def test_horizontal_pdf_archive_restore(self):
        self._rendered_positive(horizontal=True)

    def test_rendered_zigzag_positive_and_trial_budget(self):
        self._rendered_positive(horizontal=False)

    def test_overlapping_label_pdf_restore_and_forged_observation(self):
        self._rendered_positive(horizontal=False,overlapping=True)

    def test_horizontal_overlapping_label_pdf_restore_and_forged_observation(self):
        self._rendered_positive(horizontal=True,overlapping=True)

    def _rendered_positive(self,horizontal,overlapping=False):
        import kb,pymupdf
        import ocr_candidates as ocr
        import reference_strokes as raster
        gray,items=PassiveBodyTests().horizontal() if horizontal else PassiveBodyTests().scene()
        if overlapping:
            items[0]['bbox']=[20,29,42,37] if horizontal else [29,18,40,26]
        width,height=gray.shape[1]/2,gray.shape[0]/2
        # Embed the synthetic pixels in a PDF so the real source/preview/OCR
        # identity and raster-mask consumer are exercised without model answers.
        image=pymupdf.Pixmap(pymupdf.csGRAY,gray.shape[1],gray.shape[0],gray.tobytes(),False)
        pdf=self.folder/'passive-positive.pdf'
        with pymupdf.open() as doc:
            page=doc.new_page(width=width,height=height)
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
        page.update(preview_record_id=preview,rendered_image_sha256=kb.file_digest(png),pixel_size=[int(width),int(height)],pdf_size_points=[width,height])
        for item in items:
            a,b,c,d=item['bbox'];item.update(pixel_quad=[[a,b],[c,b],[c,d],[a,d]],confidence=.2,assessment='candidate-unreviewed')
        page['items']=items;payload['summary']['candidate_lines']=len(items)
        oid=ocr.import_candidate_payload(self.root,payload)[0]
        stroke=raster.derive(self.root,sid,1,[0,0,width,height])['record_id']
        value=bodies.build(self.root,stroke,oid)
        self.assertGreater(len(value['body_candidates']),0)
        self.assertTrue(value['mask_trials'])
        self.assertTrue(all(c['orientation']==('horizontal' if horizontal else 'vertical') for c in value['body_candidates']))
        rid=bodies.derive(self.root,stroke,oid)['record_id']
        self.assertEqual(bodies.resolve(self.root,rid),value)
        eb.backup(self.root,self.folder/'positive-passive.zip')
        eb.restore(self.folder/'positive-passive.zip',self.folder/'positive-passive-restored')
        self.assertEqual(bodies.resolve(self.folder/'positive-passive-restored',rid),value)
        if overlapping:
            self.assertTrue(any(c['label_geometry_relation']=='overlapping' for c in value['body_candidates']))
            # The forged payload remains schema-valid. Source replay must reject
            # false geometric observations rather than trusting their shape.
            for field,replacement in [('label_overlap_area_pixel2',0),
                                      ('label_overlap_bbox_pixel',None),
                                      ('label_geometry_relation','disjoint')]:
                forged=deepcopy(value)
                candidate=next(c for c in forged['body_candidates'] if c['label_geometry_relation']=='overlapping')
                candidate[field]=replacement
                eb.configuration_validator(bodies.SCHEMA).validate(forged)
                fid=eb.save_artifact(self.root,forged,'test://forged-overlap/'+field,'pipeline-run',stroke,
                    metadata={'role':bodies.ROLE,'dependency_record_ids':[oid]})
                with self.assertRaisesRegex(ValueError,'replay differs'):
                    bodies.resolve(self.root,fid)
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
