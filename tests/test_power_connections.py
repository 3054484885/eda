"""Developer-authored PDF/ENET fixtures, not recognition or hardware acceptance."""
import copy
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import kb
import module_evidence as me
from enet_module_store import import_candidate
from verify_jlceda_enet import normalize_source


def kernel_path():
    return Path(os.environ.get('EDA_POWER_KERNEL', ROOT/'.runtime/power-k1-kernel/build/eda_power_cli.exe'))


def authority(root):
    return {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest()
            for name in ('objects', 'records') for p in sorted((root/name).rglob('*')) if p.is_file()}


def add_port(folder, root, direction, *, voltage=('3.2', '3.4'), current='1', category='recommended',
             net='POWER', reference_net='GND', nc=False, unknown_current=False,
             temperature='25 degC', external=False, external_reference=False):
    import pymupdf as fitz
    folder.mkdir(parents=True, exist_ok=True)
    mpn = 'SYNTH-'+folder.name.upper()
    header = {'recommended':'Recommended operating conditions', 'typical':'Typical characteristics',
              'absolute-maximum':'Absolute maximum ratings'}[category]
    voltage_parameter = 'Output voltage' if direction == 'source' else 'Input voltage'
    current_parameter = 'Guaranteed continuous output current' if direction == 'source' else 'Worst continuous input current'
    rows = [['Parameter','Min','Max','Unit'], [voltage_parameter,*voltage,'V'],
            [current_parameter,current if direction == 'source' else '0',
             current if direction == 'sink' else '2','A']]
    path = folder/'datasheet.pdf'
    with fitz.open() as pdf:
        page = pdf.new_page(width=700, height=800)
        page.insert_text((30,50), header)
        page.insert_text((30,90), 'temperature: '+temperature)
        if nc: page.insert_text((30,270), 'Pin 1: NC')
        xs, ys = [30,300,400,500,650], [140,170,200,230]
        for x in xs: page.draw_line((x,ys[0]), (x,ys[-1]))
        for y in ys: page.draw_line((xs[0],y), (xs[-1],y))
        for i,row in enumerate(rows):
            for x,value in zip([36,306,406,506],row): page.insert_text((x,160+30*i),value,fontsize=9)
        pdf.save(path)
    sid = kb.add(root,path,'synthetic://r11/'+folder.name,kind='datasheet',license='test-only',
                 metadata=dict(manufacturer='Synthetic',mpn=mpn,package='QFN-2',revision='A'))
    parsed = eb.parse_pdf(root,sid)
    doc, source = eb.load_structure(root,parsed['structure_record_id'])
    table = doc['pages'][0]['tables'][0]
    def support(text,role):
        block=next(b for b in doc['pages'][0]['blocks'] if b['text']==text)
        return dict(structure_record_id=parsed['structure_record_id'],page=1,block_id=block['id'],quote=text,role=role)
    fields=[]
    names = [voltage_parameter.lower().replace(' ','_')+'_minimum',
             voltage_parameter.lower().replace(' ','_')+'_maximum',
             current_parameter.lower().replace(' ','_')+('_minimum' if direction=='source' else '_maximum')]
    for index,(row,column) in enumerate([(1,1),(1,2),(2,1 if direction=='source' else 2)]):
        field=dict(entity=dict(manufacturer='Synthetic',mpn=mpn,package='QFN-2',document_revision='A'),
            field=names[index],category=category,value=rows[row][column],unit=rows[row][3],
            conditions={'temperature':temperature},assessment='extracted',value_state='known',reason='Synthetic R11 fixture',
            evidence=dict(structure_record_id=parsed['structure_record_id'],page=1,block_id=table['id'],quote=' | '.join(rows[row])),
            supporting_evidence=[support(header,'header'),support('temperature: '+temperature,'condition')],
            semantic_binding=dict(kind='table-cell',row=row,value_column=column,parameter_column=0,unit_column=3,
                                  category_support=0,condition_supports={'temperature':1}))
        if index==2 and unknown_current:
            field.update(value=None,unit=None,value_state='unknown',semantic_binding=None)
        fields.append(field)
    if nc:
        anchor=support('Pin 1: NC','header');anchor.pop('role')
        entity=copy.deepcopy(fields[0]['entity']);entity['pin']='1'
        fields.append(dict(entity=entity,field='pin_function',category='pin',value=None,unit=None,
            conditions={},assessment='extracted',value_state='nc',reason='Synthetic explicit NC evidence',
            evidence=anchor,supporting_evidence=[],semantic_binding=None))
    assertions=dict(schema_version=3,set_id=folder.name,structure_record_id=parsed['structure_record_id'],
                    source_sha256=source['sha256'],fields=fields)
    af=folder/'fields.json';af.write_bytes(eb.encode(assertions))
    fid=eb.import_assertions(root,af)['record_id']
    pins={'1':dict(name='VOUT' if direction=='source' else 'VIN',number='1',net=net,props={}),
          '2':dict(name='GND',number='2',net=reference_net,props={})}
    part=dict(props={'Unique ID':'core','MPN':mpn,'Package':'QFN-2','Maker':'Synthetic'},pinInfoMap=pins)
    components={'core':part}
    if external or external_reference:
        components['outside']=dict(props={'Unique ID':'outside'},pinInfoMap={
            '9':dict(name='PEER',number='9',net=reference_net if external_reference else net,props={})})
    enet=dict(version='2.0.0',components=components,designRule={},differentialPair={},netClass={},equalLengthNetGroup={})
    report=folder/'enet.json';report.write_bytes(eb.encode(normalize_source(json.dumps(enet))))
    cid=import_candidate(root,report,['core'],'synthetic://r11/enet/'+folder.name,'test-only')['candidate_record_id']
    links=[dict(component_id='core',pin_id=None,field_record_id=fid,field_index=i,
                identity_properties=dict(manufacturer='Maker',mpn='MPN',package='Package')) for i in range(3)]
    if nc:
        link=copy.deepcopy(links[0]);link.update(pin_id='1',field_index=3);links.append(link)
    packet_plan=dict(schema_version=1,kind='module-evidence-plan',binding_id=folder.name,candidate_record_id=cid,links=links)
    pp=folder/'packet.json';pp.write_bytes(eb.encode(packet_plan))
    pid=me.import_packet(root,pp)['packet_record_id']
    applicable=dict(state='caller-declared-applicable',rationale='Synthetic single operating point only')
    plan=dict(schema_version=1,kind='power-port-profile-plan',profile_id=folder.name,packet_record_id=pid,direction=direction,
        positive=dict(component_id='core',pin_id='1'),reference=dict(component_id='core',pin_id='2'),
        applicability=applicable,conditions={'temperature':temperature},
        voltage=dict(meaning='output-envelope' if direction=='source' else 'acceptable-input',
            lower=dict(association_index=0,expected_field=names[0]),upper=dict(association_index=1,expected_field=names[1])),
        current=dict(meaning='guaranteed-continuous-capacity' if direction=='source' else 'worst-continuous-demand',
            bound=dict(association_index=2,expected_field=names[2]),derating=copy.deepcopy(applicable)))
    pf=folder/'profile-plan.json';pf.write_bytes(eb.encode(plan))
    return dict(plan=plan,plan_path=pf,packet_id=pid,source_id=sid,field_id=fid,assertions=assertions,
                packet_plan=packet_plan,packet_plan_path=pp)


def create_fixture(folder):
    root=folder/'store'
    source=add_port(folder/'source',root,'source')
    sink=add_port(folder/'sink',root,'sink',voltage=('3','3.6'),current='0.8')
    return dict(root=root,source=source,sink=sink)


class PowerConnectionTests(unittest.TestCase):
    def setUp(self):
        import power_connections
        self.pc=power_connections
        self.tmp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime');self.addCleanup(self.tmp.cleanup)
        self.folder=Path(self.tmp.name);self.fixture=create_fixture(self.folder);self.root=self.fixture['root']
        self.kernel=kernel_path()
        if not self.kernel.is_file(): raise RuntimeError('Build actual power kernel first')

    def profile(self,side='source',plan=None):
        return self.pc.build_profile(self.root,eb.encode(plan or self.fixture[side]['plan']))

    def archive(self,side):
        value=self.pc.import_profile(self.root,self.fixture[side]['plan_path'])
        return value['record_id'] if isinstance(value,dict) else value

    def connection_plan(self):
        return dict(schema_version=1,kind='power-connection-plan',connection_id='pair',
            source=dict(instance_id='supply-1',profile_record_id=self.archive('source')),
            sink=dict(instance_id='load-1',profile_record_id=self.archive('sink')),
            reference_connection='direct-common-reference',
            scenario=dict(state='caller-declared-applicable',rationale='Synthetic point-to-point common reference'))

    def pair(self,plan=None):
        return self.pc.build_connection(self.root,eb.encode(plan or self.connection_plan()),self.kernel)

    def test_real_pdf_fields_and_real_cpp_pair(self):
        for side in ('source','sink'):
            packet=me.resolve_packet(self.root,self.fixture[side]['packet_id'])['packet']
            self.assertEqual({a['field_unit']['semantic_check']['state'] for a in packet['associations']},{'rule-supported'})
            self.assertEqual(self.profile(side)['assessment'],'candidate-unreviewed')
        self.assertEqual(self.pair()['calculation']['response']['status'],'compatible-under-declared-model')

    def test_wrong_exact_pin_alias_rejected_without_writes(self):
        for mode in ('alias',):
            plan=copy.deepcopy(self.fixture['source']['plan'])
            plan['positive']['pin_id']='VOUT' if mode=='alias' else '2'
            before=authority(self.root)
            with self.assertRaises(ValueError): self.profile(plan=plan)
            self.assertEqual(before,authority(self.root))

    def test_same_net_and_unconnected_profile_remain_ineligible(self):
        for name,options in [('same-net',dict(reference_net='POWER')),('unconnected',dict(net=''))]:
            fixture=add_port(self.folder/name,self.root,'source',**options)
            value=self.profile(plan=fixture['plan'])
            self.assertFalse(value['positive']['eligible'])
            self.assertIsNotNone(value['quantities']['current'])

    def test_parameter_name_swap_and_meaning_cannot_claim_compatibility(self):
        bad=copy.deepcopy(self.fixture['source']['plan']);bad['voltage']['lower']['expected_field']='input_voltage_minimum'
        with self.assertRaises(ValueError): self.profile(plan=bad)
        bad=copy.deepcopy(self.fixture['source']['plan']);bad['voltage']['meaning']='acceptable-input'
        try:
            value=self.profile(plan=bad)
        except ValueError:
            return
        self.assertIsNone(value['quantities']['voltage']['lower'])

    def test_nonrecommended_unknown_or_incomplete_cannot_pass(self):
        for name,options in [('typical',dict(category='typical')),('absolute',dict(category='absolute-maximum')),
                             ('unknown',dict(unknown_current=True))]:
            fixture=add_port(self.folder/name,self.root,'source',**options)
            value=self.profile(plan=fixture['plan'])
            self.assertIsNone(value['quantities']['current'])
        for mode in ('conditions','derating','applicability'):
            plan=copy.deepcopy(self.fixture['source']['plan'])
            if mode=='conditions': plan['conditions']={'temperature':'85 degC'}
            elif mode=='derating': plan['current']['derating']['state']='incomplete'
            else: plan['applicability']['state']='incomplete'
            value=self.profile(plan=plan)
            if mode=='conditions': self.assertIsNone(value['quantities']['current'])
            else: self.assertIsNotNone(value['quantities']['current'])

    def test_current_shortage_and_source_envelope_outside_sink(self):
        for name,options in [('shortage',dict(current='1.2',voltage=('3','3.6'))),
                             ('outside',dict(current='0.8',voltage=('3.3','3.6')))]:
            fixture=add_port(self.folder/name,self.root,'sink',**options)
            ids=self.pc.import_profile(self.root,fixture['plan_path']);rid=ids['record_id'] if isinstance(ids,dict) else ids
            plan=self.connection_plan();plan['sink']['profile_record_id']=rid
            self.assertEqual(self.pair(plan)['calculation']['response']['status'],'incompatible')

    def test_instance_identity_and_unknown_scenario(self):
        plan=self.connection_plan();plan['sink']['instance_id']=plan['source']['instance_id']
        with self.assertRaises(ValueError): self.pair(plan)
        plan=self.connection_plan();plan['scenario']['state']='incomplete'
        self.assertEqual(self.pair(plan)['calculation']['response']['status'],'indeterminate')

    def test_source_revision_default_rejected_history_replays(self):
        rid=self.archive('source')
        before=self.pc.resolve_profile(self.root,rid)['profile']
        record,path=eb.load_record(self.root,self.fixture['source']['source_id'])
        revision=self.folder/'revised.pdf';revision.write_bytes(path.read_bytes()+b'\n% synthetic revision\n')
        kb.add(self.root,revision,record['source_uri'],kind='datasheet',license=record['license'],
               metadata=record['metadata'],supersedes=[record['record_id']])
        snapshot=authority(self.root)
        with self.assertRaises(ValueError): self.pc.resolve_profile(self.root,rid)
        history=self.pc.resolve_profile(self.root,rid,require_active=False)
        self.assertEqual(before,history['profile'])
        self.assertFalse(history['provenance']['active'])
        self.assertEqual(snapshot,authority(self.root))

    def test_rehashed_fake_profile_cannot_bypass_recomputation(self):
        rid=self.archive('source');record,path=eb.load_record(self.root,rid)
        value=json.loads(path.read_bytes());value['quantities']['current']['value']='999'
        fake=self.folder/'fake.json';fake.write_bytes(eb.encode(value))
        forged=kb.add(self.root,fake,record['source_uri'],kind=record['kind'],
            derived_from=record.get('derived_from'),license=record['license'],metadata=record['metadata'])
        snapshot=authority(self.root)
        with self.assertRaisesRegex(ValueError,'recomputation'): self.pc.resolve_profile(self.root,forged)
        self.assertEqual(snapshot,authority(self.root))

    def test_fake_connection_same_uri_recomputation_rejects(self):
        plan=self.connection_plan();path=self.folder/'pair.json';path.write_bytes(eb.encode(plan))
        rid=self.pc.import_connection(self.root,path,self.kernel)['record_id']
        record,original=eb.load_record(self.root,rid);value=json.loads(original.read_bytes())
        value['calculation']['response']['normalized']['source_guaranteed_current']='999'
        path=self.folder/'fake-pair.json';path.write_bytes(eb.encode(value))
        forged=kb.add(self.root,path,record['source_uri'],kind=record['kind'],derived_from=record['derived_from'],
                      license=record['license'],metadata=record['metadata'])
        with self.assertRaisesRegex(ValueError,'recomputation'):
            self.pc.resolve_connection(self.root,forged,self.kernel)

    def test_sink_only_revision_invalidates_pair_and_history_is_inactive(self):
        plan=self.connection_plan();path=self.folder/'pair.json';path.write_bytes(eb.encode(plan))
        rid=self.pc.import_connection(self.root,path,self.kernel)['record_id']
        original=self.pc.resolve_connection(self.root,rid,self.kernel)['connection']
        record,source=eb.load_record(self.root,self.fixture['sink']['source_id'])
        path=self.folder/'sink-revision.pdf';path.write_bytes(source.read_bytes()+b'\n% sink revision\n')
        kb.add(self.root,path,record['source_uri'],kind=record['kind'],license=record['license'],
               metadata=record['metadata'],supersedes=[record['record_id']])
        with self.assertRaises(ValueError): self.pc.resolve_connection(self.root,rid,self.kernel)
        historical=self.pc.resolve_connection(self.root,rid,self.kernel,require_active=False)
        self.assertEqual(original,historical['connection']);self.assertFalse(historical['provenance']['active'])

    def test_incomplete_profiles_block_compatible_in_actual_pair(self):
        plan=self.connection_plan()
        for mode in ('derating','applicability','conditions','unknown'):
            profile=copy.deepcopy(self.fixture['source']['plan']);profile['profile_id']='incomplete-'+mode
            if mode=='derating': profile['current']['derating']['state']='incomplete'
            elif mode=='applicability': profile['applicability']['state']='incomplete'
            elif mode=='conditions': profile['conditions']={'temperature':'85 degC'}
            else: profile['current']['bound']=None
            path=self.folder/(mode+'.json');path.write_bytes(eb.encode(profile))
            rid=self.pc.import_profile(self.root,path)['record_id']
            request=copy.deepcopy(plan);request['source']['profile_record_id']=rid
            self.assertEqual(self.pair(request)['calculation']['response']['status'],'indeterminate')

    def test_explicit_pin_nc_and_external_boundary_preserved(self):
        fixture=add_port(self.folder/'nc-port',self.root,'source',nc=True,external=True)
        value=self.profile(plan=fixture['plan'])
        self.assertFalse(value['positive']['eligible'])
        self.assertIn('port-nc-evidence-present',value['positive']['reason_codes'])
        self.assertIsNotNone(value['positive']['net'])
        self.assertIn('outside',json.dumps(value['positive']['net']))
        path=fixture['plan_path'];rid=self.pc.import_profile(self.root,path)['record_id']
        plan=self.connection_plan();plan['source']['profile_record_id']=rid
        self.assertEqual(self.pair(plan)['calculation']['response']['status'],'indeterminate')

    def test_independent_port_conditions_and_same_local_net_names(self):
        fixture=add_port(self.folder/'other-temperature',self.root,'sink',voltage=('3','3.6'),current='0.8',temperature='85 degC')
        rid=self.pc.import_profile(self.root,fixture['plan_path'])['record_id']
        plan=self.connection_plan();plan['sink']['profile_record_id']=rid
        value=self.pair(plan)
        self.assertEqual(value['calculation']['response']['status'],'compatible-under-declared-model')
        self.assertEqual(value['source']['positive']['net']['name'],value['sink']['positive']['net']['name'])
        self.assertNotEqual(value['plan']['source']['instance_id'],value['plan']['sink']['instance_id'])

    def test_unmodeled_external_positive_or_reference_blocks_pair(self):
        plan=self.connection_plan()
        for name,options,anchor in [('external-positive',dict(external=True),'positive'),
                                    ('external-reference',dict(external_reference=True),'reference')]:
            fixture=add_port(self.folder/name,self.root,'source',**options)
            profile=self.profile(plan=fixture['plan'])
            self.assertFalse(profile[anchor]['eligible'])
            self.assertIn('port-boundary-unmodeled',profile[anchor]['reason_codes'])
            self.assertIn('outside',json.dumps(profile[anchor]['net']))
            self.assertIsNotNone(profile['quantities']['current'])
            rid=self.pc.import_profile(self.root,fixture['plan_path'])['record_id']
            request=copy.deepcopy(plan);request['source']['profile_record_id']=rid
            self.assertEqual(self.pair(request)['calculation']['response']['status'],'indeterminate')

    def test_embedded_schemas_do_not_drift(self):
        def schema(name):
            value=json.loads((ROOT/'knowledge/schemas'/(name+'-v1.schema.json')).read_bytes())
            return {k:v for k,v in value.items() if k not in ('$schema','title')}
        profile=schema('power-port-profile');connection=schema('power-connection')
        self.assertEqual(profile['properties']['plan'],schema('power-port-profile-plan'))
        self.assertEqual(connection['properties']['plan'],schema('power-connection-plan'))
        for side in ('source','sink'): self.assertEqual(connection['properties'][side],profile)
        calculation=connection['properties']['calculation']['properties']
        self.assertEqual(calculation['request'],schema('power-pair-request'))
        self.assertEqual(calculation['response'],schema('power-pair-result'))

    def test_evaluation_descendant_packet_cannot_be_a_profile_source(self):
        path=self.folder/'evaluation.json';path.write_bytes(b'{}')
        eid=kb.add(self.root,path,'synthetic://r11/eval',kind='evaluation-report')
        record,packet_path=eb.load_record(self.root,self.fixture['source']['packet_id'])
        fake=kb.add(self.root,packet_path,'synthetic://r11/eval-packet',kind=record['kind'],derived_from=eid,
                    license=record['license'],metadata=record['metadata'])
        plan=copy.deepcopy(self.fixture['source']['plan']);plan['packet_record_id']=fake
        for active in (True,False):
            with self.assertRaises(ValueError):
                self.pc.build_profile(self.root,eb.encode(plan),require_active=active)


if __name__=='__main__': unittest.main()
