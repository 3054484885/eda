"""Observed ENET data must survive the real module/store consumers without guessed props."""
import copy
import datetime
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import kb
import enet_module as module
import enet_module_store as store
import module_evidence as me
import schematic_evidence_store as schematic
from verify_jlceda_enet_v2 import normalize_source
from verify_jlceda_probe import ROOT


def report_bytes(net='GND'):
    def part(cid, pins):
        return dict(props={'Unique ID':cid, 'Designator':'U1'}, pinInfoMap=pins)
    source=dict(version='2.0.0', components={
        'core':part('core', {'01':dict(name='',number='01',net=net), '2':dict(name='NC',number='2',net='',props={})}),
        'peer':part('peer', {'1':dict(name='GND',number='1',net=net)})},
        designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
    return eb.encode(normalize_source('\ufeff'+json.dumps(source)+'\r\n'))


class ObservedModuleTests(unittest.TestCase):
    def setUp(self):
        (ROOT/'.runtime').mkdir(exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name)
        self.root=self.folder/'store'
        self.input=self.folder/'report.json'
        self.input.write_bytes(report_bytes())

    def add(self, **kwargs):
        return store.import_candidate(self.root,self.input,['core'],'test://observed','test-license',source_version=2,**kwargs)

    def test_explicit_version_retains_absence_boundary_and_empty_name(self):
        raw=report_bytes()
        with self.assertRaises(Exception):
            module.build_candidate(raw,['core'])
        c=module.build_candidate(raw,['core'],source_version=2)
        p=c['components'][0]['pins'][0]
        self.assertEqual(c['schema_version'],2)
        self.assertEqual((p['name'],p['number'],p['props'],p['props_state'],p['props_source_pointer']),('', '01',None,'absent-in-source',None))
        self.assertEqual(c['components'][0]['pins'][1]['props'],{})
        self.assertEqual(c['components'][0]['pins'][1]['props_source_pointer'],'/components/core/pinInfoMap/2/props')
        self.assertEqual(c['summary']['boundary_net_count'],1)
        self.assertEqual(c['summary']['unconnected_pin_count'],1)
        self.assertEqual(module.lookup(c,component_id='core',pin_id='01')['external_components'][0]['id'],'peer')
        self.assertEqual(module.lookup(c,component_id='core',pin_id='2')['components'][0]['pins'][0]['intentional_nc'],'unknown')
        self.assertEqual(module.validate_candidate(c,raw)['summary'],c['summary'])

    def test_rebuild_and_local_lookup_reject_presence_pointer_and_peer_forgery(self):
        raw=report_bytes()
        for change in [lambda c:c['components'][0]['pins'][0].update(props={}),
                       lambda c:c['components'][0]['pins'][0].update(props_source_pointer='/forged'),
                       lambda c:c['nets'][0].update(external_pins=[]),
                       lambda c:c.update(schema_version=True)]:
            c=module.build_candidate(raw,['core'],source_version=2);change(c)
            with self.assertRaises(Exception):module.validate_candidate(c,raw)
            with self.assertRaises(Exception):module.lookup(c)
        forged=json.loads(raw);forged['graph']['components'][0]['pins'][0]['props']={}
        with self.assertRaises(Exception):module.build_candidate(eb.encode(forged),['core'],source_version=2)
        with self.assertRaises(Exception):module.build_candidate(raw,['core'],source_version=True)

    def test_import_query_restore_and_existing_module_consumer(self):
        ids=self.add()
        resolved=store.resolve_candidate(self.root,ids['candidate_record_id'])
        self.assertEqual(resolved['candidate']['schema_version'],2)
        queried=store.query_candidate(self.root,ids['candidate_record_id'],pin_id='01',component_id='core')
        self.assertIsNone(queried['result']['components'][0]['pins'][0]['props'])
        eb.build_index(self.root);kb.rebuild(self.root)
        self.assertEqual(eb.evaluation_snapshot(self.root)['units'],[])
        self.assertEqual(kb.search(self.root,'GND core peer'),[])
        eb.backup(self.root,self.folder/'backup.zip');restored=self.folder/'restored'
        eb.restore(self.folder/'backup.zip',restored);eb.build_index(restored);kb.rebuild(restored)
        self.assertEqual(store.resolve_candidate(restored,ids['candidate_record_id']),resolved)
        self.assertTrue(eb.doctor(self.root)['ok']);self.assertTrue(eb.doctor(restored)['ok'])

    def test_existing_datasheet_module_packet_consumes_v2_with_explicit_associations(self):
        from test_module_evidence import create_fixture
        f=create_fixture(self.folder)
        raw=json.loads((self.folder/'enet-report.json').read_bytes())['source_text']
        source=json.loads(raw)
        for c in source['components'].values():
            for p in c['pinInfoMap'].values():p.pop('props',None)
        self.input.write_bytes(eb.encode(normalize_source(json.dumps(source))))
        ids=store.import_candidate(self.root,self.input,['core','unlinked'],'test://packet-v2','test-export-only',source_version=2)
        plan=copy.deepcopy(f['plan']);plan['candidate_record_id']=ids['candidate_record_id']
        plan_path=self.folder/'module-plan-v2.json';plan_path.write_bytes(eb.encode(plan))
        packet=me.build_packet(self.root,eb.encode(plan))
        self.assertEqual(packet['coverage']['unlinked_component_ids'],['unlinked'])
        self.assertEqual(packet['assessment'],'candidate-unreviewed')
        archived=me.import_packet(self.root,plan_path)
        self.assertEqual(me.resolve_packet(self.root,archived['packet_record_id'])['packet'],packet)
        eb.backup(self.root,self.folder/'packet.zip');restored=self.folder/'packet-restored'
        eb.restore(self.folder/'packet.zip',restored)
        self.assertEqual(me.resolve_packet(restored,archived['packet_record_id'])['packet'],packet)

    def test_source_revision_eval_isolation_and_wrong_role(self):
        first_time=datetime.datetime(2026,1,1,tzinfo=datetime.timezone.utc)
        second_time=datetime.datetime(2026,1,2,tzinfo=datetime.timezone.utc)
        with patch.object(kb.dt,'datetime') as clock:
            clock.now.return_value=first_time;first=self.add()
        self.input.write_bytes(report_bytes('NEW'))
        with patch.object(kb.dt,'datetime') as clock:
            clock.now.return_value=second_time;self.add()
        with self.assertRaisesRegex(ValueError,'superseded'):store.resolve_candidate(self.root,first['candidate_record_id'])
        self.assertEqual(store.resolve_candidate(self.root,first['candidate_record_id'],require_active=False)['candidate']['nets'][0]['name'],'GND')
        _,p=eb.load_record(self.root,first['candidate_record_id'])
        wrong=kb.add(self.root,p,'test://wrong-role',kind='pipeline-run',derived_from=first['report_record_id'],license='test-license',metadata={'role':'enet-module-candidate-v1'})
        with self.assertRaisesRegex(ValueError,'role'):store.resolve_candidate(self.root,wrong,require_active=False)
        excluded=kb.add(self.root,self.input,'test://evaluation',kind='evaluation-report',license='test-license')
        wrong_report=kb.add(self.root,self.input,'test://eval-report',kind='pipeline-run',derived_from=excluded,license='test-license',metadata={'role':'enet-normalization-evidence-v2'})
        bad=kb.add(self.root,p,'test://eval-candidate',kind='pipeline-run',derived_from=wrong_report,license='test-license',metadata={'role':'enet-module-candidate-v2'})
        with self.assertRaises(Exception):store.resolve_candidate(self.root,bad,require_active=False)

    def test_legacy_schematic_does_not_implicitly_accept_v2_module(self):
        ids=self.add()
        native=kb.add(self.root,self.input,'test://native-placeholder',kind='pipeline-run',license='test-license')
        req=dict(schema_version=1,kind='jlceda-evidence-schematic-request',license_policy='require-declared',plan=dict(
            schema_version=1,kind='jlceda-evidence-native-enet-source',native_record_id=native,candidate_record_id=ids['candidate_record_id'],drawing={},
            enet_components=[dict(source_component='core',target_component='core',designator_property='Designator',value_property='Value')],
            native_components=[dict(page_uuid='page',native_component='ncore',target_component='core')]))
        before=kb.verify(self.root)['records_checked']
        with self.assertRaisesRegex(ValueError,'does not consume'):schematic.resolve_request(self.root,eb.encode(req))
        self.assertEqual(kb.verify(self.root)['records_checked'],before)

    def test_cli_requires_explicit_v2_and_preserves_no_write_on_default_failure(self):
        selected=self.folder/'selection.json';selected.write_bytes(eb.encode(['core']))
        args=[sys.executable,'-O',str(ROOT/'scripts/enet_module_store.py'),'--root',str(self.root),'import','--report',str(self.input),'--selection',str(selected),'--source-uri','test://cli','--license','test-license']
        result=subprocess.run(args,capture_output=True,text=True)
        self.assertNotEqual(result.returncode,0);self.assertFalse((self.root/'records').exists())
        result=subprocess.run(args+['--source-version','2'],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(store.resolve_candidate(self.root,json.loads(result.stdout)['candidate_record_id'])['candidate']['schema_version'],2)


if __name__=='__main__':unittest.main()
