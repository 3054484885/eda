from decimal import Decimal,localcontext
import itertools
import json
import os
from pathlib import Path
import random
import subprocess
import unittest
from jsonschema import Draft202012Validator

ROOT=Path(__file__).resolve().parents[3]
EXE=Path(os.environ.get('EDA_POWER_CLI',ROOT/'.runtime/power-k1-kernel/build/eda_power_cli.exe'))
PATHS=[('source','voltage','lower'),('source','voltage','upper'),('sink','voltage','lower'),('sink','voltage','upper'),('source','guaranteed_current'),('sink','worst_current')]
NAMES=['source_voltage_lower','source_voltage_upper','sink_voltage_lower','sink_voltage_upper','source_guaranteed_current','sink_worst_current']


def q(value,unit='V'): return dict(value=value,unit=unit)


def request():
    return dict(schema_version=1,request_id='pair-01',model_state='caller-declared-applicable',source=dict(voltage=dict(lower=q('4.5'),upper=q('5.5')),guaranteed_current=q('2000','mA')),sink=dict(voltage=dict(lower=q('4500','mV'),upper=q('5500000','uV')),worst_current=q('2','A')))


def put(r,path,value):
    for name in path[:-1]: r=r[name]
    r[path[-1]]=value


class CLITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.req=json.loads((ROOT/'knowledge/schemas/power-pair-request-v1.schema.json').read_text('utf-8'))
        cls.res=json.loads((ROOT/'knowledge/schemas/power-pair-result-v1.schema.json').read_text('utf-8'))
        Draft202012Validator.check_schema(cls.req);Draft202012Validator.check_schema(cls.res)
        cls.validator=Draft202012Validator(cls.res)

    def run_cli(self,payload):
        raw=payload if isinstance(payload,bytes) else json.dumps(payload,ensure_ascii=False).encode()
        p=subprocess.run([str(EXE)],input=raw,capture_output=True,timeout=10)
        self.assertEqual(p.stderr,b'');r=json.loads(p.stdout);self.validator.validate(r)
        self.assertEqual(p.returncode,2 if r['status']=='invalid' else 0)
        self.assertEqual(set(r['normalized']),set(NAMES))
        return r

    def test_schema_contract_drift(self):
        self.assertEqual(set(self.req['required']),{'schema_version','request_id','source','sink','model_state'})
        self.assertEqual(self.req['properties']['schema_version'],dict(const=1,type='integer'))
        self.assertEqual(self.req['properties']['model_state']['enum'],['caller-declared-applicable','incomplete'])
        Draft202012Validator(self.req).validate(request())
        for branch,expected in [('source',{'voltage','guaranteed_current'}),('sink',{'voltage','worst_current'})]:
            self.assertEqual(set(self.req['properties'][branch]['required']),expected)
            self.assertFalse(self.req['properties'][branch]['additionalProperties'])
        range_schema=json.loads((ROOT/'knowledge/schemas/range-request-v1.schema.json').read_text('utf-8'))
        expected_quantity=range_schema['properties']['requested']['properties']['lower']
        for branch,current in [('source','guaranteed_current'),('sink','worst_current')]:
            properties=self.req['properties'][branch]['properties']
            for bound in ['lower','upper']:
                actual=properties['voltage']['properties'][bound]
                self.assertEqual(actual,dict(anyOf=[expected_quantity,dict(type='null')]))
            self.assertEqual(properties[current],dict(anyOf=[expected_quantity,dict(type='null')]))

    def test_boundary_and_normalization(self):
        a=self.run_cli(request());self.assertEqual(a['status'],'compatible-under-declared-model')
        self.assertEqual(a['voltage_status'],'covered');self.assertEqual(a['current_status'],'covered')
        self.assertEqual(a['normalized'],dict(zip(NAMES,['4.5','5.5','4.5','5.5','2','2'])))
        r=request();r['source']['guaranteed_current']=q('1.9999999999999999999999999999999999','A')
        self.assertEqual(self.run_cli(r)['current_status'],'outside')
        r=request();r['source']['voltage']['lower']=q('4.4999999999999999999999999999999999')
        self.assertEqual(self.run_cli(r)['voltage_status'],'outside')

    def test_every_missing_pattern_is_unknown_not_zero(self):
        for missing in itertools.product([False,True],repeat=6):
            r=request()
            for path,absent in zip(PATHS,missing):
                if absent:put(r,path,None)
            a=self.run_cli(r)
            self.assertEqual(a['status'],'indeterminate' if any(missing) else 'compatible-under-declared-model')
            for name,absent in zip(NAMES,missing):self.assertEqual(a['normalized'][name] is None,absent)
        r=request();r['source']['guaranteed_current']=None;r['sink']['worst_current']=q('0','A')
        self.assertEqual(self.run_cli(r)['current_status'],'indeterminate')

    def test_outside_survives_missing_and_incomplete_model(self):
        r=request();r['model_state']='incomplete';r['source']['voltage']['lower']=q('4');r['source']['voltage']['upper']=None;r['source']['guaranteed_current']=None
        self.assertEqual(self.run_cli(r)['status'],'incompatible')
        r=request();r['sink']['voltage']['lower']=None;r['source']['voltage']['upper']=q('6')
        self.assertEqual(self.run_cli(r)['voltage_status'],'outside')
        r=request();r['source']['voltage']['lower']=None;r['source']['voltage']['upper']=q('4');r['sink']['voltage']['upper']=None
        self.assertEqual(self.run_cli(r)['voltage_status'],'outside')
        r=request();r['model_state']='incomplete';r['source']['guaranteed_current']=q('1','A');r['source']['voltage']['upper']=None
        self.assertEqual(self.run_cli(r)['status'],'incompatible')

    def test_model_incomplete_blocks_compatible(self):
        r=request();r['model_state']='incomplete'
        a=self.run_cli(r);self.assertEqual(a['status'],'indeterminate');self.assertEqual(a['voltage_status'],'covered');self.assertEqual(a['current_status'],'covered')

    def test_invalid_negative_reverse_dimension_and_decimal(self):
        for path in PATHS:
            r=request();put(r,path,q('-1e-128','A' if len(path)==2 else 'V'))
            self.assertEqual(self.run_cli(r)['reason_codes'],['negative_dc_value'])
        for branch in ['source','sink']:
            r=request();r[branch]['voltage']['lower']=q('10')
            self.assertEqual(self.run_cli(r)['status'],'invalid')
        r=request();r['source']['voltage']['lower']=q('0','A');self.assertEqual(self.run_cli(r)['reason_codes'],['dimension_mismatch'])
        r=request();r['source']['guaranteed_current']=q('0','V');self.assertEqual(self.run_cli(r)['reason_codes'],['dimension_mismatch'])
        for value in ['NaN','Inf','1e129','1e-129','0'*129,'1.',' 1','1e','1.2.3']:
            r=request();r['source']['guaranteed_current']=q(value,'A');a=self.run_cli(r)
            self.assertEqual(a['status'],'incompatible' if value=='1.' else 'invalid')
        r=request();r['source']['guaranteed_current']=q('-0','A');r['sink']['worst_current']=q('0','A')
        self.assertEqual(self.run_cli(r)['status'],'compatible-under-declared-model')

    def test_strict_protocol(self):
        for value in [True,1.0,'1',None]:
            r=request();r['schema_version']=value;self.assertEqual(self.run_cli(r)['status'],'invalid')
        for id in ['', 'x'*65, 'x\n', '\u7535\u6e90']:
            r=request();r['request_id']=id;self.assertEqual(self.run_cli(r)['request_id'],'')
        for mutate in [lambda r:r.update(extra=1),lambda r:r['source'].update(extra=1),lambda r:r['source']['voltage'].update(extra=1),lambda r:r['source']['guaranteed_current'].update(extra=1),lambda r:r.update(model_state='validated'),lambda r:r['source']['guaranteed_current'].update(value=2)]:
            r=request();mutate(r);self.assertEqual(self.run_cli(r)['status'],'invalid')
        for raw,code in [(b'{"x":1,"\\u0078":2}','duplicate_key'),(b'['*33+b'0'+b']'*33,'depth_limit'),(b' '*(4*1024*1024+1),'input_too_large'),(b'{} {}','malformed_json'),(b'{"x":"\xff"}','malformed_json')]:
            self.assertEqual(self.run_cli(raw)['reason_codes'],[code])

    def test_fixed_seed_independent_decimal_baseline(self):
        rng=random.Random(21911)
        with localcontext() as ctx:
            ctx.prec=400
            for _ in range(100):
                values=[f'{rng.randrange(10**30)}e{rng.randint(-128,128)}' for _ in range(6)]
                units=[rng.choice(['V','mV','uV']) for _ in range(4)]+[rng.choice(['A','mA','uA']) for _ in range(2)]
                exact=[Decimal(v)*Decimal(10)**(-3 if u.startswith('m') else -6 if u.startswith('u') else 0) for v,u in zip(values,units)]
                src=sorted(range(2),key=lambda i:exact[i]);snk=sorted(range(2,4),key=lambda i:exact[i]);order=src+snk+[4,5]
                r=request()
                for path,i in zip(PATHS,order):put(r,path,q(values[i],units[i]))
                compatible=exact[src[0]]>=exact[snk[0]] and exact[src[1]]<=exact[snk[1]] and exact[4]>=exact[5]
                self.assertEqual(self.run_cli(r)['status'],'compatible-under-declared-model' if compatible else 'incompatible')


if __name__=='__main__':unittest.main(verbosity=2)
