from copy import deepcopy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import native_pinout as np
import pinout_scope as scope


class ScopeTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=scope.ROOT/'.runtime');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name);self.root=self.base/'store'
        self.make_pdf()

    def make_pdf(self,*,claim='3',name='GND',leads='2',duplicate=False):
        import pymupdf
        path=self.base/f'source-{claim}-{name}-{leads}-{duplicate}.pdf'
        with pymupdf.open() as pdf:
            p=pdf.new_page(width=300,height=300)
            p.insert_text((130,25),'DEV/DEVA\nTOP VIEW',fontsize=8)
            p.insert_text((80,60),'1',fontsize=8);p.insert_text((30,60),'GND',fontsize=8)
            p.insert_text((220,60),'2',fontsize=8);p.insert_text((240,60),'FB',fontsize=8)
            p.insert_text((140,85),'3\nGND',fontsize=8)
            p.insert_text((30,215),'3\nGND',fontsize=8)
            p.insert_text((100,140),f'MS PACKAGE\n{leads}-LEAD PLASTIC MSOP',fontsize=7)
            statement=f'EXPOSED PAD (PIN {claim}) IS {name},'
            if duplicate:statement+='\nEXPOSED PAD (PIN 4) IS GND,'
            p.insert_text((70,180),statement+'\nMUST BE SOLDERED TO PCB',fontsize=6)
            p.insert_text((5,280),'OUTSIDE',fontsize=6)
            pdf.save(path)
        self.path=path
        self.source=kb.add(self.root,path,'test://scope/'+path.stem,kind='datasheet')
        self.sid=eb.parse_pdf(self.root,self.source)['structure_record_id']
        pin_request=dict(schema_version=1,page=1,scope_label='unverified synthetic',crop=[20,10,280,250],
                         left_band=[79,86],right_band=[219,226],tolerance=1)
        self.pin_request=self.base/'pin.json';self.pin_request.write_bytes(eb.encode(pin_request))
        self.pid=np.derive(self.root,self.sid,self.pin_request)['record_id']
        self.pins=np.resolve(self.root,self.pid)
        blocks=self.pins['page_context']['blocks']
        def find(prefix):return next(b['id'] for b in blocks if b['text'].startswith(prefix))
        self.request=dict(schema_version=1,device_block_id=find('DEV/DEVA'),package_block_id=find('MS PACKAGE'),
                          pad_statement_block_id=find('EXPOSED PAD'),
                          pad_label_block_id=next(b['id'] for b in blocks if b['text'].strip()=='3\nGND' and b['bbox'][0]>100))
        self.rp=self.base/'scope.json';self.rp.write_bytes(eb.encode(self.request))

    def derive(self):return scope.derive(self.root,self.pid,self.rp)['record_id']

    def test_ordinary_ground_and_exposed_pad_stay_separate(self):
        rid=self.derive();v=scope.resolve(self.root,rid)['scope']
        self.assertEqual(v['device_labels'],['DEV','DEVA'])
        self.assertEqual(v['package']['label'],'MS')
        self.assertEqual(v['side_sequence'],'caption-sequence-candidate')
        self.assertEqual(v['counts'],dict(side_rows=2,exposed_pad_candidates=1,inventory_rows=3))
        a=scope.query(self.root,rid,'1')['matches'][0];b=scope.query(self.root,rid,'3')['matches'][0]
        self.assertEqual((a['name'],b['name']),('GND','GND'))
        self.assertEqual((a['role'],b['role']),('side-lead','exposed-pad'))
        self.assertEqual(v['completeness'],'not-proven')
        for selected in v['selected_blocks'].values():
            self.assertTrue(selected['native_text_supported']);eb.resolve_anchor(self.root,selected['evidence'])
        v['inventory'].clear()
        self.assertEqual(len(scope.resolve(self.root,rid)['scope']['inventory']),3)

    def test_missing_caption_and_native_text_mismatch_stay_unknown(self):
        request=dict(self.request,pad_statement_block_id=None,device_block_id=None,package_block_id=None)
        v=scope.build(self.root,self.pid,request)['scope']
        self.assertEqual(v['exposed_pad']['state'],'unresolved')
        self.assertEqual(v['package']['state'],'unresolved')
        self.assertEqual(v['side_sequence'],'package-unresolved')
        self.assertEqual(v['device_labels'],[])
        pins=deepcopy(self.pins)
        next(b for b in pins['page_context']['blocks'] if b['id']==self.request['package_block_id'])['text']='MS PACKAGE\n99-LEAD PLASTIC MSOP'
        interpreted=scope.interpret(pins,self.request)
        self.assertFalse(interpreted['selected_blocks']['package_block_id']['native_text_supported'])
        self.assertEqual(interpreted['package']['state'],'unresolved')

    def test_conflicting_pad_caption_and_sequence_not_silently_fixed(self):
        self.make_pdf(name='VSS',leads='3')
        v=scope.build(self.root,self.pid,self.request)['scope']
        self.assertEqual(v['exposed_pad']['state'],'caption-label-conflict')
        self.assertEqual(v['exposed_pad']['caption_claims'],[dict(number='3',name='VSS')])
        self.assertEqual(v['side_sequence'],'caption-sequence-mismatch')
        self.assertEqual(v['counts']['exposed_pad_candidates'],0)

    def test_ambiguous_collision_and_noninternal_labels_withheld(self):
        self.make_pdf(duplicate=True)
        self.assertEqual(scope.build(self.root,self.pid,self.request)['scope']['exposed_pad']['state'],'ambiguous-caption')
        self.make_pdf(claim='1')
        self.assertEqual(scope.build(self.root,self.pid,self.request)['scope']['exposed_pad']['state'],'caption-label-conflict')
        # The pure interpreter must withhold a collision, even with a matching caption.
        self.make_pdf()
        pins=deepcopy(self.pins);pins['geometry']['rows'][0]['number']='3'
        self.assertEqual(scope.interpret(pins,self.request)['exposed_pad']['state'],'side-number-collision')
        left=next(b['id'] for b in self.pins['page_context']['blocks'] if b['text'].strip()=='3\nGND' and b['bbox'][0]<100)
        v=scope.build(self.root,self.pid,dict(self.request,pad_label_block_id=left))['scope']
        self.assertEqual(v['exposed_pad']['state'],'label-outside-interior')
        pins=deepcopy(self.pins);pins['geometry']['clipped_words']=[0]
        v=scope.interpret(pins,self.request)
        self.assertEqual(v['exposed_pad']['state'],'crop-clipped')
        self.assertEqual(v['side_sequence'],'crop-clipped')
        pins=deepcopy(self.pins);pins['geometry']['rows'][0]['state']='unresolved-alignment'
        self.assertEqual(scope.interpret(pins,self.request)['side_sequence'],'side-pins-withheld')

    def test_selected_block_location_and_query_validation(self):
        for field in ('device_block_id','package_block_id','pad_statement_block_id','pad_label_block_id'):
            with self.assertRaisesRegex(ValueError,'Unique text'):scope.build(self.root,self.pid,dict(self.request,**{field:'missing'}))
        outside=next(b['id'] for b in self.pins['page_context']['blocks'] if b['text'].startswith('OUTSIDE'))
        with self.assertRaisesRegex(ValueError,'outside pinout crop'):scope.build(self.root,self.pid,dict(self.request,device_block_id=outside))
        for value in ('3\n','３',''):
            with self.assertRaisesRegex(ValueError,'Exact ASCII'):scope.query(self.root,'0'*64,value)
        self.rp.write_text('{"schema_version":1,"schema_version":1}',encoding='utf-8')
        with self.assertRaises(ValueError):self.derive()

    def test_cli_forgery_restore_isolation_and_supersession(self):
        cmd=[sys.executable,str(scope.ROOT/'scripts/pinout_scope.py'),'--root',str(self.root)]
        r=subprocess.run(cmd+['derive','--pinout',self.pid,'--request',str(self.rp)],capture_output=True,text=True)
        self.assertEqual(r.returncode,0,r.stdout+r.stderr)
        rid=kb.read_json_from_bytes(r.stdout.encode())['record_id'];before=scope.resolve(self.root,rid)
        forged=deepcopy(before);forged['scope']['inventory'][-1]['number']='4'
        fid=eb.save_artifact(self.root,forged,'test://forged-scope','pipeline-run',self.pid)
        with self.assertRaisesRegex(ValueError,'full current replay'):scope.resolve(self.root,fid)
        wrong=eb.save_artifact(self.root,before,'test://wrong-parent','pipeline-run',self.sid)
        with self.assertRaisesRegex(ValueError,'parent mismatch'):scope.resolve(self.root,wrong)
        eb.build_index(self.root)
        self.assertFalse(any(u.get('record_id')==rid for u in eb.evaluation_snapshot(self.root)['units']))
        eb.backup(self.root,self.base/'backup.zip');restored=self.base/'restored'
        eb.restore(self.base/'backup.zip',restored);eb.build_index(restored)
        self.assertEqual(scope.resolve(restored,rid),before);self.assertTrue(eb.doctor(restored)['ok'])
        out=self.base/'query.json';args=cmd+['query','--record',rid,'--number','3','--out',str(out)]
        self.assertEqual(subprocess.run(args,capture_output=True).returncode,0)
        original=out.read_bytes()
        self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0);self.assertEqual(out.read_bytes(),original)
        args[-1]=str(self.root/'untracked.json');self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0)
        kb.add(self.root,self.path,'test://superseding',kind='datasheet',supersedes=[self.source])
        with self.assertRaisesRegex(ValueError,'inactive'):scope.resolve(self.root,rid)


if __name__=='__main__':unittest.main()
