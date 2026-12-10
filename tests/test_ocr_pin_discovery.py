"""Synthetic geometry/provenance/consumer tests, not recognition accuracy."""
from copy import deepcopy
from pathlib import Path
import json
import subprocess
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import ocr_candidates as ocr
import ocr_pin_discovery as discovery
import module_library_screen_v3 as screen
import test_module_library_screen_v3 as fixture


class DiscoveryTests(unittest.TestCase):
    item=fixture.fixture.LabelTests.item
    store=fixture.fixture.LabelTests.store

    def setUp(self):
        fixture.ScreenTests.setUp(self)
        self.plan['ocr_labels']=[]
        self.plan['ocr_discovery']=[dict(component_id='seed',ocr_record_id=self.label_plan['ocr_record_id'])]

    def test_unique_region_consumed_without_target_based_selection(self):
        found=discovery.build(self.root,self.label_plan['ocr_record_id'])
        self.assertEqual(found['selected_region'],[20,20,100,50])
        self.assertEqual(found['state'],'unique-candidate')
        r=screen.build(self.root,self.plan)['components'][0]
        self.assertEqual([v['state'] for v in r['ocr_pin_labels']['rows']],['literal-exact']*2)
        self.assertEqual(r['ocr_discovery'],found)
        self.assertEqual(r['state'],'withheld')
        self.assertIn('ocr-physical-applicability-unverified',r['shortages'])

    def test_translation_scale_order_and_mpn_independence(self):
        items=[self.item('z','17: ENABLE_N',25),self.item('a','09: OTHER',45)]
        baseline=discovery.groups(items)
        moved=deepcopy(items)
        for item in moved:
            item['bbox']=[v*1.5+(30 if i%2==0 else 60) for i,v in enumerate(item['bbox'])]
        actual=discovery.groups(list(reversed(moved)))
        self.assertEqual([i['text'] for i in actual[0]['items']],[i['text'] for i in baseline[0]['items']])
        self.assertEqual(actual[0]['region'],[60,97.5,180,142.5])
        self.assertIsNone(discovery.groups([items[0]])[0].get('selected_region'))

    def test_multiple_groups_and_singletons_block_selection_even_if_target_matches(self):
        for extra in ([self.item('other','7: ENABLE',200)],
                      [self.item('other','7: ENABLE',200),self.item('other2','8: GND',220)]):
            rid=self.store(self.items+extra)
            self.plan['ocr_discovery'][0]['ocr_record_id']=rid
            r=screen.build(self.root,self.plan)['components'][0]
            self.assertEqual(r['ocr_discovery']['state'],'ambiguous')
            self.assertIsNone(r['ocr_pin_labels'])
            self.assertIn('ocr-discovery-ambiguous',r['shortages'])

    def test_empty_unsupported_grammar_and_duplicate_number_are_not_truth(self):
        for items in ([],[self.item('a','1 2 3',20)],[self.item('a','1: VIN',20)]):
            rid=self.store(items);found=discovery.build(self.root,rid)
            self.assertEqual(found['state'],'insufficient-labels')
            self.assertIsNone(found['selected_region'])
        rid=self.store([self.item('a','1: VIN',20),self.item('b','1: GND',40)])
        self.plan['ocr_discovery'][0]['ocr_record_id']=rid
        row=screen.build(self.root,self.plan)['components'][0]
        self.assertEqual([r['state'] for r in row['ocr_pin_labels']['rows']],['ambiguous-ocr-number']*2)

    def test_binding_schema_stale_and_input_budgets(self):
        p=deepcopy(self.plan);p['ocr_labels']=[self.label_plan]
        with self.assertRaisesRegex(ValueError,'unique'):screen.build(self.root,p)
        for key,value in [('region',[0,0,10,10]),('component_id','missing'),('ocr_record_id','invalid')]:
            p=deepcopy(self.plan);p['ocr_discovery'][0][key]=value
            with self.subTest(key=key),self.assertRaises(Exception):screen.build(self.root,p)
        with self.assertRaisesRegex(ValueError,'budget'):
            discovery.groups([self.item(str(i),'1: GND',20) for i in range(513)])
        self.store([self.item('new','1: VIN',20)])
        with self.assertRaisesRegex(ValueError,'Inactive'):screen.build(self.root,self.plan)

    def test_unparsed_crossing_text_preserved_and_clipping_withheld(self):
        rid=self.store(self.items+[self.item('crossing','WARNING',35)])
        # Same geometry lies inside the discovery rectangle; it remains unparsed.
        self.plan['ocr_discovery'][0]['ocr_record_id']=rid
        row=screen.build(self.root,self.plan)['components'][0]
        self.assertIn('crossing',row['ocr_discovery']['unparsed_item_ids'])
        self.assertIn('crossing',row['ocr_pin_labels']['unparsed_item_ids'])
        crossing=self.item('crossing','WARNING',45)
        rid=self.store(self.items+[crossing]);self.plan['ocr_discovery'][0]['ocr_record_id']=rid
        row=screen.build(self.root,self.plan)['components'][0]
        self.assertIn('ocr-region-clipped',row['shortages'])

    def test_restore_and_existing_cli(self):
        expected=screen.build(self.root,self.plan)
        eb.backup(self.root,self.folder/'b.zip');eb.restore(self.folder/'b.zip',self.folder/'restored')
        self.assertEqual(screen.build(self.folder/'restored',self.plan),expected)
        plan=self.folder/'auto.json';plan.write_bytes(eb.encode(self.plan));out=self.folder/'result.json'
        done=subprocess.run([sys.executable,str(Path(screen.__file__)),'--root',str(self.root),
            '--plan',str(plan),'--output',str(out)],capture_output=True)
        self.assertEqual(done.returncode,0,done.stdout)
        self.assertEqual(eb.read_json(out),expected)

    def test_discovery_rejects_forged_model_and_evaluation_dependencies(self):
        record,path=eb.load_record(self.root,self.label_plan['ocr_record_id'])
        payload=eb.read_json(path);payload['producer']['model_manifest_sha256']='0'*64
        f=self.folder/'forged.json';f.write_bytes(eb.encode(payload))
        rid=kb.add(self.root,f,'test://forged-discovery',kind='ocr-candidates',derived_from=self.structure)
        with self.assertRaisesRegex(ValueError,'model identity'):discovery.build(self.root,rid)
        evaluation=kb.add(self.root,f,'test://evaluation',kind='evaluation-report')
        rid=kb.add(self.root,path,'test://eval-discovery',kind='ocr-candidates',derived_from=self.structure,
            metadata={'dependency_record_ids':[evaluation]})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):discovery.build(self.root,rid)


if __name__=='__main__':unittest.main()
