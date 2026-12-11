from copy import deepcopy
from pathlib import Path
import sys,unittest
from unittest.mock import patch
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import reference_port_graph as graph
import reference_capacitor_bodies as caps
import reference_passive_bodies_v3 as resistors
import reference_strokes as raster
import evidence_base as eb
import test_reference_raster_paths as path_fixtures
import test_reference_capacitor_bodies as cap_fixtures
import test_reference_lead_contacts as fixtures


class GraphTests(unittest.TestCase):
    def scene(self):
        gray,symbol=path_fixtures.RasterPathTests().scene()
        # A second synthetic component sits on the same input/output wires.
        gray[45:80,15]=0;gray[45:80,120]=0
        gray[79,15:121]=0
        c=dict(id='cap0',orientation='vertical',bbox_pdf=[3,28,12,32],port_observations=[[7.5,28],[7.5,32]],label_item_id='label',label_geometry_relation='disjoint')
        gray[56:60,10:21]=0;gray[62:65,10:21]=0
        # Break the line only at the component; the opposite branch joins at bottom.
        gray[60:62,15]=255
        report=dict(body_candidates=[c],label_observations=[dict(label=dict(id='label',text='C1',bbox=[14,28,24,36]))])
        empty=dict(body_candidates=[],label_observations=[])
        return gray,symbol,empty,report

    def test_joint_graph_has_shared_regions_and_unknown_electrical_pins(self):
        gray,symbol,r,c=self.scene();before=gray.copy();original=deepcopy(symbol)
        result=graph.compose(gray,[0,0],2,symbol,r,c)
        self.assertEqual(result['coverage']['components'],2)
        self.assertEqual(result['coverage']['ports'],4)
        self.assertTrue(result['shared_regions'])
        self.assertTrue(all(p['electrical_pin']=='unknown' for p in result['ports']))
        self.assertTrue(all(e['electrical_connection']=='unknown' for e in result['region_incidence']))
        self.assertEqual(symbol,original);np.testing.assert_array_equal(gray,before)

    def test_full_ocr_frame_label_is_projected_without_losing_source_identity(self):
        gray,symbol,r,c=self.scene()
        symbol['frames'][0]['label_items']=[dict(id='ocr-frame',text='U17',bbox=[23,16,30,22],
            confidence=.8,pixel_quad=[[46,32],[60,32],[60,44],[46,44]],assessment='candidate-unreviewed')]
        result=graph.compose(gray,[0,0],2,symbol,r,c)
        frame=next(i for i in result['components'] if i['id']=='frame:f0')
        self.assertEqual(frame['label_items'],[dict(id='ocr-frame',text='U17',bbox=[23,16,30,22])])
        self.assertIn('confidence',symbol['frames'][0]['label_items'][0])

    def test_same_body_competing_labels_are_conflict_not_silently_merged(self):
        gray,symbol,r,c=self.scene()
        other=deepcopy(c['body_candidates'][0]);other.update(id='other',label_item_id='other-label')
        c['body_candidates'].append(other)
        c['label_observations'].append(dict(label=dict(id='other-label',text='C9',bbox=[14,28,24,36])))
        out=graph.compose(gray,[0,0],2,symbol,r,c)
        self.assertEqual(out['coverage']['components'],3)
        self.assertTrue(any(i['kind']=='body-mask-overlap' for i in out['conflicts']))
        c['body_candidates'].reverse();c['label_observations'].reverse()
        self.assertEqual(graph.compose(gray,[0,0],2,symbol,r,c),out)

    def test_missing_probe_never_becomes_nc_and_multiplicity_preserved(self):
        gray,symbol,r,c=self.scene();gray[44:47,34:37]=255
        out=graph.compose(gray,[0,0],2,symbol,r,c)
        missing=[p for p in out['ports'] if p['component_id']=='frame:f0' and p['side']=='left'][0]
        self.assertEqual(missing['region_ids'],[]);self.assertEqual(missing['electrical_pin'],'unknown')
        gray[44,35]=0;gray[46,35]=0
        out=graph.compose(gray,[0,0],2,symbol,r,c)
        ambiguous=[p for p in out['ports'] if p['component_id']=='frame:f0' and p['side']=='left'][0]
        self.assertEqual(len(ambiguous['region_ids']),2)
        self.assertTrue(all(e['multiplicity']=='ambiguous-regions' for e in out['region_incidence'] if e['port_id']==ambiguous['id']))

    def test_invalid_body_and_budget_reject(self):
        gray,symbol,r,c=self.scene();bad=deepcopy(c);bad['body_candidates'][0]['orientation']='oblique'
        with self.assertRaisesRegex(ValueError,'orientation'):graph.compose(gray,[0,0],2,symbol,r,bad)
        with self.assertRaisesRegex(ValueError,'frame budget'):graph.compose(gray,[0,0],2,dict(frames=symbol['frames']*129),r,c)
        bad=deepcopy(c);bad['body_candidates']*=2
        with self.assertRaisesRegex(ValueError,'Duplicate body'):graph.compose(gray,[0,0],2,symbol,r,bad)


class GraphStoreTests(unittest.TestCase):
    item=fixtures.ContactStoreTests.item
    store=fixtures.ContactStoreTests.store
    setUp=fixtures.ContactStoreTests.setUp

    def test_source_bound_graph_archive_restore_forgery_and_revision(self):
        import kb
        cap_fixtures.CapacitorStoreTests.rendered(self,False)
        # Use an actual source-rendered positive, not the blank legacy fixture.
        import json
        valid=[]
        for path in (self.root/'records').glob('*.json'):
            record=json.loads(path.read_text(encoding='utf-8'))
            if record.get('metadata',{}).get('role')!=caps.ROLE:continue
            try:value=caps.resolve(self.root,record['record_id'])
            except ValueError:continue
            valid.append((record['record_id'],value))
        self.assertEqual(len(valid),1)
        c,cap=valid[0]
        r=resistors.derive(self.root,cap['stroke_record_id'],cap['ocr_record_id'])['record_id']
        rid=graph.derive(self.root,r,c)['record_id'];value=graph.resolve(self.root,rid)
        self.assertTrue(value['components']);self.assertTrue(value['ports'])
        eb.backup(self.root,self.folder/'graph.zip');eb.restore(self.folder/'graph.zip',self.folder/'restored-graph')
        self.assertEqual(graph.resolve(self.folder/'restored-graph',rid),value)
        forged=deepcopy(value);forged['coverage']['unique_region_ports']=999
        fid=eb.save_artifact(self.root,forged,'test://forged-graph','pipeline-run',r,metadata={'role':graph.ROLE,'dependency_record_ids':[c]})
        with self.assertRaisesRegex(ValueError,'replay differs'):graph.resolve(self.root,fid)
        eb.build_index(self.root);self.assertTrue(eb.doctor(self.root)['ok'])
        source,pdf=eb.load_record(self.root,cap['source_record_id'])
        newer=self.folder/'new-graph.pdf';newer.write_bytes(pdf.read_bytes()+b'%revision')
        kb.add(self.root,newer,source['source_uri'],kind=source['kind'],license=source['license'])
        with self.assertRaisesRegex(ValueError,'Inactive'):graph.resolve(self.root,rid)

    def test_wrong_inputs_and_evaluation_dependency_refused(self):
        r=resistors.derive(self.root,self.stroke_id,self.ocr_id)['record_id']
        c=caps.derive(self.root,self.stroke_id,self.ocr_id)['record_id']
        with self.assertRaises(ValueError):graph.build(self.root,c,r)
        value=graph.build(self.root,r,c)
        evaluation=eb.save_artifact(self.root,{},'test://graph-evaluation','evaluation-report',r)
        fid=eb.save_artifact(self.root,value,'test://poison-graph','pipeline-run',r,metadata={'role':graph.ROLE,'dependency_record_ids':[c,evaluation]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):graph.resolve(self.root,fid)


if __name__=='__main__':unittest.main()
