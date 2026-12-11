"""Package context is geometric candidate evidence, not authenticated applicability."""
from copy import deepcopy
from pathlib import Path
import json,sys,subprocess,unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import enet_module_store as em
import module_library_screen_v3 as screen
import ocr_pin_discovery as discovery
from verify_jlceda_enet_v2 import normalize_source
import test_module_library_screen_v3 as fixture


class PackageContextTests(unittest.TestCase):
    item=fixture.fixture.LabelTests.item
    store=fixture.fixture.LabelTests.store

    def setUp(self):
        fixture.ScreenTests.setUp(self)
        self.source['components']['seed']['props']['Supplier Footprint']='QFN-16'
        self.cid=self.import_declared_candidate()
        items=[self.item('qfn','QFN-16',10),self.item('a','1: VIN',40),self.item('b','2: GND',60),
               self.item('sot','SOT-89',160),self.item('c','1: WRONG',190),self.item('d','2: OTHER',210)]
        self.rid=self.store(items)
        self.plan['candidate_record_id']=self.cid;self.plan['ocr_labels']=[]
        self.plan['ocr_discovery']=[dict(component_id='seed',ocr_record_id=self.rid,selection='declared-package')]

    def import_declared_candidate(self):
        p=self.folder/'declared.json';p.write_bytes(eb.encode(normalize_source(json.dumps(self.source))))
        return em.import_candidate(self.root,p,['seed'],'test://declared-package','test-license',source_version=2)['candidate_record_id']

    def test_real_consumer_uses_declared_package_not_pin_answers(self):
        row=screen.build(self.root,self.plan)['components'][0]
        d=row['ocr_discovery'];self.assertEqual(d['state'],'declared-package-candidate')
        self.assertEqual(d['package_matched_groups'],[0])
        self.assertEqual([r['state'] for r in row['ocr_pin_labels']['rows']],['literal-exact']*2)
        self.assertEqual(d['package_declarations'][0]['source_pointer'],'/components/seed/props/Supplier Footprint')
        self.assertIn('ocr-physical-applicability-unverified',row['shortages'])
        # Prefer the declared package even though its pin names disagree.
        self.source['components']['seed']['props']['Supplier Footprint']='SOT-89'
        self.plan['candidate_record_id']=self.import_declared_candidate()
        row=screen.build(self.root,self.plan)['components'][0]
        self.assertEqual(row['ocr_discovery']['package_matched_groups'],[1])
        self.assertEqual([r['state'] for r in row['ocr_pin_labels']['rows']],['literal-different']*2)

    def test_declared_missing_unknown_conflict_and_literal_difference(self):
        found=discovery.build(self.root,self.rid)
        component=dict(id='new',source_pointer='/components/new',props={})
        for props,state in [({},'missing-package-declaration'),({'Package':None},'unsupported-package-declaration'),
            ({'Supplier Footprint':'QFN-16','Package':'SOT-89'},'conflicting-package-declarations'),
            ({'Package':'QFN16'},'package-not-found'),({'Package':'QFN-16 '},'unsupported-package-declaration')]:
            r=discovery.select_declared_package(found,dict(component,props=props))
            self.assertIsNone(r['selected_region']);self.assertEqual(r['state'],state)

    def test_two_matching_regions_and_shared_caption_are_ambiguous(self):
        items=[self.item('q1','QFN-16',10),self.item('a','1: VIN',40),self.item('b','2: GND',60),
               self.item('q2','QFN-16',160),self.item('c','1: VIN',190),self.item('d','2: GND',210)]
        self.plan['ocr_discovery'][0]['ocr_record_id']=self.store(items)
        row=screen.build(self.root,self.plan)['components'][0]
        self.assertEqual(row['ocr_discovery']['state'],'ambiguous-package-groups')
        self.assertIsNone(row['ocr_pin_labels'])
        # Two small groups sharing one caption cannot claim distinct package identity.
        items=[self.item('q','QFN-16',10),self.item('a','1: VIN',30),self.item('b','2: GND',40),
               self.item('c','3: OUT',85),self.item('d','4: EN',95)]
        c=discovery.caption_context(items,discovery.groups(items))
        self.assertEqual([l['state'] for l in c['associations']],['shared-caption-ambiguous']*2)

    def test_captions_embedded_nearby_duplicate_tie_and_budget(self):
        items=[self.item('caption','8-Pin WSON With Exposed Thermal Pad',10),self.item('a','1: VIN',40),self.item('b','2: GND',60)]
        c=discovery.caption_context(items,discovery.groups(items))
        self.assertEqual(c['associations'][0]['caption']['token'],'WSON')
        items.append(self.item('same','QFN-16',10))
        self.assertEqual(discovery.caption_context(items,discovery.groups(items))['associations'][0]['state'],'ambiguous-caption')
        items[0]['text']='WSON and QFN-16'
        c=discovery.caption_context(items,discovery.groups(items));self.assertEqual(len(c['captions']),1)
        with self.assertRaisesRegex(ValueError,'budget'):
            discovery.caption_context([self.item(str(i),'WSON',10) for i in range(513)],[])

    def test_source_caption_below_or_in_other_column_cannot_select(self):
        items=[self.item('late','QFN-16',100),self.item('a','1: VIN',40),self.item('b','2: GND',60)]
        self.assertEqual(discovery.caption_context(items,discovery.groups(items))['associations'][0]['state'],'no-caption-candidate')
        items[0]=self.item('other-column','QFN-16',10);items[0]['bbox']=[180,10,260,20]
        self.assertEqual(discovery.caption_context(items,discovery.groups(items))['associations'][0]['state'],'no-caption-candidate')

    def test_restore_cli_and_invalid_selection_mode(self):
        expected=screen.build(self.root,self.plan)
        eb.backup(self.root,self.folder/'backup.zip');eb.restore(self.folder/'backup.zip',self.folder/'restored')
        self.assertEqual(screen.build(self.folder/'restored',self.plan),expected)
        plan=self.folder/'plan.json';plan.write_bytes(eb.encode(self.plan));out=self.folder/'out.json'
        done=subprocess.run([sys.executable,str(Path(screen.__file__)),'--root',str(self.root),'--plan',str(plan),'--output',str(out)],capture_output=True)
        self.assertEqual(done.returncode,0,done.stdout);self.assertEqual(eb.read_json(out),expected)
        p=deepcopy(self.plan);p['ocr_discovery'][0]['selection']='best-pin-match'
        with self.assertRaises(Exception):screen.build(self.root,p)


if __name__=='__main__':unittest.main()
