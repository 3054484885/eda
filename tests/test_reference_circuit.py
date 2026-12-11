"""Reference-region candidates never turn location checks into engineering approval."""
from copy import deepcopy
from pathlib import Path
import json
import subprocess
import sys
import unittest
from unittest.mock import patch
import pymupdf
from jsonschema.exceptions import ValidationError

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import evidence_base as eb
import kb
import reference_circuit as ref
import test_module_peripheral_candidates as fixture


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        fixture.PeripheralTests.setUp(self)
        pdf=self.folder/'manual.pdf'
        with pymupdf.open() as doc:
            page=doc.new_page(width=300,height=300)
            page.insert_text((20,50),'Reference example')
            page.draw_line((20,70),(100,70));doc.save(pdf)
        self.sid=kb.add(self.root,pdf,'test://reference-pdf',kind='document',license='pdf-license')
        self.candidate=dict(schema_version=1,kind='reference-circuit-candidate',assessment='candidate-unreviewed',
            method='explicit-visual-transcription',region=dict(source_record_id=self.sid,page=1,bbox=[10,10,200,200]),
            components=[dict(id='U',label='reference seed',pins=[dict(id=str(i),net=n,evidence_bbox=[20,40,110,80]) for i,n in [(1,'INPUT'),(2,'GROUND')]])])
        self.path=self.folder/'candidate.json';self.path.write_bytes(eb.encode(self.candidate))
        self.rid=ref.ingest(self.root,self.path,'test://reference-candidate')['record_id']
        self.plan=dict(schema_version=1,kind='reference-circuit-comparison',reference_record_id=self.rid,
            target_record_id=self.cid,components=[dict(reference_component_id='U',target_component_id='seed',
                pins=[dict(reference_pin_id=str(i),target_pin_id=str(i)) for i in (1,2)])])

    def test_region_reference_complete_compare_restore_cli(self):
        result=ref.compare(self.root,self.plan)
        self.assertEqual(result['topology']['state'],'equal');self.assertEqual(result['coverage'],'all-selected-export-pins')
        self.assertEqual(result['reference']['license'],'pdf-license')
        self.assertEqual(result['reference']['transcription_verification'],'not-established')
        self.assertEqual(result['design_use'],'not-authorized')
        self.assertEqual(result['target']['candidate']['summary']['external_component_count'],5)
        eb.backup(self.root,self.folder/'backup.zip');eb.restore(self.folder/'backup.zip',self.folder/'restored')
        self.assertEqual(ref.compare(self.folder/'restored',self.plan),result)
        plan=self.folder/'plan.json';plan.write_bytes(eb.encode(self.plan));out=self.folder/'result.json'
        cmd=[sys.executable,str(Path(ref.__file__)),'--root',str(self.root),'compare','--plan',str(plan),'--output',str(out)]
        done=subprocess.run(cmd,capture_output=True);self.assertEqual(done.returncode,0,done.stdout)
        self.assertEqual(eb.read_json(out),result)
        saved=out.read_bytes();self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0);self.assertEqual(out.read_bytes(),saved)
        cmd[-1]=str(self.root/'forbidden');self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertFalse((self.root/'forbidden').exists())
        out.unlink();cmd[-1]=str(out);plan.write_bytes(eb.encode(dict(self.plan,extra=1)))
        done=subprocess.run(cmd,capture_output=True);self.assertNotEqual(done.returncode,0);self.assertFalse(done.stderr);self.assertFalse(out.exists())

    def test_unmapped_target_terminal_and_unknown_never_hidden(self):
        c=deepcopy(self.candidate);c['components'][0]['pins'].pop()
        self.path.write_bytes(eb.encode(c));rid=ref.ingest(self.root,self.path,'test://partial')['record_id']
        p=deepcopy(self.plan);p['reference_record_id']=rid;p['components'][0]['pins'].pop()
        result=ref.compare(self.root,p)
        self.assertEqual(result['coverage'],'partial-target');self.assertEqual(result['topology']['state'],'equal')
        self.assertEqual(result['unmapped_target_pins'][0]['pin']['id'],'2')
        c['components'][0]['pins'][0]['net']=None;self.path.write_bytes(eb.encode(c))
        p['reference_record_id']=ref.ingest(self.root,self.path,'test://unknown')['record_id']
        self.assertEqual(ref.compare(self.root,p)['topology']['state'],'unresolved')

    def test_resolve_cli_exports_active_source_without_overwrite_or_authority_write(self):
        out=self.folder/'resolved-reference.json'
        cmd=[sys.executable,str(Path(ref.__file__)),'--root',str(self.root),'resolve',
             '--record-id',self.rid,'--output',str(out)]
        done=subprocess.run(cmd,capture_output=True)
        self.assertEqual(done.returncode,0,done.stdout)
        self.assertEqual(eb.read_json(out),ref.resolve(self.root,self.rid))
        self.assertEqual(eb.read_json(out)['candidate'],self.candidate)
        before=out.read_bytes()
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertEqual(out.read_bytes(),before)
        cmd[-1]=str(self.root/'forbidden.json')
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertFalse((self.root/'forbidden.json').exists())
        old=self.folder/'replacement';old.write_bytes(b'revised source')
        kb.add(self.root,old,'test://revised-source',kind='document',supersedes=[self.sid])
        out.unlink();cmd[-1]=str(out)
        self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
        self.assertFalse(out.exists())

    def test_wrong_page_region_duplicate_and_promoted_candidate_refused_before_write(self):
        count=len(list((self.root/'records').glob('*.json')))
        cases=[]
        for changes in (dict(page=0),dict(page=2),dict(page=True),dict(bbox=[0,0,999,999]),dict(bbox=[50,50,10,10])):
            c=deepcopy(self.candidate);c['region'].update(changes);cases.append(c)
        c=deepcopy(self.candidate);c['components']*=2;cases.append(c)
        c=deepcopy(self.candidate);c['components'][0]['pins']*=2;cases.append(c)
        c=deepcopy(self.candidate);c['components'][0]['pins'][0]['evidence_bbox']=[0,0,50,50];cases.append(c)
        c=deepcopy(self.candidate);c['assessment']='validated';cases.append(c)
        for c in cases:
            self.path.write_bytes(eb.encode(c))
            with self.subTest(candidate=c),self.assertRaises((ValueError,ValidationError)):
                ref.ingest(self.root,self.path,'test://invalid')
            self.assertEqual(len(list((self.root/'records').glob('*.json'))),count)

    def test_mapping_history_evaluation_and_fingerprint_guards(self):
        for which in ('missing','repeat','wrong'):
            p=deepcopy(self.plan)
            if which=='missing':p['components'][0]['pins'].pop()
            if which=='repeat':p['components'][0]['pins'][1]=p['components'][0]['pins'][0]
            if which=='wrong':p['components'][0]['target_component_id']='no'
            with self.assertRaises(ValueError):ref.compare(self.root,p)
        old=self.folder/'new';old.write_bytes(b'new')
        kb.add(self.root,old,'test://revision',kind='document',supersedes=[self.sid])
        with self.assertRaisesRegex(ValueError,'Inactive'):ref.compare(self.root,self.plan)
        self.assertEqual(ref.compare(self.root,self.plan,require_active=False)['topology']['state'],'equal')
        label=kb.add(self.root,old,'test://labels',kind='retrieval-qrels')
        record,path=eb.load_record(self.root,self.rid)
        poisoned=kb.add(self.root,path,'test://poisoned',kind='pipeline-run',derived_from=self.sid,
            metadata={'role':'reference-circuit-candidate-v1','dependency_record_ids':[label]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):
            ref.compare(self.root,dict(self.plan,reference_record_id=poisoned),require_active=False)
        calls=[];real=ref.implementation
        def changed():
            value=real();calls.append(1)
            return dict(value,changed=True) if len(calls)>1 else value
        with patch.object(ref,'implementation',side_effect=changed),self.assertRaisesRegex(ValueError,'changed'):
            ref.compare(self.root,self.plan,require_active=False)


if __name__=='__main__':unittest.main()
