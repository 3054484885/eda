from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

from jsonschema.exceptions import ValidationError
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import native_stat_geometry as n


def fixture(aligned=False):
    body=[[0,10,20,20],[20,10,40,20],[40,10,70,20],[70,10,100,20]] if aligned else [[0,10,20,20],[20,10,70,20],None,[70,10,100,20]]
    t=dict(id='synthetic',bbox=[0,0,100,20],rows=[['','MIN','MAX','UNIT'],['label','1 9',None,'V']],
           row_cells=[[[0,0,20,10],[20,0,40,10],[40,0,70,10],[70,0,100,10]],body],
           extra={'preserved':['raw',None]})
    w=[n.word([25,2,35,8,'MIN',0,0,0]),n.word([45,2,55,8,'MAX',0,1,0]),n.word([85,2,95,8,'UNIT',0,2,0]),
       n.word([25,12,30,18,'1',1,0,0]),n.word([50,12,55,18,'9',1,1,0]),n.word([85,12,90,18,'V',1,2,0])]
    return t,w


class Tests(unittest.TestCase):
    def test_geometry_and_original_data_copy(self):
        t,w=fixture();result=n.process_table(t,w)
        self.assertEqual(result['original_table'],t)
        self.assertEqual(result['x_edges'],[20,40,70,100])
        col=result['rows'][0]['columns']['MIN']
        self.assertEqual(col['lexical_value'],'1')
        self.assertEqual(col['assignment_basis'],'inferred-unverified')
        self.assertEqual(result['schema_version'],1)
        self.assertEqual(result['parameter_role'],'unknown')
        self.assertEqual(result['engineering'],'unverified')
        result['original_table']['extra']['preserved'].clear()
        result['rows'][0]['original_row'].clear()
        result['native_table_words'][0]['bbox'][0]=-1
        self.assertEqual(t['extra']['preserved'],['raw',None])
        self.assertEqual(len(t['rows'][1]),4)
        self.assertEqual(w[0]['bbox'][0],25)

    def test_aligned_grid_consistent_basis(self):
        t,w=fixture(True)
        self.assertEqual(n.process_table(t,w)['rows'][0]['columns']['MIN']['assignment_basis'],'grid-consistent')

    def test_original_grid_overrides_midpoint_counterexample(self):
        t=dict(id='counterexample',bbox=[0,0,110,20],rows=[['','MIN','TYP','MAX','UNIT'],['label','4',None,None,'V']],
               row_cells=[[[0,0,20,10],[20,0,45,10],[45,0,70,10],[70,0,90,10],[90,0,110,10]],
                          [[0,10,20,20],[20,10,45,20],[45,10,70,20],[70,10,90,20],[90,10,110,20]]])
        w=[n.word([25,2,30,8,'MIN',0,0,0]),n.word([50,2,60,8,'TYP',0,1,0]),n.word([75,2,80,8,'MAX',0,2,0]),
           n.word([100,2,105,8,'UNIT',0,3,0]),n.word([42,12,44,18,'4',1,0,0]),n.word([100,12,105,18,'V',1,1,0])]
        row=n.process_table(t,w)['rows'][0]
        self.assertIn('original-grid-inference-conflict',row['reasons'])
        self.assertEqual(row['columns']['TYP']['state'],'unknown')
        self.assertTrue(all(c['assignment_basis']=='unknown' for c in row['columns'].values()))

    def test_unreliable_grid_never_claims_grid_consistent(self):
        for mode in ('missing','header-merged','header-overlap','row-unaligned'):
            t,w=fixture(True)
            if mode=='missing':t['row_cells'][0][1]=None
            elif mode=='header-merged':t['row_cells'][0][1]=[20,0,70,10];t['row_cells'][0][2]=None
            elif mode=='header-overlap':t['row_cells'][0][1]=[20,0,50,10]
            else:t['row_cells'][1][1]=[20,10,41,20]
            result=n.process_table(t,w)
            self.assertTrue(all(c['assignment_basis']!='grid-consistent' for r in result['rows'] for c in r['columns'].values()))

    def test_crossing_word_unknown_not_split(self):
        t,w=fixture();w[3]['bbox']=[35,12,45,18]
        row=n.process_table(t,w)['rows'][0]
        self.assertEqual(len(row['unassigned_words']),1)
        self.assertTrue(all(c['state']=='unknown' for c in row['columns'].values()))

    def test_multivalue_and_multiline_unknown(self):
        for line in (0,9):
            t,w=fixture();w.append(n.word([31,12,34,18,'2',1,line,9]))
            col=n.process_table(t,w)['rows'][0]['columns']['MIN']
            self.assertEqual(col['state'],'unknown');self.assertIsNone(col['lexical_value'])
        t,w=fixture();w[3]=n.word([25,12,30,18,'1 2',1,0,0])
        self.assertEqual(n.process_table(t,w)['rows'][0]['columns']['MIN']['state'],'unknown')

    def test_non_scalar_unicode_and_original_bytes(self):
        for text in ('Internally limited','\u22120.3','NaN','1V','\u00b11'):
            t,w=fixture();w[3]=n.word([25,12,30,18,text,1,0,0])
            col=n.process_table(t,w)['rows'][0]['columns']['MIN']
            self.assertEqual(col['state'],'unknown')
            self.assertEqual(col['words'][0]['text'],text)
            self.assertEqual(col['words'][0]['text_utf8_hex'],text.encode().hex())

    def test_missing_duplicate_lowercase_mixedcase_header_unknown(self):
        for mode in ('missing','duplicate','lower','mixed','multiline'):
            t,w=fixture()
            if mode=='missing':w=w[1:]
            elif mode=='duplicate':w.append(n.word([25,2,35,8,'MIN',0,9,0]))
            elif mode in ('lower','mixed'):w[0]=n.word([25,2,35,8,'min' if mode=='lower' else 'Min',0,0,0])
            else:w[1]['bbox']=[45,10,55,15]
            result=n.process_table(t,w)
            self.assertEqual(result['state'],'unknown');self.assertEqual(result['rows'],[])

    def test_vertical_missing_and_overlapping_rows_unknown(self):
        for mode in ('vertical','missing','overlap'):
            t,w=fixture()
            if mode=='vertical':t['row_cells'][1][1][3]=30;t['bbox'][3]=30
            elif mode=='missing':t['row_cells'][1]=[[0,10,20,20],None,None,None]
            else:t['row_cells'].append([[0,11,100,20]]);t['rows'].append(['overlap'])
            self.assertTrue(all(c['state']=='unknown' for c in n.process_table(t,w)['rows'][0]['columns'].values()))

    def test_input_bad_coordinates_and_identity_reject(self):
        for bad in ([0,0,0,1],[0,0,1,-1],[0,True,1,2],[0,0,float('nan'),2],[0,0,float('inf'),2],[0,0,1000001,2],[0,0,10**1000,2]):
            t,w=fixture();w[3]['bbox']=bad
            with self.assertRaises(ValueError):n.process_table(t,w)
        t,w=fixture();w.append(deepcopy(w[0]))
        with self.assertRaisesRegex(ValueError,'Duplicate'):n.process_table(t,w)
        for mutate in (lambda w:w.update(native_word=True),lambda w:w.update(text_utf8_hex='00'),lambda w:w.update(extra=1)):
            t,w=fixture();mutate(w[0])
            with self.assertRaises(ValueError):n.process_table(t,w)

    def test_bad_table_types_and_grid_bbox_reject(self):
        for mutate in (lambda t:t['rows'].pop(),lambda t:t['row_cells'][0].pop(),
                       lambda t:t['rows'][1].__setitem__(0,True),lambda t:t['row_cells'][0].__setitem__(0,[1,0,0,1]),
                       lambda t:t.update(extra=float('nan')),lambda t:t.update(extra=(1,2))):
            t,w=fixture();mutate(t)
            with self.assertRaises(ValueError):n.process_table(t,w)

    def test_word_converter_strict_types(self):
        for raw in ([0,0,1,1,'x',0,0], [0,0,1,1,1,0,0,0], [0,0,1,1,'x',True,0,0]):
            with self.assertRaises(ValueError):n.word(raw)

    def test_original_cells_must_be_contained_in_table(self):
        for flat in (False,True):
            t,w=fixture()
            if flat:t['cells']=[[0,0,101,20]]
            else:t['row_cells'][1][1]=[20,10,101,20]
            with self.assertRaisesRegex(ValueError,'outside table'):n.process_table(t,w)

    def test_overlapping_header_words_have_no_gap_basis(self):
        t,w=fixture();w[0]['bbox']=[25,2,50,8]
        self.assertEqual(n.process_table(t,w)['state'],'unknown')

    def test_budgets(self):
        t,w=fixture()
        with patch.object(n,'MAX_WORDS',2), self.assertRaisesRegex(ValueError,'count budget'):n.process_table(t,w)
        with patch.object(n,'MAX_ROWS',1), self.assertRaisesRegex(ValueError,'count budget'):n.process_table(t,w)
        with patch.object(n,'MAX_COLS',2), self.assertRaisesRegex(ValueError,'count budget'):n.process_table(t,w)
        with patch.object(n,'MAX_JSON',10), self.assertRaisesRegex(ValueError,'byte budget'):n.process_table(t,w)

    def test_output_schema_and_validation(self):
        t,w=fixture();result=n.process_table(t,w);n.validate_result(result)
        self.assertEqual(n.schema()['$id'],'urn:eda:native-stat-geometry-v1')
        for mutate in (lambda r:r.update(engineering='validated'),lambda r:r.update(extra=1),
                       lambda r:r['rows'][0]['columns']['MIN'].update(assignment_basis='known'),
                       lambda r:r['rows'][0]['columns']['MIN']['words'][0].update(text_utf8_hex='00')):
            bad=deepcopy(result);mutate(bad)
            with self.assertRaises((ValueError,ValidationError)):n.validate_result(bad)

    def test_column_state_shapes_fail_closed(self):
        t,w=fixture();result=n.process_table(t,w)
        mutations=[lambda c:c.update(state='unknown',lexical_value='1',assignment_basis='unknown',reasons=['uncertain']),
                   lambda c:c.update(lexical_value=None),lambda c:c.update(assignment_basis='unknown'),
                   lambda c:c.update(reasons=['uncertain']),lambda c:c.update(words=[]),
                   lambda c:c['words'].append(deepcopy(c['words'][0])),lambda c:c.update(lexical_value='2'),
                   lambda c:c.update(state='unknown',lexical_value=None,assignment_basis='unknown',reasons=[]),
                   lambda c:c.update(state='unknown',lexical_value=None,assignment_basis='grid-consistent',reasons=['uncertain'])]
        for mutate in mutations:
            bad=deepcopy(result);mutate(bad['rows'][0]['columns']['MIN'])
            with self.assertRaises((ValueError,ValidationError)):n.validate_result(bad)

    def test_top_state_shapes_and_header_contract_reject(self):
        t,w=fixture();result=n.process_table(t,w)
        mutations=[lambda r:r.update(state='unknown',reason='uncertain'),lambda r:r.update(header_candidates=2),
                   lambda r:r.update(header_row_index=99),lambda r:r.update(labels=['MIN','TYP','UNIT']),
                   lambda r:r.update(labels=['MAX','MIN','UNIT']),lambda r:r.update(x_edges=[20,40,40,100]),
                   lambda r:r.update(x_edges=[20,40,100]),lambda r:r.update(x_edges=[20,40,float('nan'),100]),
                   lambda r:r['header_words'].reverse(),lambda r:r.update(rows=[])]
        for mutate in mutations:
            bad=deepcopy(result);mutate(bad)
            with self.assertRaises((ValueError,ValidationError)):n.validate_result(bad)
        unknown=n.process_table(t,w[1:])
        for mutate in (lambda r:r.update(reason=''),lambda r:r.update(reason=None),lambda r:r.update(labels=['MIN']),
                       lambda r:r.update(header_row_index=0),lambda r:r.update(header_words=[w[0]]),
                       lambda r:r.update(x_edges=[1]),lambda r:r.update(rows=result['rows'])):
            bad=deepcopy(unknown);mutate(bad)
            with self.assertRaises((ValueError,ValidationError)):n.validate_result(bad)

    def test_row_provenance_and_declared_columns_reject(self):
        t,w=fixture();result=n.process_table(t,w)
        mutations=[lambda r:r.update(original_row=['altered']),lambda r:r['original_row_cells'].__setitem__(0,[0,10,19,20]),
                   lambda r:r.update(row_index=99),lambda r:r.update(row_y=[10,19]),lambda r:r['columns'].pop('MAX'),
                   lambda r:r['columns'].update(TYP=deepcopy(r['columns']['MIN']))]
        for mutate in mutations:
            bad=deepcopy(result);mutate(bad['rows'][0])
            with self.assertRaises((ValueError,ValidationError)):n.validate_result(bad)

    def test_all_nested_word_origins_and_native_table_intersection(self):
        t,w=fixture();result=n.process_table(t,w)
        other=n.word([25,12,30,18,'2',99,0,0])
        bad=deepcopy(result);bad['rows'][0]['columns']['MIN'].update(words=[other],lexical_value='2')
        with self.assertRaisesRegex(ValueError,'absent'):n.validate_result(bad)
        bad=deepcopy(result);bad['rows'][0]['unassigned_words']=[other]
        with self.assertRaisesRegex(ValueError,'absent'):n.validate_result(bad)
        bad=deepcopy(result);bad['native_table_words'].append(n.word([120,12,125,18,'3',99,1,0]))
        with self.assertRaisesRegex(ValueError,'outside'):n.validate_result(bad)

    def test_validator_rejects_promoted_unicode_nonscalar_or_whitespace(self):
        for label,text,word_index in (('MIN','\u22121',3),('MIN','Internally',3),('UNIT','mV / A',5)):
            t,w=fixture();raw=w[word_index]
            w[word_index]=n.word([*raw['bbox'],text,raw['native_block'],raw['native_line'],raw['native_word']])
            result=n.process_table(t,w)
            col=result['rows'][0]['columns'][label]
            self.assertEqual(col['state'],'unknown')
            col.update(state='candidate',lexical_value=text,reasons=[],assignment_basis='inferred-unverified')
            with self.assertRaises(ValueError):n.validate_result(result)


if __name__=='__main__':unittest.main()
