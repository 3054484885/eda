"""Module v2 must consume the complete pin proposal, never a detached matching quote."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import evidence_base as eb
import interpreted_pins as ip
import pin_headers as ph
import module_evidence as me
import kb
from test_module_evidence import create_fixture
from test_pin_headers import table_fixture


class ModulePinConsumptionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name)
        self.fixture=create_fixture(self.base);self.root=self.fixture['root']
        original=self.fixture['assertions']['structure_record_id']
        doc,_=eb.load_structure(self.root,original)
        doc['pages'][0]['tables']=[table_fixture()]
        sid=eb.save_artifact(self.root,doc,'test://module-pin/structure','document-structure',self.fixture['source_id'])
        hid=ph.derive(self.root,sid)['record_id']
        result=ip.export(self.root,hid,self.base/'pins.json',self.base/'pin-report.json',['2'])
        self.rid=result['run_record_id']
        self.payload=eb.read_json(self.base/'pins.json')
        self.fid=eb.import_assertions(self.root,self.base/'pins.json')['record_id']
        self.plan=copy.deepcopy(self.fixture['plan']);self.plan['schema_version']=2
        self.plan['binding_id']='r33-module-pin'
        self.plan['links'][0].update(field_record_id=self.fid,field_index=0,pin_id='01',pin_proposal_record_id=self.rid)

    def build(self):return me.build_packet(self.root,eb.encode(self.plan))

    def test_exact_identity_still_preserves_unresolved_pad_and_no_authorization(self):
        packet=self.build();a=packet['associations'][0];guard=a['pin_consumption']
        self.assertEqual(a['association_state'],'exact-identities')
        self.assertEqual(guard['state'],'bound-candidate')
        self.assertEqual(guard['completeness'],'not-proven')
        self.assertEqual(guard['row_states'][-1]['state'],'unresolved-identifier')
        self.assertIn('unresolved-body-rows',guard['reasons'])
        self.assertIn('pin-map-incomplete',guard['reasons'])
        self.assertEqual(guard['design_use'],'not-authorized')
        deps={r['record_id'] for r in packet['dependencies']}
        self.assertIn(self.rid,deps)
        self.assertIn(eb.load_record(self.root,self.rid)[0]['derived_from'],deps)

    def test_missing_report_is_explicit_and_version_one_shape_unchanged(self):
        self.plan['links'][0]['pin_proposal_record_id']=None
        guard=self.build()['associations'][0]['pin_consumption']
        self.assertEqual(guard['state'],'missing-report')
        self.assertIn('missing-pin-report',guard['reasons'])
        p=copy.deepcopy(self.plan);p['schema_version']=1;del p['links'][0]['pin_proposal_record_id']
        self.assertNotIn('pin_consumption',me.build_packet(self.root,eb.encode(p))['associations'][0])

    def test_wrong_package_unknown_identity_and_unknown_field_preserved(self):
        self.plan['links'][0]['identity_properties']['package']='MPN'
        self.assertIn('identity-conflict',self.build()['associations'][0]['pin_consumption']['reasons'])
        self.plan['links'][0]['identity_properties']['package']=None
        self.assertIn('identity-unresolved',self.build()['associations'][0]['pin_consumption']['reasons'])
        self.plan['links'][0].update(field_index=1,pin_id='2')
        self.assertIn('field-not-known',self.build()['associations'][0]['pin_consumption']['reasons'])

    def test_modified_or_subset_fields_cannot_borrow_report(self):
        for mutation in (lambda p:p['fields'].pop(),lambda p:p['fields'][0].update(value='GND')):
            payload=copy.deepcopy(self.payload);mutation(payload)
            out=self.base/'changed.json';out.write_bytes(eb.encode(payload))
            fid=eb.import_assertions(self.root,out)['record_id']
            self.plan['links'][0]['field_record_id']=fid
            with self.assertRaisesRegex(ValueError,'complete pin proposal'):self.build()

    def test_forged_report_and_parent_or_role_rejected(self):
        record,path=eb.load_record(self.root,self.rid)
        report=eb.read_json(path);report['tables'][0]['rows'][-1]['state']='candidate'
        forged=eb.save_artifact(self.root,report,'test://forged-pin-report','pipeline-run',record['derived_from'])
        self.plan['links'][0]['pin_proposal_record_id']=forged
        with self.assertRaisesRegex(ValueError,'replay'):self.build()
        with self.assertRaises(ValueError):ip.resolve_proposal(self.root,self.fixture['source_id'])

    def test_nonpin_field_cannot_attach_report(self):
        self.plan['links'][0].update(field_record_id=self.fixture['field_id'],field_index=0,pin_id=None)
        with self.assertRaisesRegex(ValueError,'only bind a pin field'):self.build()

    def test_archive_resolve_restore_and_superseded_report_dependency(self):
        plan=self.base/'plan-v2.json';plan.write_bytes(eb.encode(self.plan))
        archived=me.import_packet(self.root,plan)
        before=me.resolve_packet(self.root,archived['packet_record_id'])
        eb.build_index(self.root);self.assertTrue(eb.doctor(self.root)['ok'])
        eb.backup(self.root,self.base/'backup.zip')
        restored=self.base/'restored';eb.restore(self.base/'backup.zip',restored)
        eb.build_index(restored)
        self.assertEqual(before,me.resolve_packet(restored,archived['packet_record_id']))
        p=self.base/'replacement.json';p.write_text('{}')
        kb.add(self.root,p,'test://replacement-report',kind='pipeline-run',supersedes=[self.rid])
        with self.assertRaisesRegex(ValueError,'superseded'):me.resolve_packet(self.root,archived['packet_record_id'])
        # Pin v2 is deliberately current-only even through generic historical access.
        with self.assertRaisesRegex(ValueError,'inactive'):me.resolve_packet(self.root,archived['packet_record_id'],require_active=False)


if __name__=='__main__':unittest.main()
