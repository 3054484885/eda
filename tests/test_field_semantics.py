"""T03 bound-cell positives, counterexamples and consumer integrity."""
import copy
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import field_semantics as fs
import kb
from verify_field_semantics import create_case


class FieldSemanticTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base/'store'
        self.payload, self.doc, self.source = create_case(self.root, self.base)

    def tearDown(self): self.temp.cleanup()

    def field(self): return self.payload['fields'][0]

    def report(self, field=None, version=3):
        return fs.check(field or self.field(), version, self.doc, 'source-metadata-consistent')

    def put(self, payload=None):
        path = self.base/'fields.json'
        path.write_bytes(eb.encode(payload or self.payload))
        return eb.import_assertions(self.root, path)

    def test_explicit_value_units_field_column_category_and_condition_are_supported(self):
        self.assertEqual(self.report()['state'], 'rule-supported')
        self.assertEqual({c['dimension'] for c in self.report()['checks']},
                         {'value','field','statistic','unit','category','conditions','identity'})
        self.put(); eb.build_index(self.root)
        row = eb.fields(self.root, {'semantic_state':'rule-supported'})['results'][0]
        self.assertEqual(row['field']['assessment'], 'extracted')
        self.assertEqual(row['review_authentication'], 'unverified')
        self.assertEqual(row['semantic_check']['observations']['header']['names'], ['Parameter','Min','Max','Unit'])
        resolved = eb.resolve(self.root,row['chunk_id'])
        self.assertEqual(resolved['evidence']['semantic_check'],row['semantic_check'])
        pack = eb.context_pack(self.root,'supply',budget=16000,filters={'semantic_state':'rule-supported'})
        self.assertEqual(pack['evidence'][0]['semantic_check'],row['semantic_check'])
        self.assertIn('not engineering verification',pack['context'])

    def test_wrong_value_column_unit_parameter_category_and_condition_rejected_without_write(self):
        for changes in [{'value':999},{'value':0},{'unit':'mV'},{'field':'output_voltage_maximum'},
                        {'category':'absolute-maximum'},{'conditions':{'temperature':'85 degC'}}]:
            payload = copy.deepcopy(self.payload); payload['fields'][0].update(changes)
            before = len(kb.read_records(self.root))
            with self.assertRaisesRegex(ValueError,'Semantic contradiction'): self.put(payload)
            self.assertEqual(len(kb.read_records(self.root)),before)

    def test_bound_column_statistic_rejects_even_when_value_exists_elsewhere(self):
        f = self.field(); f.update(value=0)
        f['semantic_binding']['value_column'] = 1
        self.assertEqual(self.report()['state'],'contradicted')
        self.assertTrue(any(c['dimension']=='statistic' and c['state']=='contradicted' for c in self.report()['checks']))
        f['field']='supply_voltage_minimum'
        self.assertEqual(self.report()['state'],'rule-supported')
        f['semantic_binding']['row']=2
        self.assertTrue(any(c['reason']=='selected-row-not-covered-by-primary-quote' for c in self.report()['checks']))

    def test_zero_scientific_notation_and_boolean_never_conflate(self):
        f=self.field(); f.update(field='supply_voltage_minimum',value=0)
        f['semantic_binding']['value_column']=1
        self.assertEqual(self.report()['state'],'rule-supported')
        f['value']=False
        self.assertEqual(self.report()['state'],'requires-review')
        f.update(field='quiescent_current_maximum',value=1e-5,unit='A')
        f['semantic_binding'].update(row=3,value_column=2)
        f['evidence']['quote']='Quiescent current | 0.000002 | 0.000010 | A'
        self.assertEqual(self.report()['state'],'rule-supported')
        f['value']='1e-5'
        self.assertEqual(self.report()['state'],'rule-supported')

    def test_header_units_exact_no_unrecorded_conversion(self):
        table=self.doc['pages'][0]['tables'][0]
        table['header']['names'][2]=table['rows'][0][2]='Max (V)'
        self.field()['semantic_binding']['unit_column']=None
        self.assertEqual(self.report()['state'],'rule-supported')
        self.field()['unit']='mV'
        self.assertEqual(self.report()['state'],'contradicted')
        self.field()['unit']='V'
        table['rows'][1][3]='mV'
        self.field()['evidence']['quote']='Supply voltage | 0 | 3.6 | mV'
        self.assertEqual(self.report()['state'],'contradicted')
        self.field()['semantic_binding']['unit_column']=3
        self.assertEqual(self.report()['state'],'contradicted')

    def test_typical_column_and_typical_category_are_separate_from_maximum(self):
        table=self.doc['pages'][0]['tables'][0]
        table['header']['names'][2]=table['rows'][0][2]='Typ'
        f=self.field();f['field']='supply_voltage_typical'
        # A typical column can be part of a recommended operating table.
        self.assertEqual(self.report()['state'],'rule-supported')
        f['category']='typical'
        self.assertEqual(self.report()['state'],'contradicted')
        heading=next(b for b in self.doc['pages'][0]['blocks'] if b['text']=='Recommended operating conditions')
        heading['text']='Typical characteristics'
        f['supporting_evidence'][0]['quote']='Typical characteristics'
        self.assertEqual(self.report()['state'],'rule-supported')

    def test_missing_header_identity_conditions_or_binding_needs_review(self):
        f=self.field()
        for change in ['header','identity','conditions','binding','condition-index','field','unit']:
            field=copy.deepcopy(f); doc=copy.deepcopy(self.doc); status='source-metadata-consistent'
            if change=='header': doc['pages'][0]['tables'][0]['header']=None
            if change=='identity': status='unresolved'
            if change=='conditions': field['conditions']={}; field['semantic_binding']['condition_supports']={}
            if change=='binding': field['semantic_binding']=None
            if change=='condition-index': field['semantic_binding']['condition_supports']['temperature']=999
            if change=='field': field['field']='vendor_symbol'
            if change=='unit': doc['pages'][0]['tables'][0]['header']['names'][3]=doc['pages'][0]['tables'][0]['rows'][0][3]='Units?'
            self.assertEqual(fs.check(field,3,doc,status)['state'],'requires-review',change)

    def test_header_as_data_positions_and_cherry_picked_category_are_not_accepted(self):
        for changes in [{'row':0},{'row':999},{'value_column':999}]:
            field=copy.deepcopy(self.field());field['semantic_binding'].update(changes)
            self.assertEqual(self.report(field)['state'],'contradicted')
        field=copy.deepcopy(self.field());field['supporting_evidence'][0]['quote']='Recommended'
        self.assertEqual(self.report(field)['state'],'contradicted')
        field=copy.deepcopy(self.field());field['supporting_evidence'][1]['quote']='25 degC'
        self.assertEqual(self.report(field)['state'],'requires-review')

    def test_nearest_category_controls_not_a_more_distant_matching_heading(self):
        self.doc['pages'][0]['blocks'].append({'id':'near-heading','bbox':[30,110,500,130],
            'text':'Absolute maximum ratings'})
        self.assertEqual(self.report()['state'],'contradicted')
        f=self.field(); f['supporting_evidence'][0].update(block_id='near-heading',quote='Absolute maximum ratings')
        f['category']='absolute-maximum'
        self.assertEqual(self.report()['state'],'rule-supported')

    def test_omitted_explicit_conditions_and_unrecognized_intervening_heading_need_review(self):
        self.doc['pages'][0]['blocks'].append({'id':'load-condition','bbox':[30,105,500,118],
            'text':'load_current: 1 A'})
        self.assertEqual(self.report()['state'],'requires-review')
        self.assertTrue(any(c['reason']=='unbound-or-conflicting-explicit-page-condition' for c in self.report()['checks']))
        self.doc['pages'][0]['blocks'][-1]['text']='Special operating limitations'
        self.assertEqual(self.report()['state'],'requires-review')
        self.assertTrue(any(c['reason']=='intervening-unclassified-context' for c in self.report()['checks']))

    def test_legacy_wrong_value_survives_as_contradicted_not_verified(self):
        p=copy.deepcopy(self.payload);p['schema_version']=2;p['fields'][0].pop('semantic_binding')
        p['fields'][0]['value']=999
        imported=self.put(p)
        self.assertEqual(imported['semantic_checks'][0]['semantic_check']['state'],'contradicted')
        original=eb.load_record(self.root,imported['record_id'])[1].read_bytes()
        eb.build_index(self.root)
        row=eb.fields(self.root,{'semantic_state':'contradicted'})['results'][0]
        self.assertEqual(row['field']['value'],999)
        self.assertIn('contradicted',eb.context_pack(self.root,'supply',budget=16000,filters={'kind':'field'})['context'])
        self.assertEqual(eb.load_record(self.root,imported['record_id'])[1].read_bytes(),original)
        p['fields'][0]['value']=3.6
        self.assertEqual(eb.assertion_semantics(self.root,p)[0]['semantic_check']['state'],'requires-review')

    def test_unknown_nc_and_review_declared_validated_do_not_bypass_rule(self):
        f=self.field();f.update(value_state='unknown',value=None,unit=None,evidence=None,semantic_binding=None)
        self.assertEqual(self.report()['state'],'unknown');self.put()
        p=copy.deepcopy(self.payload);p['fields'][0].update(value_state='known',value=999,unit='V',
             evidence={'structure_record_id':p['structure_record_id'],'page':1,
                       'block_id':self.doc['pages'][0]['tables'][0]['id'],'quote':'Supply voltage | 0 | 3.6 | V'},
             assessment='validated',review={'reviewer':'synthetic human declaration','reviewer_kind':'human',
                 'method':'test only','reviewed_at':'2026-12-08T10:00:00+08:00'})
        with self.assertRaisesRegex(ValueError,'Semantic contradiction'):self.put(p)
        p=copy.deepcopy(self.payload);p['fields'][0]['entity']['package']='QFN-8'
        with self.assertRaisesRegex(ValueError,'identity mismatch'):self.put(p)

    def test_semantic_cache_flags_cannot_be_forged_and_restore_is_identical(self):
        self.put();eb.build_index(self.root)
        original=eb.fields(self.root)['results']
        row=copy.deepcopy(original[0]);row['semantic_check']['state']='authenticated'
        with closing(sqlite3.connect(self.root/'index'/eb.INDEX)) as conn,conn:
            conn.execute('UPDATE units SET payload=? WHERE chunk_id=?',(json.dumps(row),row['chunk_id']))
        with self.assertRaisesRegex(ValueError,'Cached'):eb.fields(self.root)
        self.assertFalse(eb.doctor(self.root)['ok'])
        eb.build_index(self.root)
        backup=self.base/'backup.zip';eb.backup(self.root,backup)
        target=self.base/'restored';eb.restore(backup,target);eb.build_index(target)
        self.assertEqual(eb.fields(target)['results'],original)
        self.assertTrue(eb.doctor(target)['ok'])

    def test_v1_semantic_report_cache_is_recomputed_too(self):
        p=copy.deepcopy(self.payload);p['schema_version']=1
        for key in ['structure_record_id','source_sha256']:p.pop(key)
        for key in ['semantic_binding','value_state','reason','supporting_evidence']:p['fields'][0].pop(key)
        p['fields'][0]['entity'].pop('document_revision')
        self.put(p);eb.build_index(self.root)
        row=eb.fields(self.root)['results'][0]
        self.assertEqual(row['semantic_check']['state'],'requires-review')
        row['semantic_check']['state']='rule-supported'
        with closing(sqlite3.connect(self.root/'index'/eb.INDEX)) as conn,conn:
            conn.execute('UPDATE units SET payload=? WHERE chunk_id=?',(json.dumps(row),row['chunk_id']))
        with self.assertRaisesRegex(ValueError,'Cached'):eb.fields(self.root)
        self.assertFalse(eb.doctor(self.root)['ok'])


if __name__=='__main__':unittest.main()
