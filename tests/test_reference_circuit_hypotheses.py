from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import reference_circuit_hypotheses as circuits
import reference_port_graph as graphs
import reference_passive_bodies_v3 as resistors
import reference_capacitor_bodies as caps
import evidence_base as eb
import test_reference_port_graph as gf
import test_reference_capacitor_bodies as cf
import test_reference_lead_contacts as fixtures


class HypothesisTests(unittest.TestCase):
    def scene(self):
        gray, symbol, r, c = gf.GraphTests().scene()
        return graphs.compose(gray, [0, 0], 2, symbol, r, c)

    def test_automatic_island_and_partition_preserve_every_port(self):
        graph = self.scene(); before = deepcopy(graph)
        value = circuits.assemble(graph, [])
        self.assertEqual(value['coverage'], dict(components=2, ports=4, islands=1, completeness='not-established'))
        self.assertEqual(sum(len(n['port_ids']) for n in value['islands'][0]['net_hypotheses']), 4)
        self.assertTrue(all(c['identity'] == 'unknown' for c in value['components']))
        self.assertTrue(all(p['physical_pin'] == 'unknown' for c in value['components'] for p in c['ports']))
        self.assertEqual(graph, before)
        graph['components'].reverse(); graph['ports'].reverse()
        self.assertEqual(circuits.assemble(graph, []), value)

    def test_missing_and_ambiguous_keep_island_members_without_inventing_nc(self):
        graph = self.scene()
        graph['ports'][0]['region_ids'] = []
        graph['ports'][1]['region_ids'] = ['a', 'b']
        out = circuits.assemble(graph, [])
        ports = [p for c in out['components'] for p in c['ports']]
        self.assertEqual(sum(p['net_hypothesis'] is None for p in ports), 2)
        self.assertEqual(out['coverage']['ports'], len(graph['ports']))
        self.assertTrue(any(n['ambiguous_port_ids'] for i in out['islands'] for n in i['net_hypotheses']))

    def test_exact_pin_numbers_duplicate_and_unknown(self):
        graph = self.scene()
        frame = [p for p in graph['ports'] if p['component_id'].startswith('frame:')]
        for p in frame:
            p.update(number_state='unique-geometric-candidate', number_items=[dict(id='n'+p['id'], text='01', bbox=[1,1,2,2])])
        c = next(c for c in circuits.assemble(graph, [])['components'] if c['id'].startswith('frame:'))
        self.assertEqual(c['duplicate_pin_numbers'], ['01'])
        self.assertIn('duplicate-pin-number', c['issues'])
        frame[0]['number_items'][0]['text'] = '1'
        c = next(c for c in circuits.assemble(graph, [])['components'] if c['id'].startswith('frame:'))
        self.assertEqual(c['duplicate_pin_numbers'], [])
        self.assertEqual({p['pin_number_candidate'] for p in c['ports']}, {'1','01'})

    def test_values_are_all_observations_and_shared_values_remain_conflicts(self):
        graph = self.scene()
        for c in graph['components']:
            c['bbox_pdf']=[10,10,30,30]
        items=[dict(id='a',text='10µF',bbox=[15,15,20,20]),dict(id='b',text='3.3V',bbox=[15,20,20,25]),dict(id='c',text='22uF',bbox=[18,18,22,22])]
        out=circuits.assemble(graph,items)
        self.assertTrue(all([v['text'] for v in c['value_observations']]==['10µF','22uF'] for c in out['components']))
        self.assertEqual(sum(c['kind']=='shared-value-observation' for c in out['conflicts']),2)
        self.assertTrue(all(c['value']=='unknown' and c['polarity']=='unknown' for c in out['components']))

    def test_empty_duplicate_and_unknown_component(self):
        self.assertEqual(circuits.assemble(dict(components=[],ports=[],conflicts=[]),[])['coverage']['islands'],0)
        graph=self.scene();graph['ports'].append(deepcopy(graph['ports'][0]))
        with self.assertRaisesRegex(ValueError,'Duplicate port'):circuits.assemble(graph,[])
        graph=self.scene();graph['ports'][0]['component_id']='unknown'
        with self.assertRaisesRegex(ValueError,'Unknown port'):circuits.assemble(graph,[])


class HypothesisStoreTests(unittest.TestCase):
    item=fixtures.ContactStoreTests.item
    store=fixtures.ContactStoreTests.store
    setUp=fixtures.ContactStoreTests.setUp

    def test_pdf_positive_archive_restore_forgery_and_source_revision(self):
        import json, kb
        cf.CapacitorStoreTests.rendered(self,False)
        valid=[]
        for path in (self.root/'records').glob('*.json'):
            record=json.loads(path.read_text())
            if record.get('metadata',{}).get('role')!=caps.ROLE:continue
            try:value=caps.resolve(self.root,record['record_id'])
            except ValueError:continue
            valid.append((record['record_id'],value))
        cid,cap=valid[0]
        rid=resistors.derive(self.root,cap['stroke_record_id'],cap['ocr_record_id'])['record_id']
        gid=graphs.derive(self.root,rid,cid)['record_id']
        hid=circuits.derive(self.root,gid)['record_id'];value=circuits.resolve(self.root,hid)
        self.assertTrue(value['components']);self.assertTrue(value['islands'])
        eb.backup(self.root,self.folder/'circuit.zip');eb.restore(self.folder/'circuit.zip',self.folder/'restored-circuit')
        self.assertEqual(circuits.resolve(self.folder/'restored-circuit',hid),value)
        forged=deepcopy(value);forged['components'][0]['value']='10uF'
        fid=eb.save_artifact(self.root,forged,'test://forged-circuit','pipeline-run',gid,metadata={'role':circuits.ROLE})
        with self.assertRaisesRegex(ValueError,'replay differs'):circuits.resolve(self.root,fid)
        evaluation=eb.save_artifact(self.root,value,'test://circuit-evaluation','evaluation-report',gid)
        poisoned=eb.save_artifact(self.root,value,'test://poisoned-circuit','pipeline-run',evaluation,metadata={'role':circuits.ROLE})
        with self.assertRaisesRegex(ValueError,'evaluation-excluded'):circuits.resolve(self.root,poisoned)
        source,pdf=eb.load_record(self.root,cap['source_record_id'])
        new=self.folder/'revision.pdf';new.write_bytes(pdf.read_bytes()+b'%revision')
        kb.add(self.root,new,source['source_uri'],kind=source['kind'],license=source['license'])
        with self.assertRaisesRegex(ValueError,'Inactive'):circuits.resolve(self.root,hid)


if __name__=='__main__':unittest.main()
