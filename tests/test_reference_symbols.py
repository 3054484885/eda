"""Geometry and source guards; synthetic OCR is not recognition evaluation."""
from copy import deepcopy
from pathlib import Path
import sys,unittest,subprocess
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import reference_symbols as symbols
import reference_strokes as strokes
import test_ocr_pin_labels as fixture
import pymupdf


class SymbolGeometryTests(unittest.TestCase):
    def sample(self):
        data=[('t','horizontal',[30,20,90,21]),('b','horizontal',[30,60,90,61]),
            ('l','vertical',[30,20,31,61]),('r','vertical',[89,20,90,61]),
            ('a','horizontal',[10,40,31,41]),('z','horizontal',[89,40,110,41]),
            ('g','vertical',[59,60,60,85])]
        line=[dict(id=i,axis=axis,pdf_bbox=b) for i,axis,b in data]
        items=[dict(id='name',text='ABC123',bbox=[40,30,80,40]),
            dict(id='pin1',text='01',bbox=[20,30,27,37]),dict(id='pin2',text='2',bbox=[92,30,98,37]),
            dict(id='pin3',text='3',bbox=[63,64,70,71])]
        return line,items

    def test_frame_label_and_three_leads_without_expected_part(self):
        lines,items=self.sample();out=symbols.discover(lines,items)
        frame=out['frames'][0]
        self.assertEqual(frame['label_items'][0]['text'],'ABC123')
        self.assertEqual({l['side']:l['number_items'][0]['text'] for l in frame['lead_observations']},
            {'left':'01','right':'2','bottom':'3'})
        self.assertTrue(all(l['electrical_connection']=='unknown' for l in frame['lead_observations']))
        self.assertEqual(out,symbols.discover(list(reversed(lines)),list(reversed(items))))

    def test_open_frame_missing_label_and_non_number_stay_unknown(self):
        lines,items=self.sample()
        self.assertFalse(symbols.discover(lines[1:],items)['frames'])
        self.assertFalse(symbols.discover(lines,items[1:])['frames'])
        items[1]['text']='1?'
        self.assertEqual(next(l for l in symbols.discover(lines,items)['frames'][0]['lead_observations'] if l['side']=='left')['number_state'],'unknown')

    def test_duplicate_numbers_multiple_labels_and_budgets(self):
        lines,items=self.sample();items[2]['text']='01'
        out=symbols.discover(lines,items)
        states={l['side']:l['number_state'] for l in out['frames'][0]['lead_observations']}
        self.assertEqual([states['left'],states['right']],['duplicate-number-ambiguous']*2)
        items.append(dict(id='other',text='XYZ456',bbox=[40,45,80,55]))
        self.assertEqual(symbols.discover(lines,items)['frames'][0]['label_state'],'ambiguous-labels')
        with self.assertRaisesRegex(ValueError,'Duplicate OCR'):symbols.discover(lines,items+[items[0]])
        with self.assertRaisesRegex(ValueError,'budget'):symbols.discover(lines,[dict(id=str(i)) for i in range(513)])

    def test_shared_numeric_item_is_not_assigned_twice(self):
        lines,items=self.sample()
        lines.append(dict(id='nearby',axis='horizontal',pdf_bbox=[10,45,31,46]))
        out=symbols.discover(lines,items)
        left=[l for l in out['frames'][0]['lead_observations'] if l['side']=='left']
        self.assertEqual(len(left),2)
        self.assertTrue(all(l['number_state']=='shared-item-ambiguous' for l in left))


class SymbolStoreTests(unittest.TestCase):
    item=fixture.LabelTests.item
    store=fixture.LabelTests.store

    def setUp(self):
        fixture.LabelTests.setUp(self)
        self.stroke_id=strokes.derive(self.root,self.sid,1,[10,10,200,200])['record_id']
        self.ocr_id=self.plan['ocr_record_id']

    def test_archive_restore_forgery_and_cli(self):
        rid=symbols.derive(self.root,self.stroke_id,self.ocr_id)['record_id']
        expected=symbols.resolve(self.root,rid)
        self.assertEqual(expected['topology'],'not-extracted')
        self.assertEqual(expected['frames'],[])
        self.assertEqual(expected['design_use'],'not-authorized')
        bad=deepcopy(expected);bad['topology']='verified'
        forged=eb.save_artifact(self.root,bad,'test://forged-symbol','pipeline-run',self.stroke_id,
            metadata={'role':symbols.ROLE,'dependency_record_ids':[self.ocr_id]})
        with self.assertRaisesRegex(ValueError,'replay differs'):symbols.resolve(self.root,forged)
        eb.backup(self.root,self.folder/'symbols.zip');eb.restore(self.folder/'symbols.zip',self.folder/'restored-symbols')
        self.assertEqual(symbols.resolve(self.folder/'restored-symbols',rid),expected)
        out=self.folder/'symbols.json'
        cmd=[sys.executable,str(Path(symbols.__file__)),'--root',str(self.root),'resolve','--record',rid,'--out',str(out)]
        self.assertEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertEqual(eb.read_json(out),expected)
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        cmd[-1]=str(self.root/'forbidden.json')
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertFalse((self.root/'forbidden.json').exists())

    def test_cross_source_model_tamper_evaluation_and_stale_rejected(self):
        rec,path=eb.load_record(self.root,self.ocr_id)
        payload=eb.read_json(path);payload['source']['record_id']='0'*64
        f=self.folder/'forged.json';f.write_bytes(eb.encode(payload))
        rid=kb.add(self.root,f,'test://cross-source',kind='ocr-candidates',derived_from=self.structure)
        with self.assertRaisesRegex(ValueError,'source mismatch'):symbols.build(self.root,self.stroke_id,rid)
        payload=eb.read_json(path);payload['producer']['adapter_sha256']='0'*64;f.write_bytes(eb.encode(payload))
        rid=kb.add(self.root,f,'test://wrong-adapter',kind='ocr-candidates',derived_from=self.structure,license=rec['license'])
        with self.assertRaisesRegex(ValueError,'implementation mismatch'):symbols.build(self.root,self.stroke_id,rid)
        label=kb.add(self.root,f,'test://eval',kind='evaluation-report')
        rid=kb.add(self.root,path,'test://poisoned',kind='ocr-candidates',derived_from=self.structure,
            metadata={'dependency_record_ids':[label]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):symbols.build(self.root,self.stroke_id,rid)
        self.store([self.item('changed','NEW',30)])
        with self.assertRaisesRegex(ValueError,'Inactive'):symbols.build(self.root,self.stroke_id,self.ocr_id)

    def test_rendered_symbol_and_source_bound_synthetic_ocr(self):
        source=self.folder/'symbol.pdf'
        with pymupdf.open() as doc:
            page=doc.new_page(width=300,height=300)
            page.draw_rect(pymupdf.Rect(80,80,180,140),width=.5)
            for a,b in [((50,110),(80,110)),((180,110),(215,110)),((130,140),(130,180))]:
                page.draw_line(a,b,width=.5)
            doc.save(source)
        sid=kb.add(self.root,source,'test://symbol',kind='document',license='pdf-license')
        structure=eb.parse_pdf(self.root,sid,previews=False)['structure_record_id']
        sr,_=eb.load_record(self.root,structure);source_record,_=eb.load_record(self.root,sid)
        with pymupdf.open(source) as doc:
            png=self.folder/'symbol.png';png.write_bytes(doc[0].get_pixmap(dpi=72).tobytes('png'))
        preview=kb.add(self.root,png,'test://symbol-preview',kind='pdf-page-preview',derived_from=sid,license='pdf-license')
        payload=deepcopy(self.payload)
        payload['source']=dict(record_id=sid,sha256=source_record['sha256'])
        payload['structure']=dict(record_id=structure,sha256=sr['sha256'])
        payload['pages'][0].update(preview_record_id=preview,rendered_image_sha256=kb.file_digest(png))
        items=[]
        for i,text,b in [('name','POWER99',[90,90,170,100]),('left','1',[70,100,77,107]),
                         ('right','2',[182,100,189,107]),('bottom','3',[132,143,139,150])]:
            a,c,d,e=b
            items.append(dict(id=i,text=text,bbox=b,pixel_quad=[[a,c],[d,c],[d,e],[a,e]],confidence=.2,assessment='candidate-unreviewed'))
        payload['pages'][0]['items']=items;payload['summary']['candidate_lines']=len(items)
        oid=fixture.ocr.import_candidate_payload(self.root,payload)[0]
        stroke_id=strokes.derive(self.root,sid,1,[30,60,230,200])['record_id']
        result=symbols.build(self.root,stroke_id,oid)
        self.assertEqual(len(result['frames']),1)
        self.assertEqual({l['side']:l['number_items'][0]['text'] for l in result['frames'][0]['lead_observations']},
            {'left':'1','right':'2','bottom':'3'})
        rid=symbols.derive(self.root,stroke_id,oid)['record_id']
        self.assertEqual(symbols.resolve(self.root,rid),result)


if __name__=='__main__':unittest.main()
