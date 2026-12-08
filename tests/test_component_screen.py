"""Synthetic product requirements and local discovery; no recognition accuracy claim."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import kb
import module_evidence as me
import component_screen as cs
from enet_module_store import import_candidate
from verify_jlceda_enet import normalize_source
from test_range_constraints import kernel_path


def add_packet(folder, root, mpn, maximum, name):
    import pymupdf as fitz
    folder.mkdir(parents=True, exist_ok=True)
    path = folder/'datasheet.pdf'
    with fitz.open() as pdf:
        page = pdf.new_page(width=600, height=800)
        page.insert_text((30,50), 'Recommended operating conditions')
        page.insert_text((30,90), 'temperature: 25 degC')
        xs, ys = [30,250,340,430,560], [140,170,200]
        for x in xs: page.draw_line((x,ys[0]),(x,ys[-1]))
        for y in ys: page.draw_line((xs[0],y),(xs[-1],y))
        for i, row in enumerate([['Parameter','Min','Max','Unit'],['Supply voltage','0',maximum,'V']]):
            for x, value in zip([36,256,346,436],row): page.insert_text((x,160+i*30),value,fontsize=9)
        pdf.save(path)
    meta = dict(manufacturer='Synthetic',mpn=mpn,package='QFN-4',revision='A')
    sid = kb.add(root,path,'synthetic://r9/'+name,kind='datasheet',license='test-only-datasheet',metadata=meta)
    parsed = eb.parse_pdf(root,sid)
    doc, source = eb.load_structure(root,parsed['structure_record_id'])
    table = doc['pages'][0]['tables'][0]
    def support(text,role):
        block=next(b for b in doc['pages'][0]['blocks'] if b['text']==text)
        return dict(structure_record_id=parsed['structure_record_id'],page=1,block_id=block['id'],quote=text,role=role)
    fields=[]
    for field, value, column in [('supply_voltage_minimum','0',1),('supply_voltage_maximum',maximum,2)]:
        fields.append(dict(entity=dict(manufacturer='Synthetic',mpn=mpn,package='QFN-4',document_revision='A'),
            field=field,category='recommended',value=value,unit='V',conditions={'temperature':'25 degC'},
            assessment='extracted',value_state='known',reason='Developer-authored synthetic fixture',
            evidence=dict(structure_record_id=parsed['structure_record_id'],page=1,block_id=table['id'],quote=f'Supply voltage | 0 | {maximum} | V'),
            supporting_evidence=[support('Recommended operating conditions','header'),support('temperature: 25 degC','condition')],
            semantic_binding=dict(kind='table-cell',row=1,value_column=column,parameter_column=0,unit_column=3,category_support=0,condition_supports={'temperature':1})))
    assertions=dict(schema_version=3,set_id=name,structure_record_id=parsed['structure_record_id'],source_sha256=source['sha256'],fields=fields)
    af=folder/'fields.json'; af.write_bytes(eb.encode(assertions))
    fid=eb.import_assertions(root,af)['record_id']
    part=dict(props={'Unique ID':'core','MPN':mpn,'Package':'QFN-4','Maker':'Synthetic'},
              pinInfoMap={'1':dict(name='VIN',number='1',net='VIN',props={})})
    enet=dict(version='2.0.0',components={'core':part},designRule={},differentialPair={},netClass={},equalLengthNetGroup={})
    report=folder/'enet-report.json';report.write_bytes(eb.encode(normalize_source(json.dumps(enet))))
    cid=import_candidate(root,report,['core'],'synthetic://r9/export/'+name,'test-only-export')['candidate_record_id']
    links=[dict(component_id='core',pin_id=None,field_record_id=fid,field_index=i,
                identity_properties=dict(manufacturer='Maker',mpn='MPN',package='Package')) for i in range(2)]
    plan=dict(schema_version=1,kind='module-evidence-plan',binding_id=name,candidate_record_id=cid,links=links)
    p=folder/'packet-plan.json'; p.write_bytes(eb.encode(plan))
    pid=me.import_packet(root,p)['packet_record_id']
    return dict(packet_id=pid,source_id=sid,field_id=fid,packet_plan=plan,plan_path=p,assertions=assertions)


def requirements():
    return dict(schema_version=1,kind='product-requirements',requirements_id='power-case',
        product_intent='A power module must cover 1.2 to 3.3 V at temperature: 25 degC.',
        items=[dict(id='vin',priority='required',origin=dict(kind='user-declaration',text='1.2 to 3.3 V'),
                    criterion=dict(kind='range',parameter='supply_voltage',
                        requested=dict(lower=dict(value='1200',unit='mV'),upper=dict(value='3.3',unit='V')),
                        conditions={'temperature':'25 degC'}))])


def create_fixture(folder):
    root=folder/'store'
    good=add_packet(folder/'good',root,'TEST-GOOD','3.6','good')
    bad=add_packet(folder/'bad',root,'TEST-BAD','2.5','bad')
    spec=requirements()
    p=folder/'requirements.json';p.write_bytes(eb.encode(spec))
    rid=cs.import_requirements(root,p,kernel_path())['record_id']
    return dict(root=root,good=good,bad=bad,spec=spec,spec_path=p,requirements_id=rid)


class ScreenTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.kernel=kernel_path()
        if not cls.kernel.is_file(): raise RuntimeError('Build core/range/build.ps1 first')

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime');self.addCleanup(self.tmp.cleanup)
        self.folder=Path(self.tmp.name);self.fixture=create_fixture(self.folder)
        self.root=self.fixture['root'];self.rid=self.fixture['requirements_id']

    def build(self): return cs.screen_current(self.root,self.rid,'screen-1',self.kernel)

    def revise(self,spec):
        p=self.fixture['spec_path'];p.write_bytes(eb.encode(spec))
        self.rid=cs.import_requirements(self.root,p,self.kernel)['record_id']

    def test_discover_without_mpn_and_keep_scoped_components(self):
        value=self.build();self.assertEqual(len(value['discovery']['packet_record_ids']),2)
        by_id={c['packet_record_id']:c for c in value['result']['candidates']}
        self.assertEqual(by_id[self.fixture['good']['packet_id']]['decision_state'],'range-covered')
        self.assertEqual(by_id[self.fixture['bad']['packet_id']]['decision_state'],'ruled-out-by-range')
        self.assertEqual(value['result']['shortlist'],[dict(packet_record_id=self.fixture['good']['packet_id'],component_id='core')])
        self.assertEqual(value['result']['selection_decision'],'not-made')
        self.assertEqual(value['result']['pool_completeness'],'not-certified')

    def test_cost_hard_requirement_blocks_shortlist_and_preference_cannot_rescue_bad(self):
        spec=copy.deepcopy(self.fixture['spec'])
        cost=dict(id='cost',priority='required',origin=dict(kind='system-assumption',text='Cost pending'),
                  criterion=dict(kind='unimplemented',domain='cost',description='No procurement snapshot'))
        spec['items'].append(cost);self.revise(spec)
        value=self.build()['result'];self.assertEqual(value['shortlist'],[])
        self.assertEqual({c['decision_state'] for c in value['candidates']},{'needs-evidence','ruled-out-by-range'})
        spec['items'][1]['priority']='preference';self.revise(spec)
        value=self.build()['result'];self.assertEqual(len(value['shortlist']),1)
        self.assertEqual(next(c for c in value['candidates'] if c['packet_record_id']==self.fixture['bad']['packet_id'])['decision_state'],'ruled-out-by-range')

    def test_all_preference_or_only_unimplemented_is_not_vacuous_pass(self):
        spec=copy.deepcopy(self.fixture['spec']);spec['items'][0]['priority']='preference';self.revise(spec)
        self.assertEqual({c['decision_state'] for c in self.build()['result']['candidates']},{'no-required-criteria'})
        spec['items'][0]['priority']='required'
        spec['items'][0]['criterion']=dict(kind='unimplemented',domain='functional',description='Function not modeled')
        self.revise(spec)
        self.assertEqual({c['decision_state'] for c in self.build()['result']['candidates']},{'needs-evidence'})

    def test_duplicate_binding_is_ambiguous_not_first_match(self):
        f=self.fixture['good'];plan=copy.deepcopy(f['packet_plan'])
        # Different exported identity selector keeps a distinct legal R7 link.
        link=copy.deepcopy(plan['links'][1]);link['pin_id']='1';plan['links'].append(link)
        f['plan_path'].write_bytes(eb.encode(plan));pid=me.import_packet(self.root,f['plan_path'])['packet_record_id']
        candidate=next(c for c in self.build()['result']['candidates'] if c['packet_record_id']==pid)
        self.assertEqual(candidate['decision_state'],'needs-evidence')
        self.assertEqual(len(candidate['checks'][0]['binding']['upper']),2)
        self.assertIsNone(candidate['checks'][0]['range_evaluation']['calculation']['request']['available']['upper'])

    def test_invalid_requirement_rejected_before_writes_even_empty_catalog(self):
        empty=self.folder/'empty';spec=requirements();p=self.folder/'invalid.json'
        for change in [dict(value='1',unit='V'),dict(value='3',unit='A'),dict(value='1e129',unit='V')]:
            spec['items'][0]['criterion']['requested']['upper']=change;p.write_bytes(eb.encode(spec))
            with self.assertRaisesRegex(ValueError,'Invalid requirement interval'): cs.import_requirements(empty,p,self.kernel)
            self.assertFalse((empty/'records').exists())

    def test_unknown_parameter_and_conditions_remain_missing(self):
        spec=copy.deepcopy(self.fixture['spec']);spec['items'][0]['criterion']['parameter']='output_voltage';self.revise(spec)
        for candidate in self.build()['result']['candidates']:
            self.assertEqual(candidate['decision_state'],'needs-evidence')
            self.assertEqual(candidate['checks'][0]['binding'],dict(lower=[],upper=[]))
        spec['items'][0]['criterion']['parameter']='supply_voltage';spec['items'][0]['criterion']['conditions']={};self.revise(spec)
        self.assertEqual({c['decision_state'] for c in self.build()['result']['candidates']},{'needs-evidence'})

    def test_evidence_dimension_error_is_not_called_requirement_error(self):
        spec=copy.deepcopy(self.fixture['spec'])
        for q in spec['items'][0]['criterion']['requested'].values(): q['unit']='mA'
        spec['items'][0]['criterion']['requested']['lower']['value']='1.2'
        self.revise(spec)
        self.assertEqual({c['decision_state'] for c in self.build()['result']['candidates']},{'check-invalid'})

    def test_quotes_ids_versions_and_extra_keys(self):
        for mode in ('quote','id','version','extra'):
            spec=copy.deepcopy(self.fixture['spec'])
            if mode=='quote': spec['items'][0]['origin']['text']='not said'
            elif mode=='id': spec['items'].append(copy.deepcopy(spec['items'][0]))
            elif mode=='version': spec['schema_version']=1.0
            else: spec['mpn']='must-not-be-needed'
            with self.assertRaises(Exception): cs.validate_requirements(eb.encode(spec),self.kernel)

    def test_default_revision_rejects_history_replays_and_discovery_reports_stale(self):
        rid=cs.import_screen(self.root,self.rid,'screen-1',self.kernel)['record_id']
        f=self.fixture['good'];record,path=eb.load_record(self.root,f['source_id'])
        p=self.folder/'revised.pdf';p.write_bytes(path.read_bytes()+b'\n% revision\n')
        kb.add(self.root,p,record['source_uri'],kind='datasheet',license=record['license'],metadata=record['metadata'])
        discovery=cs.discover_packets(self.root)
        self.assertIn(f['packet_id'],discovery['stale_dependency_packet_ids'])
        with self.assertRaisesRegex(ValueError,'superseded'): cs.resolve_screen(self.root,rid,self.kernel)
        self.assertFalse(cs.resolve_screen(self.root,rid,self.kernel,require_active=False)['provenance']['active'])

    def test_frozen_pool_does_not_add_new_candidates_and_is_not_completeness_proof(self):
        rid=cs.import_screen(self.root,self.rid,'screen-1',self.kernel)['record_id']
        before=cs.resolve_screen(self.root,rid,self.kernel)
        add_packet(self.folder/'new',self.root,'TEST-NEW','5.0','new')
        self.assertEqual(cs.resolve_screen(self.root,rid,self.kernel),before)
        self.assertEqual(len(self.build()['result']['candidates']),3)
        smaller=copy.deepcopy(before['result']['plan']);smaller['packet_record_ids']=[]
        result=cs.screen_frozen(self.root,eb.encode(smaller),self.kernel)
        self.assertEqual(result['candidates'],[])
        self.assertEqual(result['pool_scope'],'frozen-local-inputs')
        self.assertEqual(result['pool_completeness'],'not-certified')

    def test_forged_verdict_rehashed_and_missing_dependency_are_rejected(self):
        rid=cs.import_screen(self.root,self.rid,'screen-1',self.kernel)['record_id']
        record,path=eb.load_record(self.root,rid);value=json.loads(path.read_text('utf-8'))
        value['shortlist']=[];p=self.folder/'forged.json';p.write_bytes(eb.encode(value))
        fake=kb.add(self.root,p,record['source_uri'],kind='pipeline-run',derived_from=self.rid,
                    license=me.COMPOSITE_LICENSE,metadata={'role':cs.SCREEN_ROLE})
        with self.assertRaisesRegex(ValueError,'recomputation'): cs.resolve_screen(self.root,fake,self.kernel)

    def test_evaluation_packets_excluded_and_corruption_fails_closed(self):
        pid=self.fixture['good']['packet_id'];record,path=eb.load_record(self.root,pid)
        qid=kb.add(self.root,path,'synthetic://qrels',kind='retrieval-qrels')
        fake=kb.add(self.root,path,'synthetic://eval-packet',kind='pipeline-run',derived_from=qid,
                    metadata={'role':cs.PACKET_ROLE},license=me.COMPOSITE_LICENSE)
        discovery=cs.discover_packets(self.root)
        self.assertEqual(discovery['evaluation_excluded_packet_count'],1)
        plan=self.build()['result']['plan'];plan['packet_record_ids']=sorted([fake])
        for historical in (False,True):
            with self.assertRaisesRegex(ValueError,'Evaluation-excluded'): cs.screen_frozen(self.root,eb.encode(plan),self.kernel,require_active=not historical)
        path.write_bytes(path.read_bytes()+b'corrupt')
        with self.assertRaisesRegex(ValueError,'integrity'): cs.discover_packets(self.root)

    def test_resource_budget_and_return_isolation(self):
        with patch.object(cs,'MAX_PACKETS',1):
            with self.assertRaisesRegex(ValueError,'budget'): cs.discover_packets(self.root)
        with patch.object(cs,'MAX_COMPONENTS',1):
            with self.assertRaisesRegex(ValueError,'budget'): self.build()
        with eb.verification_scope(self.root):
            original=self.build();modified=self.build()
            modified['result']['candidates'][0]['checks'][0]['range_evaluation']['qualifications']['upper']['association']['field_unit']['supports'].clear()
            self.assertEqual(self.build(),original)

    def test_valid_empty_pool_has_no_shortlist_but_keeps_preflight(self):
        empty=self.folder/'empty';path=self.fixture['spec_path']
        rid=cs.import_requirements(empty,path,self.kernel)['record_id']
        value=cs.screen_current(empty,rid,'empty',self.kernel)['result']
        self.assertEqual(value['candidates'],[])
        self.assertEqual(value['shortlist'],[])
        self.assertEqual(len(value['input_validation']),1)
        self.assertEqual(value['selection_decision'],'not-made')

    def test_cross_source_bounds_cannot_form_covered_candidate(self):
        good=self.fixture['good']
        other=add_packet(self.folder/'other',self.root,'TEST-GOOD','5.0','other')
        plan=copy.deepcopy(good['packet_plan'])
        plan['links'][1]['field_record_id']=other['field_id']
        good['plan_path'].write_bytes(eb.encode(plan))
        pid=me.import_packet(self.root,good['plan_path'])['packet_record_id']
        candidate=next(c for c in self.build()['result']['candidates'] if c['packet_record_id']==pid)
        self.assertEqual(candidate['decision_state'],'needs-evidence')
        quals=candidate['checks'][0]['range_evaluation']['qualifications']
        for side in ('lower','upper'):
            self.assertFalse(quals[side]['eligible'])
            self.assertIn('bound-source-or-revision-conflict',quals[side]['reason_codes'])

    def test_requirement_revision_and_frozen_reference_validation(self):
        rid=cs.import_screen(self.root,self.rid,'screen-1',self.kernel)['record_id']
        plan=self.build()['result']['plan']
        for refs in (list(reversed(plan['packet_record_ids'])),[plan['packet_record_ids'][0]]*2,['0'*64]):
            changed=copy.deepcopy(plan);changed['packet_record_ids']=refs
            with self.assertRaises(Exception): cs.screen_frozen(self.root,eb.encode(changed),self.kernel)
        spec=copy.deepcopy(self.fixture['spec'])
        spec['items'][0]['criterion']['requested']['upper']['value']='3.4'
        self.revise(spec)
        with self.assertRaisesRegex(ValueError,'superseded'): cs.resolve_screen(self.root,rid,self.kernel)
        self.assertFalse(cs.resolve_screen(self.root,rid,self.kernel,require_active=False)['provenance']['active'])

    def test_schema_embedded_contracts_do_not_drift(self):
        result=me.schema('component-screen-result-v1.schema.json').schema
        for prop, name in [('plan','component-screen-plan-v1.schema.json'),('requirements','product-requirements-v1.schema.json')]:
            child=copy.deepcopy(me.schema(name).schema)
            child.pop('$schema',None);child.pop('title',None)
            self.assertEqual(result['properties'][prop],child)


if __name__=='__main__': unittest.main()
