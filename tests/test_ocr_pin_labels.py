"""Synthetic OCR candidates test literal diagnostics, not OCR recognition quality."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest
import subprocess
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import ocr_candidates as ocr
import ocr_pin_labels as labels
import enet_module_store as em
from verify_jlceda_enet_v2 import normalize_source
import json
import test_reference_circuit as fixture
import pymupdf


class LabelTests(unittest.TestCase):
    def setUp(self):
        fixture.ReferenceTests.setUp(self)
        for number,name in [('1','VIN'),('2','GND')]:
            self.source['components']['seed']['pinInfoMap'][number]['name']=name
        named=self.folder/'named.json'
        named.write_bytes(eb.encode(normalize_source(json.dumps(self.source))))
        self.cid=em.import_candidate(self.root,named,['seed'],'test://named','test-license',source_version=2)['candidate_record_id']
        self.structure=eb.parse_pdf(self.root,self.sid)['structure_record_id']
        sr,_=eb.load_record(self.root,self.structure)
        source,path=eb.load_record(self.root,self.sid)
        with pymupdf.open(path) as doc:
            pix=doc[0].get_pixmap(dpi=72,alpha=False)
            png=self.folder/'ocr.png';png.write_bytes(pix.tobytes('png'))
        preview=kb.add(self.root,png,'test://ocr-image',kind='pdf-page-preview',derived_from=self.sid)
        m=ocr.read_json(ocr.MODEL_MANIFEST)
        self.payload=dict(schema_version=1,kind='ocr-candidates',source=dict(record_id=self.sid,sha256=source['sha256']),
            structure=dict(record_id=self.structure,sha256=sr['sha256']),
            producer=dict(engine=m['engine'],engine_version=m['engine_version'],runtime=m['runtime'],runtime_version=m['runtime_version'],
                provider=m['provider'],adapter_sha256=kb.file_digest(Path(ocr.__file__)),schema_sha256=kb.file_digest(ocr.SCHEMA),
                model_manifest_sha256=kb.file_digest(ocr.MODEL_MANIFEST),runtime_config_sha256=kb.file_digest(ocr.RUNTIME_CONFIG),
                model_assets=[{k:a[k] for k in ('path','sha256','bytes')} for a in m['assets']]),
            run=dict(dpi=72,coordinate_system=ocr.COORDINATES,batch_pages=[1],started_at='2026-12-10T00:00:00Z',
                finished_at='2026-12-10T00:00:01Z',elapsed_seconds=1,state='completed',warnings=[]),
            pages=[dict(page=1,state='completed',preview_record_id=preview,rendered_image_sha256=kb.file_digest(png),
                pixel_size=[300,300],pdf_size_points=[300,300],error=None,items=[])],
            summary=dict(selected_pages=1,completed_pages=1,failed_pages=0,candidate_lines=0,assessment='candidate-unreviewed',engineering='unverified'))
        self.items=[self.item('a','1: VIN',20),self.item('b','2: GND',40)]
        self.plan=dict(schema_version=1,kind='ocr-pin-label-plan',candidate_record_id=self.cid,
            component_id='seed',region=[10,10,150,100],ocr_record_id=self.store(self.items))

    def item(self,i,text,y):
        return dict(id=i,text=text,confidence=.2,bbox=[20,y,100,y+10],
            pixel_quad=[[20,y],[100,y],[100,y+10],[20,y+10]],assessment='candidate-unreviewed')

    def store(self,items):
        p=deepcopy(self.payload);p['pages'][0]['items']=items;p['summary']['candidate_lines']=len(items)
        return ocr.import_candidate_payload(self.root,p)[0]

    def test_literal_differences_restore_and_cli(self):
        r=labels.build(self.root,self.plan)
        self.assertEqual(len(r['rows']),2)
        self.assertEqual([row['state'] for row in r['rows']],['literal-exact','literal-exact'])
        self.assertEqual(r['design_use'],'not-authorized')
        self.assertEqual(r['selected_items'][0]['confidence'],.2)
        self.assertFalse(r['unmatched_target_pins'])
        eb.backup(self.root,self.folder/'b.zip');eb.restore(self.folder/'b.zip',self.folder/'restored')
        self.assertEqual(labels.build(self.folder/'restored',self.plan),r)
        plan=self.folder/'plan.json';plan.write_bytes(eb.encode(self.plan));out=self.folder/'out.json'
        cmd=[sys.executable,str(Path(labels.__file__)),'--root',str(self.root),'--plan',str(plan),'--output',str(out)]
        done=subprocess.run(cmd,capture_output=True);self.assertEqual(done.returncode,0,done.stdout)
        self.assertEqual(eb.read_json(out),r)
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)

    def test_literal_spacing_difference_and_unknown_export_name(self):
        p=dict(self.plan,ocr_record_id=self.store([self.item('a','1: V IN',20)]))
        r=labels.build(self.root,p)
        self.assertEqual(r['rows'][0]['state'],'literal-different')
        self.assertEqual(r['rows'][0]['name'],'V IN')
        self.assertEqual([pin['number'] for pin in r['unmatched_target_pins']],['2'])
        self.source['components']['seed']['pinInfoMap']['1']['name']=''
        self.source['components']['seed']['props']['fixture']='unknown-name-case'
        unknown=self.folder/'unknown.json'
        unknown.write_bytes(eb.encode(normalize_source(json.dumps(self.source))))
        cid=em.import_candidate(self.root,unknown,['seed'],'test://unnamed','test-license',source_version=2)['candidate_record_id']
        r=labels.build(self.root,dict(p,candidate_record_id=cid))
        self.assertEqual(r['rows'][0]['state'],'unknown-export-name')
        self.assertEqual(r['physical_mapping'],'not-proven')

    def test_duplicates_leading_zero_and_unparsed_keep_unknown(self):
        for items in ([self.item('a','01: VIN',20)],
                      [self.item('a','1: VIN',20),self.item('b','1: GND',40)],
                      [self.item('a','1 2 3',20)]):
            p=dict(self.plan,ocr_record_id=self.store(items));r=labels.build(self.root,p)
            self.assertEqual(len(r['unmatched_target_pins']),2)
            self.assertEqual(r['design_use'],'not-authorized')

    def test_clipped_region_withholds_all_labels_and_extra_pins(self):
        p=dict(self.plan,region=[25,10,150,100]);r=labels.build(self.root,p)
        self.assertEqual(r['region_state'],'clipped');self.assertEqual(len(r['unmatched_target_pins']),2)
        p=dict(self.plan,ocr_record_id=self.store([self.item('a','1: VIN',20)]));r=labels.build(self.root,p)
        self.assertEqual(len(r['unmatched_target_pins']),1)

    def test_policy_source_and_model_rejections(self):
        with self.assertRaises(Exception):labels.build(self.root,dict(self.plan,schema_version=True))
        with self.assertRaises(ValueError):labels.build(self.root,dict(self.plan,region=[0,0,999,999]))
        with self.assertRaises(ValueError):labels.build(self.root,dict(self.plan,component_id='absent'))
        record,path=eb.load_record(self.root,self.plan['ocr_record_id']);bad=eb.read_json(path)
        bad['producer']['model_manifest_sha256']='0'*64
        f=self.folder/'bad.json';f.write_bytes(eb.encode(bad))
        rid=kb.add(self.root,f,'test://bad',kind='ocr-candidates',derived_from=self.structure)
        with self.assertRaisesRegex(ValueError,'model identity'):labels.build(self.root,dict(self.plan,ocr_record_id=rid))
        ev=kb.add(self.root,f,'test://eval',kind='evaluation-report')
        rid=kb.add(self.root,path,'test://eval-child',kind='ocr-candidates',derived_from=self.structure,
            metadata={'dependency_record_ids':[ev]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):labels.build(self.root,dict(self.plan,ocr_record_id=rid))


if __name__=='__main__':unittest.main()
