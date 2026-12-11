from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import reference_raster_paths as paths
import test_reference_lead_contacts as fixtures


class RasterPathTests(unittest.TestCase):
    def scene(self):
        gray=np.full((100,160),255,dtype=np.uint8)
        # Symbol frame and two outward leads, disconnected after the mask.
        gray[25,40:81]=0;gray[65,40:81]=0
        gray[25:66,40]=0;gray[25:66,80]=0
        gray[45,10:41]=0;gray[45,80:130]=0
        frame=dict(id='f0',frame_bbox=[20,12.5,40,32.5],screen_state='circuit-shape-candidate',
            screen_reasons=[],label_items=[],lead_observations=[
                dict(stroke_id='left',side='left',boundary_point=[20,22.5],number_state='unknown',number_items=[]),
                dict(stroke_id='right',side='right',boundary_point=[40,22.5],number_state='unknown',number_items=[])])
        return gray,dict(frames=[frame])

    def test_frame_mask_prevents_false_internal_short(self):
        gray,symbol=self.scene();report=paths.observe_array(gray,[0,0],2,symbol)
        leads=report['frames'][0]['leads']
        self.assertTrue(all(l['probe_state']=='single-pixel-component' for l in leads))
        self.assertNotEqual(leads[0]['pixel_component_ids'],leads[1]['pixel_component_ids'])
        self.assertEqual(len(report['pixel_components']),2)
        self.assertTrue(all(c['electrical_connection']=='unknown' for c in report['pixel_components']))

    def test_external_continuity_keeps_members_but_never_claims_net(self):
        gray,symbol=self.scene()
        gray[45:86,15]=0;gray[85,15:121]=0;gray[45:86,120]=0
        symbol['frames'][0]['screen_state']='withheld'
        out=paths.observe_array(gray,[0,0],2,symbol)
        self.assertEqual(len(out['pixel_components']),1)
        self.assertEqual(len(out['pixel_components'][0]['lead_members']),2)
        self.assertEqual(out['frames'][0]['screen_state'],'withheld')
        self.assertEqual(out['pixel_components'][0]['electrical_connection'],'unknown')

    def test_diagonal_gap_not_closed_and_missing_probe_retained(self):
        gray,symbol=self.scene();gray[44:47,84:87]=255
        out=paths.observe_array(gray,[0,0],2,symbol)
        right=next(l for l in out['frames'][0]['leads'] if l['side']=='right')
        self.assertEqual(right['probe_state'],'no-dark-component')
        self.assertEqual(right['pixel_component_ids'],[])
        # Isolated diagonal pixels do not join the left lead.
        gray[46,9]=0;gray[47,8]=0
        out=paths.observe_array(gray,[0,0],2,symbol)
        left=next(c for c in out['pixel_components'] if any(l['stroke_id']=='left' for l in c['lead_members']))
        self.assertEqual(left['bbox_pixel'][0],10)

    def test_invalid_geometry_and_resource_budgets(self):
        gray,symbol=self.scene()
        bad=deepcopy(symbol);bad['frames'][0]['frame_bbox'][0]=float('nan')
        with self.assertRaisesRegex(ValueError,'Finite'):paths.observe_array(gray,[0,0],2,bad)
        bad=deepcopy(symbol);bad['frames'][0]['frame_bbox'][0]=-1
        with self.assertRaisesRegex(ValueError,'outside render'):paths.observe_array(gray,[0,0],2,bad)
        with patch.object(paths,'MAX_RUNS',1):
            with self.assertRaisesRegex(ValueError,'run budget'):paths.observe_array(gray,[0,0],2,symbol)
        with patch.object(paths,'MAX_OPERATIONS',0):
            with self.assertRaisesRegex(ValueError,'operation budget'):paths.observe_array(gray,[0,0],2,symbol)
        with self.assertRaisesRegex(ValueError,'Fixed source'):paths.observe_array(gray,[0,0],3,symbol)
        bad=deepcopy(symbol);bad['frames'][0]['lead_observations'][0]['boundary_point']=[1e308,1e308]
        with self.assertRaisesRegex(ValueError,'boundary outside'):paths.observe_array(gray,[0,0],2,bad)

    def test_multiple_pixel_components_at_probe_remain_ambiguous(self):
        gray,symbol=self.scene()
        # An isolated adjacent pixel hits the probe but is separated by one row.
        gray[44:47,34:37]=255
        gray[44,35]=0;gray[46,35]=0
        out=paths.observe_array(gray,[0,0],2,symbol)
        lead=next(l for l in out['frames'][0]['leads'] if l['side']=='left')
        self.assertEqual(lead['probe_state'],'ambiguous-pixel-components')
        self.assertEqual(len(lead['pixel_component_ids']),2)

    def test_translation_preserves_pixel_membership(self):
        gray,symbol=self.scene();expected=paths.observe_array(gray,[0,0],2,symbol)
        for frame in symbol['frames']:
            frame['frame_bbox']=[v+10 for v in frame['frame_bbox']]
            for lead in frame['lead_observations']:lead['boundary_point']=[v+10 for v in lead['boundary_point']]
        out=paths.observe_array(gray,[20,20],2,symbol)
        self.assertEqual(out['counts'],expected['counts'])
        self.assertEqual([c['id'] for c in out['pixel_components']],[c['id'] for c in expected['pixel_components']])


class RasterPathStoreTests(unittest.TestCase):
    item=fixtures.ContactStoreTests.item
    store=fixtures.ContactStoreTests.store
    setUp=fixtures.ContactStoreTests.setUp

    def test_rendered_symbol_positive_archive_and_source_revision(self):
        import kb
        import pymupdf
        import ocr_candidates as ocr
        import reference_strokes as raster
        pdf=self.folder/'path-positive.pdf'
        with pymupdf.open() as doc:
            page=doc.new_page(width=300,height=300)
            page.draw_rect(pymupdf.Rect(80,80,180,140),width=.5)
            for a,b in [((50,110),(80,110)),((180,110),(215,110)),((130,140),(130,180))]:
                page.draw_line(a,b,width=.5)
            doc.save(pdf)
        sid=kb.add(self.root,pdf,'test://pixel-path-positive',kind='datasheet',license='test-license')
        structure=eb.parse_pdf(self.root,sid)['structure_record_id']
        sr,_=eb.load_record(self.root,structure);source,_=eb.load_record(self.root,sid)
        png=self.folder/'path-positive.png'
        with pymupdf.open(pdf) as doc:png.write_bytes(doc[0].get_pixmap(dpi=72).tobytes('png'))
        preview=kb.add(self.root,png,'test://pixel-path-preview',kind='pdf-page-preview',derived_from=sid,license='test-license')
        payload=deepcopy(self.payload)
        payload['source']=dict(record_id=sid,sha256=source['sha256'])
        payload['structure']=dict(record_id=structure,sha256=sr['sha256'])
        payload['pages'][0].update(preview_record_id=preview,rendered_image_sha256=kb.file_digest(png))
        items=[]
        for i,text,box in [('name','POWER99',[90,90,170,100]),('left','1',[70,100,77,107]),
                           ('right','2',[182,100,189,107]),('bottom','3',[132,143,139,150])]:
            a,b,c,d=box
            items.append(dict(id=i,text=text,bbox=box,pixel_quad=[[a,b],[c,b],[c,d],[a,d]],confidence=.2,assessment='candidate-unreviewed'))
        payload['pages'][0]['items']=items;payload['summary']['candidate_lines']=len(items)
        oid=ocr.import_candidate_payload(self.root,payload)[0]
        stroke=raster.derive(self.root,sid,1,[30,60,230,200])['record_id']
        result=paths.derive(self.root,stroke,oid)
        out=paths.resolve(self.root,result['record_id'])
        self.assertEqual(len(out['frames']),1)
        self.assertEqual(len(out['pixel_components']),3)
        self.assertTrue(all(l['probe_state']=='single-pixel-component' for l in out['frames'][0]['leads']))
        eb.backup(self.root,self.folder/'positive-paths.zip')
        eb.restore(self.folder/'positive-paths.zip',self.folder/'positive-paths-restored')
        self.assertEqual(paths.resolve(self.folder/'positive-paths-restored',result['record_id']),out)
        pdf.write_bytes(pdf.read_bytes()+b'%revision')
        kb.add(self.root,pdf,'test://pixel-path-positive',kind='datasheet',license='test-license')
        with self.assertRaisesRegex(ValueError,'Inactive'):paths.resolve(self.root,result['record_id'])

    def test_archive_restore_forgery_and_evaluation(self):
        import kb
        result=paths.derive(self.root,self.stroke_id,self.ocr_id)
        out=paths.resolve(self.root,result['record_id'])
        self.assertEqual(out['topology'],'not-extracted')
        eb.backup(self.root,self.folder/'paths.zip');eb.restore(self.folder/'paths.zip',self.folder/'paths-restored')
        self.assertEqual(paths.resolve(self.folder/'paths-restored',result['record_id']),out)
        forged=deepcopy(out);forged['topology']='extracted'
        rid=eb.save_artifact(self.root,forged,'test://forged-paths','pipeline-run',self.stroke_id,
            metadata={'role':paths.ROLE,'dependency_record_ids':[self.ocr_id]})
        with self.assertRaisesRegex(ValueError,'replay differs'):paths.resolve(self.root,rid)
        eb.build_index(self.root);self.assertTrue(eb.doctor(self.root)['ok'])
        evaluation=eb.save_artifact(self.root,{},'test://eval-paths','evaluation-report',self.stroke_id)
        rid=eb.save_artifact(self.root,out,'test://poisoned-paths','pipeline-run',self.stroke_id,
            metadata={'role':paths.ROLE,'dependency_record_ids':[self.ocr_id,evaluation]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):paths.resolve(self.root,rid)


if __name__=='__main__':unittest.main()
