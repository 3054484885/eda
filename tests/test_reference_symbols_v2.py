"""Development geometry screening, not independent recognition accuracy."""
from copy import deepcopy
from pathlib import Path
import sys,unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import reference_symbols_v2 as v2
import reference_symbols as v1
import evidence_base as eb
import test_reference_symbols as fixture


class NormalizedTests(unittest.TestCase):
    def test_scale_translation_and_output_coordinates(self):
        lines,items=fixture.SymbolGeometryTests().sample()
        for scale in [.5,1,2]:
            ls,its=deepcopy(lines),deepcopy(items)
            for objects,key in [(ls,'pdf_bbox'),(its,'bbox')]:
                for obj in objects:obj[key]=[n*scale+(17 if i%2==0 else 29) for i,n in enumerate(obj[key])]
            out=v2.discover(ls,its);self.assertEqual(len(out['candidate_frame_ids']),1)
            f=out['frames'][0];self.assertEqual(len(f['lead_observations']),3)
            self.assertEqual(f['label_items'][0]['bbox'],its[0]['bbox'])
            self.assertAlmostEqual(f['frame_bbox'][0],30*scale+17)
            self.assertEqual(out['design_use'],'not-authorized')

    def test_prose_shared_numbers_and_single_side_withheld_not_removed(self):
        lines,items=fixture.SymbolGeometryTests().sample();items[0]['text']='supply higher than 1.2 V'
        out=v2.discover(lines,items)
        self.assertFalse(out['candidate_frame_ids']);self.assertEqual(len(out['frames']),1)
        self.assertIn('label-not-compact-alphanumeric-token',out['frames'][0]['screen_reasons'])
        lines,items=fixture.SymbolGeometryTests().sample();items[2]['text']='01'
        out=v2.discover(lines,items);self.assertFalse(out['candidate_frame_ids'])
        self.assertIn('unresolved-lead-number',out['frames'][0]['screen_reasons'])
        lines=[s for s in lines if s['id'] not in ['z','g']]
        out=v2.discover(lines,items)
        self.assertIn('single-side-boundary-leads',out['frames'][0]['screen_reasons'])

    def test_missing_text_no_division_and_bad_height_refused(self):
        self.assertEqual(v2.discover([],[])['frames'],[])
        with self.assertRaisesRegex(ValueError,'Positive OCR height'):
            v2.discover([],[dict(id='bad',bbox=[0,1,2,1])])


class StoreTests(unittest.TestCase):
    item=fixture.SymbolStoreTests.item
    store=fixture.SymbolStoreTests.store
    setUp=fixture.SymbolStoreTests.setUp

    def test_versioned_record_restore_and_tampering(self):
        rid=v2.derive(self.root,self.stroke_id,self.ocr_id)['record_id']
        out=v2.resolve(self.root,rid)
        self.assertEqual(out['kind'],'reference-symbols-v2')
        with self.assertRaisesRegex(ValueError,'role required'):v1.resolve(self.root,rid)
        eb.backup(self.root,self.folder/'v2.zip');eb.restore(self.folder/'v2.zip',self.folder/'v2-restored')
        self.assertEqual(out,v2.resolve(self.folder/'v2-restored',rid))
        bad=deepcopy(out);bad['candidate_frame_ids']=['invented']
        forged=eb.save_artifact(self.root,bad,'test://forged-v2','pipeline-run',self.stroke_id,
            metadata={'role':v2.ROLE,'dependency_record_ids':[self.ocr_id]})
        with self.assertRaisesRegex(ValueError,'replay differs'):v2.resolve(self.root,forged)


if __name__=='__main__':unittest.main()
