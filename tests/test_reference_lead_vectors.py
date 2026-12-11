from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import kb
import reference_lead_vectors as bridge
import reference_vector_primitives as primitives
import reference_vector_relations as relations
import test_reference_lead_contacts as fixtures
from test_reference_vector_relations import vector_report, line_path


class LeadVectorTests(unittest.TestCase):
    def reports(self):
        stroke, symbol = fixtures.ContactGeometryTests().reports()
        # Take an observed lead centerline; no expected pin/net answer is supplied.
        lead = symbol['frames'][0]['lead_observations'][0]
        line = next(s for s in stroke['strokes'] if s['id'] == lead['stroke_id'])
        a, b, c, d = line['pdf_bbox']
        points = [[a, (b+d)/2], [c, (b+d)/2]] if line['axis'] == 'horizontal' else [[(a+c)/2,b],[(a+c)/2,d]]
        parent = vector_report([line_path(0, points)])
        parent['page_bbox'] = [0,0,120,100]
        vector = relations.propose(parent)
        vector['record_id'] = '3'*64
        return stroke, symbol, vector

    def test_real_consumer_matches_and_retains_unknown(self):
        reports = self.reports()
        result = bridge.discover(*reports)
        self.assertGreater(result['counts']['matches'], 0)
        self.assertEqual(result['design_use'], 'not-authorized')
        self.assertEqual(result['topology'], 'not-extracted')
        self.assertTrue(any(l['match_state']=='unmatched' for f in result['frames'] for l in f['leads']))

    def test_ambiguity_relations_and_withheld_preserved(self):
        s, y, v = self.reports()
        copy = deepcopy(v['line_segments'][0]); copy['id']='another'
        v['line_segments'].append(copy)
        v['relations']=[dict(id='r0',primitive_ids=[copy['id'],v['line_segments'][0]['id']])]
        y['frames'][0]['screen_state']='withheld'
        result=bridge.discover(s,y,v)
        self.assertEqual(result['frames'][0]['screen_state'],'withheld')
        matched=[l for f in result['frames'] for l in f['leads'] if l['candidates']]
        self.assertTrue(all(l['match_state']=='ambiguous-geometric-candidates' for l in matched))
        self.assertEqual(matched[0]['candidates'][0]['relation_ids'],['r0'])

    def test_mismatch_invalid_geometry_and_budgets(self):
        for field in ('page','source_sha256'):
            s,y,v=self.reports();y[field]='wrong'
            with self.assertRaisesRegex(ValueError,'source page mismatch'):bridge.discover(s,y,v)
        s,y,v=self.reports();v['source']['record_id']='9'*64
        with self.assertRaisesRegex(ValueError,'source page mismatch'):bridge.discover(s,y,v)
        s,y,v=self.reports();v['line_segments'][0]['points'][0][0]=float('nan')
        with self.assertRaisesRegex(ValueError,'Finite coordinate'):bridge.discover(s,y,v)
        s,y,v=self.reports();v['line_segments'][0]['path_type']='f'
        with self.assertRaisesRegex(ValueError,'Stroked segment'):bridge.discover(s,y,v)
        s,y,v=self.reports();v['page_bbox']=[0,0,10,10]
        with self.assertRaisesRegex(ValueError,'outside vector page'):bridge.discover(s,y,v)
        with patch.object(bridge,'MAX_COMPARISONS',0):
            with self.assertRaisesRegex(ValueError,'comparison budget'):bridge.discover(*self.reports())
        with patch.object(bridge,'MAX_MATCHES',0):
            with self.assertRaisesRegex(ValueError,'match budget'):bridge.discover(*self.reports())

    def test_order_is_deterministic_and_distant_lines_unmatched(self):
        s,y,v=self.reports();expected=bridge.discover(s,y,v)
        s['strokes'].reverse();y['frames'].reverse();v['line_segments'].reverse()
        self.assertEqual(bridge.discover(s,y,v),expected)
        v['line_segments'][0]['points']=[[100,90],[110,90]]
        self.assertEqual(bridge.discover(s,y,v)['counts']['matches'],0)


class LeadVectorStoreTests(unittest.TestCase):
    item=fixtures.ContactStoreTests.item
    store=fixtures.ContactStoreTests.store
    setUp=fixtures.ContactStoreTests.setUp

    def test_store_restore_replay_and_tamper(self):
        # Build a distinct rendered PDF with synthetic OCR; this is a storage
        # integration positive, not a model recognition accuracy measurement.
        record,path=eb.load_record(self.root,self.sid)
        import pymupdf
        path=self.folder/'bridge-positive.pdf'
        with pymupdf.open() as doc:
            page=doc.new_page(width=300,height=300)
            page.draw_rect(pymupdf.Rect(80,80,180,140),width=.5)
            for a,b in [((50,110),(80,110)),((180,110),(215,110)),((130,140),(130,180))]:
                page.draw_line(a,b,width=.5)
            doc.save(path)
        sid=kb.add(self.root,path,'test://bridge-datasheet',kind='datasheet',license=record['license'])
        import ocr_candidates as ocr
        import reference_strokes as raster
        structure=eb.parse_pdf(self.root,sid)['structure_record_id']
        sr,_=eb.load_record(self.root,structure)
        source,_=eb.load_record(self.root,sid)
        preview_path=self.folder/'bridge-positive.png'
        with pymupdf.open(path) as doc:
            preview_path.write_bytes(doc[0].get_pixmap(dpi=72).tobytes('png'))
        preview=kb.add(self.root,preview_path,'test://bridge-preview',kind='pdf-page-preview',derived_from=sid,license=record['license'])
        payload=deepcopy(self.payload)
        payload['source']=dict(record_id=sid,sha256=source['sha256'])
        payload['structure']=dict(record_id=structure,sha256=sr['sha256'])
        payload['pages'][0]['preview_record_id']=preview
        payload['pages'][0]['rendered_image_sha256']=kb.file_digest(preview_path)
        items=[]
        for i,text,b in [('name','POWER99',[90,90,170,100]),('left','1',[70,100,77,107]),
                         ('right','2',[182,100,189,107]),('bottom','3',[132,143,139,150])]:
            a,c,d,e=b
            items.append(dict(id=i,text=text,bbox=b,pixel_quad=[[a,c],[d,c],[d,e],[a,e]],confidence=.2,assessment='candidate-unreviewed'))
        payload['pages'][0]['items']=items
        payload['summary']['candidate_lines']=len(items)
        oid=ocr.import_candidate_payload(self.root,payload)[0]
        stroke=raster.derive(self.root,sid,1,[10,10,200,200])['record_id']
        vid=primitives.derive(self.root,sid,1)['record_id']
        rid=relations.derive(self.root,vid)['record_id']
        with self.assertRaisesRegex(ValueError,'source page mismatch'):
            bridge.build(self.root,self.stroke_id,self.ocr_id,rid)
        result=bridge.derive(self.root,stroke,oid,rid)
        expected=bridge.resolve(self.root,result['record_id'])
        self.assertGreaterEqual(expected['counts']['matches'],3)
        eb.backup(self.root,self.folder/'bridge.zip')
        eb.restore(self.folder/'bridge.zip',self.folder/'bridge-restored')
        self.assertEqual(bridge.resolve(self.folder/'bridge-restored',result['record_id']),expected)
        forged=deepcopy(expected);forged['topology']='extracted'
        bad=eb.save_artifact(self.root,forged,'test://forged-bridge','pipeline-run',rid,
            metadata={'role':bridge.ROLE,'dependency_record_ids':[stroke,oid]})
        with self.assertRaisesRegex(ValueError,'replay differs'):bridge.resolve(self.root,bad)
        eb.build_index(self.root)
        self.assertTrue(eb.doctor(self.root)['ok'])
        evaluation=eb.save_artifact(self.root,{'label':'private'},'test://bridge-eval','evaluation-report',sid)
        poisoned=eb.save_artifact(self.root,expected,'test://bridge-poisoned','pipeline-run',rid,
            metadata={'role':bridge.ROLE,'dependency_record_ids':[stroke,oid,evaluation]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):bridge.resolve(self.root,poisoned)
        newer=self.folder/'bridge-newer.pdf'
        newer.write_bytes(path.read_bytes()+b'%revision')
        kb.add(self.root,newer,'test://bridge-datasheet',kind='datasheet',license=record['license'])
        with self.assertRaisesRegex(ValueError,'Inactive'):bridge.resolve(self.root,result['record_id'])



if __name__=='__main__':unittest.main()
