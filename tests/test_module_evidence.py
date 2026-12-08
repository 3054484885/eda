"""Explicit synthetic module/datasheet association, not an extraction accuracy benchmark."""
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
import module_evidence as me
from enet_module_store import import_candidate
from verify_jlceda_enet import normalize_source, ROOT


def create_fixture(folder):
    """Create actual PDF and ENET bytes with explicit developer-authored field labels."""
    import pymupdf
    root = folder/'store'
    pdf_path = folder/'synthetic.pdf'
    with pymupdf.open() as pdf:
        p = pdf.new_page()
        for y, text in ((45,'TEST-POWER QFN-4 revision A'), (95,'Recommended supply maximum 5 V'),
                        (145,'temperature: 25 degC'), (195,'Pin 01 VIN input'), (245,'Pin 2 NC - no connect')):
            p.insert_text((50,y),text)
        pdf.save(pdf_path)
    sid = kb.add(root,pdf_path,'synthetic://r7/datasheet',kind='datasheet',license='test-datasheet-only',
                 metadata=dict(manufacturer='Synthetic',mpn='TEST-POWER',package='QFN-4',revision='A'))
    structure = eb.parse_pdf(root,sid)['structure_record_id']
    doc, source_record = eb.load_structure(root,structure)
    def anchor(i):
        b=doc['pages'][0]['blocks'][i]
        return dict(structure_record_id=structure,page=1,block_id=b['id'],quote=b['text'])
    entity=dict(manufacturer='Synthetic',mpn='TEST-POWER',package='QFN-4',document_revision='A')
    field=dict(entity=entity,field='supply_maximum',category='recommended',value=5,unit='V',
               conditions={'temperature':'25 degC'},assessment='extracted',value_state='known',reason='Synthetic developer label',
               evidence=anchor(1),supporting_evidence=[dict(anchor(2),role='condition')])
    pin=copy.deepcopy(field)
    pin.update(entity=dict(entity,pin='01'),field='pin_name',category='pin',value='VIN',unit='',conditions={},evidence=anchor(3),supporting_evidence=[])
    unknown=copy.deepcopy(field)
    unknown.update(field='efficiency',value_state='unknown',value=None,unit=None,evidence=None,supporting_evidence=[],reason='Not extracted')
    nc=copy.deepcopy(pin)
    nc.update(entity=dict(entity,pin='2'),field='connection',value_state='nc',value=None,unit=None,evidence=anchor(4))
    assertions=dict(schema_version=2,set_id='r7-explicit',structure_record_id=structure,source_sha256=source_record['sha256'],fields=[field,pin,unknown,nc])
    af=folder/'assertions.json';af.write_bytes(eb.encode(assertions))
    fid=eb.import_assertions(root,af)['record_id']
    def part(cid):
        return dict(props={'Unique ID':cid,'Designator':'U1','MPN':'TEST-POWER','Package':'QFN-4','Maker':'Synthetic'},
                    pinInfoMap={'01':dict(name='VIN',number='01',net='VIN',props={}),
                                '2':dict(name='NC',number='2',net='',props={})})
    enet=dict(version='2.0.0',components={'core':part('core'),'unlinked':part('unlinked')},designRule={},differentialPair={},netClass={},equalLengthNetGroup={})
    rf=folder/'enet-report.json';rf.write_bytes(eb.encode(normalize_source(json.dumps(enet))))
    cid=import_candidate(root,rf,['core','unlinked'],'synthetic://r7/export','test-export-only')['candidate_record_id']
    link=dict(component_id='core',pin_id=None,field_record_id=fid,field_index=0,
              identity_properties=dict(manufacturer='Maker',mpn='MPN',package='Package'))
    plan=dict(schema_version=1,kind='module-evidence-plan',binding_id='r7-explicit',candidate_record_id=cid,links=[link])
    pf=folder/'plan.json';pf.write_bytes(eb.encode(plan))
    return dict(root=root,source_id=sid,field_id=fid,candidate_id=cid,plan=plan,plan_path=pf,assertions=assertions)


class ModuleEvidenceTests(unittest.TestCase):
    def setUp(self):
        (ROOT/'.runtime').mkdir(exist_ok=True)
        temp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(temp.cleanup)
        self.folder=Path(temp.name)
        self.fixture=create_fixture(self.folder)
        self.root=self.fixture['root']
        self.plan=self.fixture['plan']

    def build(self, plan=None, **kwargs):
        return me.build_packet(self.root,eb.encode(self.plan if plan is None else plan),**kwargs)

    def archive(self):
        p=self.fixture['plan_path'];p.write_bytes(eb.encode(self.plan))
        return me.import_packet(self.root,p)

    def test_exact_packet_keeps_supports_conditions_categories_and_unlinked_coverage(self):
        packet=self.build()
        a=packet['associations'][0]
        self.assertEqual(a['association_state'],'exact-identities')
        self.assertEqual(a['field_unit']['field']['category'],'recommended')
        self.assertEqual(a['field_unit']['field']['conditions'],{'temperature':'25 degC'})
        self.assertEqual(len(a['field_unit']['supports']),2)
        self.assertEqual(a['field_unit']['review_authentication'],'unverified')
        self.assertEqual(a['field_unit']['semantic_check']['state'],'requires-review')
        self.assertEqual(packet['coverage']['unlinked_component_ids'],['unlinked'])
        self.assertEqual({d['license'] for d in packet['dependencies']},{'test-export-only','test-datasheet-only'})
        self.assertEqual(packet['operating_condition_compatibility'],'not-evaluated')
        self.assertEqual(packet['assessment'],'candidate-unreviewed')
        packet['associations'][0]['field_unit']['supports'].clear()
        self.assertEqual(len(self.build()['associations'][0]['field_unit']['supports']),2)

    def test_wrong_identity_and_unknown_property_are_distinct(self):
        self.plan['links'][0]['identity_properties']['package']='MPN'
        a=self.build()['associations'][0]
        self.assertEqual(a['association_state'],'identity-conflict')
        self.assertEqual(a['identity_comparison']['package']['export_value'],'TEST-POWER')
        self.plan['links'][0]['identity_properties']['package']='missing'
        a=self.build()['associations'][0]
        self.assertEqual(a['association_state'],'identity-unresolved')
        self.assertFalse(a['identity_comparison']['package']['property_present'])

    def test_pin_identity_does_not_normalize_or_establish_physical_mapping(self):
        link=self.plan['links'][0];link.update(field_index=1,pin_id='01')
        packet=self.build()
        self.assertEqual(packet['associations'][0]['pin_comparison']['state'],'exact')
        self.assertEqual(packet['physical_pin_verification'],'not-run')
        link['pin_id']='2'
        self.assertEqual(self.build()['associations'][0]['association_state'],'identity-conflict')
        link['pin_id']=None
        self.assertEqual(self.build()['associations'][0]['pin_comparison']['state'],'unknown')
        link['pin_id']='1'
        with self.assertRaisesRegex(ValueError,'Unknown selected export pin'):
            self.build()

    def test_unknown_nc_and_reviewed_assertions_do_not_upgrade_module(self):
        self.plan['links'][0]['field_index']=2
        unit=self.build()['associations'][0]['field_unit']
        self.assertIsNone(unit['field']['value'])
        self.assertEqual(unit['field']['value_state'],'unknown')
        self.assertEqual(unit['supports'],[])
        self.plan['links'][0].update(field_index=3,pin_id='2')
        packet=self.build()
        self.assertEqual(packet['associations'][0]['field_unit']['field']['value_state'],'nc')
        self.assertEqual(packet['physical_pin_verification'],'not-run')
        assertions=copy.deepcopy(self.fixture['assertions'])
        assertions['set_id']='declared-review'
        assertions['fields'][0].update(assessment='reviewed',review=dict(reviewer='Synthetic-AI',method='test-only',reviewer_kind='ai',reviewed_at='2026-01-01T00:00:00Z'))
        p=self.folder/'reviewed.json';p.write_bytes(eb.encode(assertions))
        fid=eb.import_assertions(self.root,p)['record_id']
        self.plan['links'][0].update(field_record_id=fid,field_index=0,pin_id=None)
        packet=self.build()
        self.assertEqual(packet['assessment'],'candidate-unreviewed')
        self.assertEqual(packet['associations'][0]['field_unit']['review_authentication'],'unverified')

    def test_bad_reference_or_duplicate_plan_is_rejected_before_archive(self):
        before=len(kb.read_records(self.root))
        for change in (dict(component_id='missing'),dict(pin_id='missing'),dict(field_index=True),dict(field_index=99),dict(field_record_id=self.fixture['source_id'])):
            plan=copy.deepcopy(self.plan);plan['links'][0].update(change)
            p=self.fixture['plan_path'];p.write_bytes(eb.encode(plan))
            with self.assertRaises(Exception):
                me.import_packet(self.root,p)
        self.assertEqual(before,len(kb.read_records(self.root)))
        plan=copy.deepcopy(self.plan);link=copy.deepcopy(plan['links'][0]);link['identity_properties']['mpn']=None;plan['links'].append(link)
        with self.assertRaisesRegex(ValueError,'Duplicate association'):
            self.build(plan)
        with self.assertRaises(Exception):
            me.build_packet(self.root,b'{"schema_version":1,"schema_version":1}')

    def test_archive_rebuild_restore_and_no_duplicate_search_evidence(self):
        eb.build_index(self.root)
        units_before=eb.evaluation_snapshot(self.root)['units']
        ids=self.archive()
        before=me.resolve_packet(self.root,ids['packet_record_id'])
        eb.build_index(self.root)
        self.assertEqual(units_before,eb.evaluation_snapshot(self.root)['units'])
        eb.backup(self.root,self.folder/'backup.zip')
        restored=self.folder/'restored';eb.restore(self.folder/'backup.zip',restored);eb.build_index(restored)
        self.assertEqual(before,me.resolve_packet(restored,ids['packet_record_id']))
        self.assertTrue(eb.doctor(self.root)['ok'])
        self.assertTrue(eb.doctor(restored)['ok'])

    def test_rehashed_packet_tamper_and_wrong_parent_or_license_rejected(self):
        ids=self.archive()
        resolved=me.resolve_packet(self.root,ids['packet_record_id'])
        packet=resolved['packet'];packet['associations'][0]['field_unit']['field']['value']=999
        p=self.folder/'tampered.json';p.write_bytes(eb.encode(packet))
        for license,parent in ((me.COMPOSITE_LICENSE,ids['plan_record_id']),('wrong-license',ids['plan_record_id']), (me.COMPOSITE_LICENSE,self.fixture['candidate_id'])):
            rid=kb.add(self.root,p,'synthetic://forged/'+license+'/'+parent,kind='pipeline-run',derived_from=parent,license=license,metadata={'role':'module-evidence-packet-v1'})
            with self.assertRaises(ValueError):
                me.resolve_packet(self.root,rid)

    def test_dependency_revision_requires_history_even_if_packet_own_lineage_active(self):
        ids=self.archive()
        assertions=copy.deepcopy(self.fixture['assertions']);assertions['fields'][0]['value']=4
        p=self.folder/'revision.json';p.write_bytes(eb.encode(assertions))
        late=datetime.datetime(2099,1,1,tzinfo=datetime.timezone.utc)
        with patch.object(kb.dt,'datetime') as clock:
            clock.now.return_value=late
            eb.import_assertions(self.root,p)
        with self.assertRaisesRegex(ValueError,'superseded'):
            me.resolve_packet(self.root,ids['packet_record_id'])
        result=me.resolve_packet(self.root,ids['packet_record_id'],require_active=False)
        self.assertFalse(result['provenance']['active'])
        self.assertTrue(any(not item['active'] for item in result['provenance']['dependency_states']))
        self.assertEqual(result['packet']['associations'][0]['field_unit']['field']['value'],5)

    def test_evaluation_derived_fields_rejected_even_in_history(self):
        p=self.folder/'evaluation.json';p.write_text('{}',encoding='utf-8')
        eid=kb.add(self.root,p,'synthetic://eval',kind='evaluation-report')
        record,path=eb.load_record(self.root,self.fixture['field_id'])
        fid=kb.add(self.root,path,'synthetic://eval-field',kind='field-assertions',derived_from=eid)
        self.plan['links'][0]['field_record_id']=fid
        for active in (True,False):
            with self.assertRaisesRegex(ValueError,'evaluation-excluded'):
                self.build(require_active=active)

    def test_source_corruption_between_operations_is_not_memoized(self):
        ids=self.archive()
        me.resolve_packet(self.root,ids['packet_record_id'])
        _,path=eb.load_record(self.root,self.fixture['source_id'])
        path.write_bytes(path.read_bytes()+b'corrupt')
        with self.assertRaisesRegex(ValueError,'Object integrity'):
            me.resolve_packet(self.root,ids['packet_record_id'])

    def test_public_results_cannot_mutate_same_scope_anchor_cache(self):
        ids=self.archive()
        expected=self.build()
        with eb.verification_scope(self.root):
            packet=self.build()
            packet['associations'][0]['field_unit']['supports'][0]['bbox'][0]=-999
            packet['associations'][0]['field_unit']['field']['conditions']['temperature']='fake'
            self.assertEqual(self.build(),expected)
            resolved=me.resolve_packet(self.root,ids['packet_record_id'])
            resolved['packet']['associations'][0]['field_unit']['supports'][0]['bbox'][0]=-999
            self.assertEqual(me.resolve_packet(self.root,ids['packet_record_id'])['packet'],expected)

    def test_public_policy_and_write_scope_reject_before_mutation(self):
        with patch.object(kb,'store_lock') as lock:
            with self.assertRaisesRegex(ValueError,'boolean'):
                me.build_packet(self.root,b'{}',require_active=1)
            lock.assert_not_called()
            if sys.platform=='win32':
                with self.assertRaisesRegex(ValueError,'D:'):
                    me.resolve_packet(Path('C:/never-create-r7'),'0'*64)
                lock.assert_not_called()
        with eb.verification_scope(self.root):
            with self.assertRaisesRegex(ValueError,'mutation'):
                self.archive()

    def test_actual_optimized_cli_build_import_and_resolve(self):
        command=[sys.executable,'-O',str(ROOT/'scripts/module_evidence.py'),'--root',str(self.root)]
        def invoke(*args):
            result=subprocess.run(command+list(args),capture_output=True,text=True,encoding='utf-8',timeout=60)
            self.assertEqual(result.returncode,0,result.stderr)
            return json.loads(result.stdout)
        packet=invoke('build','--plan',str(self.fixture['plan_path']))
        ids=invoke('import','--plan',str(self.fixture['plan_path']))
        self.assertEqual(packet,invoke('resolve','--record',ids['packet_record_id'])['packet'])

    def test_v3_and_rejected_fields_preserve_semantics_without_design_upgrade(self):
        assertions=copy.deepcopy(self.fixture['assertions'])
        assertions.update(schema_version=3,set_id='r7-v3')
        for field in assertions['fields']:
            field['semantic_binding']=None
        assertions['fields'][0]['assessment']='rejected'
        p=self.folder/'v3.json';p.write_bytes(eb.encode(assertions))
        rid=eb.import_assertions(self.root,p)['record_id']
        self.plan['links'][0]['field_record_id']=rid
        packet=self.build()
        unit=packet['associations'][0]['field_unit']
        self.assertEqual(unit['assertion_schema_version'],3)
        self.assertEqual(unit['field']['assessment'],'rejected')
        self.assertEqual(unit['semantic_check']['state'],'requires-review')
        self.assertEqual(packet['assessment'],'candidate-unreviewed')

    def test_partial_plan_write_failure_preserves_history_and_retry(self):
        instant=datetime.datetime(2026,1,1,tzinfo=datetime.timezone.utc)
        with patch.object(kb.dt,'datetime') as clock:
            clock.now.return_value=instant
            first=self.archive()
        first_count=len(kb.read_records(self.root))
        self.plan['links'][0]['identity_properties']['package']=None
        original=kb._add
        def fail_packet(root,path,*args,**kwargs):
            if path.name=='packet.json':
                raise OSError('injected packet write failure')
            return original(root,path,*args,**kwargs)
        with patch.object(kb.dt,'datetime') as clock:
            clock.now.return_value=instant+datetime.timedelta(seconds=1)
            with patch.object(kb,'_add',side_effect=fail_packet):
                with self.assertRaisesRegex(OSError,'injected'):
                    self.archive()
            with self.assertRaisesRegex(ValueError,'superseded'):
                me.resolve_packet(self.root,first['packet_record_id'])
            self.assertEqual(len(kb.read_records(self.root)),first_count+1)
            self.assertFalse(me.resolve_packet(self.root,first['packet_record_id'],require_active=False)['provenance']['active'])
            retry=self.archive()
        self.assertEqual(len(kb.read_records(self.root)),first_count+2)
        self.assertEqual(me.resolve_packet(self.root,retry['packet_record_id'])['packet']['associations'][0]['association_state'],'identity-unresolved')
        self.assertTrue(kb.verify(self.root)['ok'])


if __name__=='__main__':
    unittest.main()
