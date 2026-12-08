from copy import deepcopy
from pathlib import Path
import sys
import unittest
from jsonschema.exceptions import ValidationError

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
from spice_evaluation import evaluate, validate_plan


def fixture(tran=False):
    p=dict(schema_version=1,kind='spice-numerical-evaluation-plan',evaluation_id='Eval1',scope='numerical-testbench-only',
           report_sha256='a'*64,threshold_basis=dict(kind='developer-testbench',reason='Synthetic numerical test'),
           metrics=[dict(id='Vout',node='OUT',statistic='sample-mean' if tran else 'operating-point',
                         window=dict(start_s='0',end_s='1',max_gap_s='0.5') if tran else None,bounds=dict(lower_v='1',upper_v='3'))])
    r=dict(kind='spice-model-simulation-report',request=dict(analysis=dict(type='tran' if tran else 'op'),nodes=['0','OUT']),
           summary=dict(state='completed',numerical_solution='observed'),diagnostics=[],
           mapping=dict(model=dict(issues=[dict(code='physical-mapping-unknown')],packet_summary=dict(engineering='unverified'))))
    n=dict(analysis='tran' if tran else 'op',points=3 if tran else 1,time_s=[0,0.5,1] if tran else None,
           node_voltages_v={'OUT':[1,2,3] if tran else [2]})
    return p,r,n


class EvaluationTests(unittest.TestCase):
    def test_operating_point_pass_and_closed_bounds(self):
        p,r,n=fixture()
        p['metrics'][0]['bounds']={'lower_v':'2','upper_v':'2'}
        result=evaluate(p,r,n)
        self.assertEqual(result['summary']['state'],'pass')
        self.assertEqual(result['metrics'][0]['value_v'],'2')
        self.assertEqual(result['summary']['engineering'],'unverified')
        self.assertEqual(result['summary']['applicability'],'not-evaluated')
        self.assertEqual(result['summary']['threshold_origin'],'caller-declared-not-independent')
        self.assertEqual(result['report_sha256'],'a'*64)

    def test_all_sample_statistics(self):
        expected={'sample-min':'1','sample-max':'3','sample-mean':'2','sample-span':'2','sample-final':'3'}
        for statistic,value in expected.items():
            p,r,n=fixture(True)
            p['metrics'][0]['statistic']=statistic
            self.assertEqual(evaluate(p,r,n)['metrics'][0]['value_v'],value)

    def test_sample_mean_is_not_time_weighted(self):
        p,r,n=fixture(True)
        n['time_s']=[0,0.1,1]
        p['metrics'][0]['window']['max_gap_s']='0.9'
        result=evaluate(p,r,n)['metrics'][0]
        self.assertEqual(result['value_v'],'2')
        self.assertEqual(result['observations']['interpolation'],'none')
        self.assertIn('not-time-average',result['observations']['mean_basis'])

    def test_inclusive_window_no_interpolation(self):
        p,r,n=fixture(True)
        p['metrics'][0]['window'].update(start_s='0.1',end_s='0.9')
        result=evaluate(p,r,n)['metrics'][0]
        self.assertEqual(result['state'],'unknown')
        self.assertEqual(result['observations']['selected_samples'],1)
        self.assertEqual(result['value_v'],'2')
        self.assertIn('insufficient-selected-samples',result['reason'])

    def test_window_outside_global_coverage_unknown(self):
        p,r,n=fixture(True)
        p['metrics'][0]['window']['end_s']='2'
        metric=evaluate(p,r,n)['metrics'][0]
        self.assertEqual(metric['state'],'unknown')
        self.assertIn('window-not-covered',metric['reason'])

    def test_gap_crossing_window_boundary_counts(self):
        p,r,n=fixture(True)
        n.update(points=4,time_s=[0,0.6,0.7,1])
        n['node_voltages_v']['OUT']=[1,2,2,3]
        p['metrics'][0]['window'].update(start_s='0.5',end_s='0.8',max_gap_s='0.2')
        metric=evaluate(p,r,n)['metrics'][0]
        self.assertEqual(metric['state'],'unknown')
        self.assertEqual(metric['observations']['maximum_covering_gap_s'],'0.6')
        self.assertIn('sampling-gap-exceeds-limit',metric['reason'])

    def test_null_gap_or_threshold_preserves_unknown_with_value(self):
        for field in ('gap','bounds'):
            p,r,n=fixture(True)
            if field=='gap':p['metrics'][0]['window']['max_gap_s']=None
            else:p['metrics'][0]['bounds']=None
            metric=evaluate(p,r,n)['metrics'][0]
            self.assertEqual(metric['state'],'unknown')
            self.assertEqual(metric['value_v'],'2')

    def test_incomplete_diagnostics_missing_data_never_pass(self):
        for mode in ('state','diagnostics','missing','solution'):
            p,r,n=fixture()
            if mode=='state':r['summary']['state']='incomplete'
            elif mode=='diagnostics':r['diagnostics']=[{'code':'warning'}]
            elif mode=='solution':r['summary']['numerical_solution']='unknown'
            else:n=None
            result=evaluate(p,r,n)
            self.assertEqual(result['summary']['state'],'unknown')
            self.assertIsNone(result['metrics'][0]['value_v'])

    def test_fail_priority_and_separate_counts(self):
        p,r,n=fixture()
        p['metrics']=[dict(p['metrics'][0],id='Pass'),dict(p['metrics'][0],id='Fail',bounds={'lower_v':'3','upper_v':'4'}),
                      dict(p['metrics'][0],id='Unknown',bounds=None)]
        result=evaluate(p,r,n)
        self.assertEqual(result['summary']['state'],'fail')
        self.assertEqual(result['summary']['counts'],{'pass':1,'fail':1,'unknown':1})

    def test_preserves_model_issue_summary_without_mutation(self):
        p,r,n=fixture()
        result=evaluate(p,r,n)
        self.assertEqual(result['model_evidence'],r['mapping']['model'])
        result['model_evidence']['issues'].clear()
        self.assertEqual(len(r['mapping']['model']['issues']),1)

    def test_bad_plan_fields_types_and_bounds_reject(self):
        mutations=[lambda p:p.update(schema_version=True),lambda p:p.update(extra=1),
                   lambda p:p['threshold_basis'].update(reason=' '),lambda p:p['metrics'].append(deepcopy(p['metrics'][0])),
                   lambda p:p['metrics'][0].update(node='OUT\n'),lambda p:p['metrics'][0].update(statistic='RMS'),
                   lambda p:p['metrics'][0]['bounds'].update(lower_v='4'),lambda p:p['metrics'][0]['bounds'].update(lower_v=1),
                   lambda p:p['metrics'][0]['bounds'].update(lower_v='NaN'),lambda p:p['metrics'][0]['bounds'].update(lower_v='1e999'),
                   lambda p:p['metrics'][0]['bounds'].update(extra=1),lambda p:p.update(report_sha256='a'*64+'\n')]
        for mutate in mutations:
            p,_,_=fixture();mutate(p)
            with self.assertRaises((ValueError,ValidationError)):
                validate_plan(p)

    def test_bad_windows_and_statistic_analysis_reject(self):
        for key,value in [('start_s','-1'),('end_s','0'),('max_gap_s','0'),('max_gap_s','-1')]:
            p,r,n=fixture(True);p['metrics'][0]['window'][key]=value
            with self.assertRaises(ValueError):evaluate(p,r,n)
        p,r,n=fixture(True);r['request']['analysis']['type']='op'
        with self.assertRaises(ValueError):evaluate(p,r,n)
        p,r,n=fixture();p['metrics'][0]['window']={'start_s':'0','end_s':'1','max_gap_s':'1'}
        with self.assertRaises(ValueError):evaluate(p,r,n)

    def test_unknown_node_and_nonmodel_report_reject(self):
        p,r,n=fixture();p['metrics'][0]['node']='MISSING'
        with self.assertRaises(ValueError):evaluate(p,r,n)
        p,r,n=fixture();r['kind']='spice-simulation-report'
        with self.assertRaises(ValueError):evaluate(p,r,n)

    def test_malformed_waveform_reject(self):
        mutations=[lambda n:n.update(points=True),lambda n:n.update(points=100001),lambda n:n.update(analysis='op'),
                   lambda n:n.update(time_s=[0,0.5,0.5]),lambda n:n.update(time_s=[0,1]),
                   lambda n:n['node_voltages_v'].update(OUT=[1,2]),lambda n:n['node_voltages_v'].update(OUT=[1,True,3]),
                   lambda n:n['node_voltages_v'].update(OUT=[1,float('nan'),3]),lambda n:n['node_voltages_v'].update(OUT=[1,'2',3])]
        for mutate in mutations:
            p,r,n=fixture(True);mutate(n)
            with self.assertRaises(ValueError):evaluate(p,r,n)

    def test_direct_plan_budget(self):
        p,_,_=fixture();p['extra']='x'*(1024*1024)
        with self.assertRaisesRegex(ValueError,'budget'):validate_plan(p)

    def test_exact_positive_and_negative_decimal_limit_reject(self):
        for value in ('1000000000000000000.0000000000001', '-1000000000000000000.0000000000001'):
            p,_,_=fixture()
            p['metrics'][0]['bounds']={'lower_v':value,'upper_v':value}
            with self.subTest(value=value), self.assertRaisesRegex(ValueError,'bounded SI'):
                validate_plan(p)
        for value in ('1000000000000000000', '-1000000000000000000'):
            p,_,_=fixture()
            p['metrics'][0]['bounds']={'lower_v':value,'upper_v':value}
            validate_plan(p)


if __name__=='__main__':unittest.main()
