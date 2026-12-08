from decimal import Decimal,localcontext
import json
import os
from pathlib import Path
import random
import subprocess
import unittest
from jsonschema import Draft202012Validator

ROOT=Path(__file__).resolve().parents[3]
EXE=Path(os.environ.get('EDA_RAIL_CLI',ROOT/'.runtime/rail-k1-kernel/build/eda_rail_cli.exe'))


def q(value,unit='V'):return dict(value=value,unit=unit)


def sink(id='load01',demand='0.4',unit='A'):
    return dict(instance_id=id,voltage=dict(lower=q('4.5'),upper=q('5.5')),worst_current=q(demand,unit))


def request():
    return dict(schema_version=1,request_id='rail-01',model_state='caller-declared-applicable',source=dict(instance_id='source01',voltage=dict(lower=q('4500','mV'),upper=q('5500000','uV')),guaranteed_current=q('1','A')),sinks=[sink(),sink('load02')])


def canonical(value):
    text=format(value,'f')
    return text.rstrip('0').rstrip('.') if '.' in text else text


class CLITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.req=json.loads((ROOT/'knowledge/schemas/power-rail-request-v1.schema.json').read_text('utf-8'))
        cls.res=json.loads((ROOT/'knowledge/schemas/power-rail-result-v1.schema.json').read_text('utf-8'))
        Draft202012Validator.check_schema(cls.req);Draft202012Validator.check_schema(cls.res)
        cls.validator=Draft202012Validator(cls.res)

    def run_cli(self,payload):
        raw=payload if isinstance(payload,bytes) else json.dumps(payload,ensure_ascii=False).encode()
        p=subprocess.run([str(EXE)],input=raw,capture_output=True,timeout=10)
        self.assertEqual(p.stderr,b'');out=json.loads(p.stdout);self.validator.validate(out)
        self.assertEqual(p.returncode,2 if out['status']=='invalid' else 0)
        if out['status']=='invalid':
            self.assertEqual(out['sinks'],[])
            self.assertEqual(out['normalized']['unknown_instance_ids'],[])
            for key,value in out['normalized'].items():
                if key!='unknown_instance_ids':self.assertIsNone(value)
        return out

    def test_schema_contract_drift(self):
        pair=json.loads((ROOT/'knowledge/schemas/power-pair-request-v1.schema.json').read_text('utf-8'))
        self.assertEqual(set(self.req['required']),{'schema_version','request_id','source','sinks','model_state'})
        self.assertEqual(self.req['properties']['schema_version'],dict(const=1,type='integer'))
        self.assertEqual(self.req['properties']['model_state'],pair['properties']['model_state'])
        self.assertEqual(self.req['properties']['sinks']['minItems'],1)
        self.assertEqual(self.req['properties']['sinks']['maxItems'],256)
        for name in ['voltage','guaranteed_current']:
            self.assertEqual(self.req['properties']['source']['properties'][name],pair['properties']['source']['properties'][name])
        for name in ['voltage','worst_current']:
            self.assertEqual(self.req['properties']['sinks']['items']['properties'][name],pair['properties']['sink']['properties'][name])
        Draft202012Validator(self.req).validate(request())

    def test_total_is_not_pairwise_and_same_values_are_not_deduplicated(self):
        r=request();a=self.run_cli(r)
        self.assertEqual(a['status'],'compatible-under-declared-model');self.assertEqual(a['normalized']['total_demand'],'0.8')
        for load in r['sinks']:load['worst_current']=q('0.8','A')
        a=self.run_cli(r);self.assertEqual(a['current_status'],'outside');self.assertEqual(a['normalized']['total_demand'],'1.6')
        self.assertEqual(a['voltage_status'],'covered')

    def test_mixed_units_exact_decimal_and_boundary(self):
        r=request();r['sinks']=[sink('a','0.1'),sink('b','200','mA'),sink('c','300000','uA')]
        r['source']['guaranteed_current']=q('600','mA')
        a=self.run_cli(r);self.assertEqual(a['status'],'compatible-under-declared-model');self.assertEqual(a['normalized']['total_demand'],'0.6')
        r['source']['guaranteed_current']=q('0.59999999999999999999999999999999999','A')
        self.assertEqual(self.run_cli(r)['current_status'],'outside')

    def test_extreme_scales_carry_and_more_than_input_length(self):
        with localcontext() as context:
            context.prec=1024
            cases=[['1e128','1e-128'],['9'*128,'1'],['0.1','0.2'],['9'*128+'e128','.'+'0'*127+'1e-128']]
            for values in cases:
                r=request();r['source']['guaranteed_current']=None;r['sinks']=[sink(f'load{i}',v) for i,v in enumerate(values)]
                a=self.run_cli(r);expected=sum(map(Decimal,values),Decimal(0))
                self.assertEqual(a['normalized']['total_demand'],canonical(expected));self.assertEqual(a['status'],'indeterminate')
            r['sinks'][1]['worst_current']['unit']='uA'
            expected=Decimal(cases[-1][0])+Decimal(cases[-1][1])*Decimal('1e-6')
            a=self.run_cli(r);self.assertEqual(a['normalized']['total_demand'],canonical(expected));self.assertGreater(len(a['normalized']['total_demand']),400)

    def test_unknown_demand_and_capacity(self):
        r=request();r['sinks'][1]['worst_current']=None
        a=self.run_cli(r);self.assertEqual(a['current_status'],'indeterminate');self.assertEqual(a['normalized']['known_demand_subtotal'],'0.4')
        self.assertIsNone(a['normalized']['total_demand']);self.assertEqual(a['normalized']['unknown_demand_count'],1);self.assertEqual(a['normalized']['unknown_instance_ids'],['load02'])
        r['source']['guaranteed_current']=q('0.3','A');a=self.run_cli(r)
        self.assertEqual(a['status'],'incompatible');self.assertIsNone(a['normalized']['total_demand'])
        r['source']['guaranteed_current']=None;a=self.run_cli(r);self.assertEqual(a['current_status'],'indeterminate')
        for load in r['sinks']:load['worst_current']=None
        a=self.run_cli(r);self.assertEqual(a['normalized']['known_demand_subtotal'],'0');self.assertEqual(a['normalized']['unknown_demand_count'],2)

    def test_voltage_per_sink_unknown_and_model_priority(self):
        r=request();r['sinks'][1]['voltage']['upper']=q('5')
        a=self.run_cli(r);self.assertEqual(a['status'],'incompatible');self.assertEqual(a['sinks'][0]['voltage_status'],'covered');self.assertEqual(a['sinks'][1]['voltage_status'],'outside')
        r['model_state']='incomplete';r['sinks'][0]['worst_current']=None
        self.assertEqual(self.run_cli(r)['status'],'incompatible')
        r=request();r['model_state']='incomplete';self.assertEqual(self.run_cli(r)['status'],'indeterminate')
        r=request();r['source']['voltage']['lower']=None;self.assertEqual(self.run_cli(r)['voltage_status'],'indeterminate')
        r['source']['voltage']['upper']=q('4');r['sinks'][0]['voltage']['upper']=None
        self.assertEqual(self.run_cli(r)['sinks'][0]['voltage_status'],'outside')

    def test_permutation_preserves_math_and_instances(self):
        r=request();r['sinks']=[sink('z','1e128'),sink('a','1e-128'),sink('m','0.2')]
        r['source']['guaranteed_current']=None
        a=self.run_cli(r);r['sinks'].reverse();b=self.run_cli(r)
        self.assertEqual(a['normalized'],b['normalized']);self.assertEqual(a['status'],b['status'])
        self.assertEqual({x['instance_id']:x for x in a['sinks']},{x['instance_id']:x for x in b['sinks']})
        self.assertEqual([s['instance_id'] for s in b['sinks']],['m','a','z'])

    def test_count_boundary_and_duplicate_identity(self):
        r=request();r['sinks']=[sink(f'sink{i}','4','mA') for i in range(256)]
        a=self.run_cli(r);self.assertEqual(len(a['sinks']),256);self.assertEqual(a['normalized']['total_demand'],'1.024')
        r['sinks'].append(sink('extra'));self.assertEqual(self.run_cli(r)['status'],'invalid')
        r=request();r['sinks']=[];self.assertEqual(self.run_cli(r)['status'],'invalid')
        for duplicate in ['source01','load01']:
            r=request();r['sinks'][1]['instance_id']=duplicate;self.assertEqual(self.run_cli(r)['reason_codes'],['duplicate_instance_id'])

    def test_invalid_quantity_and_strict_protocol(self):
        for bad in ['-1','-1e-128','NaN','1e129','1e-129','0'*129]:
            r=request();r['sinks'][-1]['worst_current']=q(bad,'A');self.assertEqual(self.run_cli(r)['status'],'invalid')
        for mutate in [lambda r:r.update(schema_version=True),lambda r:r.update(schema_version=1.0),lambda r:r.update(extra=1),lambda r:r['source'].update(extra=1),lambda r:r['sinks'][0].update(extra=1),lambda r:r['sinks'][0]['voltage']['lower'].update(unit='A'),lambda r:r['source']['guaranteed_current'].update(unit='V'),lambda r:r['source']['voltage']['lower'].update(value='7000'),lambda r:r['sinks'][1]['voltage']['lower'].update(value='7'),lambda r:r['sinks'][0].update(instance_id='bad\n')]:
            r=request();mutate(r);self.assertEqual(self.run_cli(r)['status'],'invalid')
        for payload,code in [(b'{"x":1,"\\u0078":2}','duplicate_key'),(b'['*33+b'0'+b']'*33,'depth_limit'),(b' '*(4*1024*1024+1),'input_too_large'),(b'{} {}','malformed_json'),(b'{"x":"\xff"}','malformed_json')]:
            self.assertEqual(self.run_cli(payload)['reason_codes'],[code])

    def test_fixed_seed_1024_precision_independent_sum(self):
        rng=random.Random(128256)
        with localcontext() as context:
            context.prec=1024
            for _ in range(80):
                r=request();r['sinks']=[];expected=Decimal(0);unknown=[]
                for i in range(rng.randint(1,32)):
                    value=f'{rng.randrange(10**rng.randint(1,128))}e{rng.randint(-128,128)}';unit=rng.choice(['A','mA','uA'])
                    load=sink(f'load{i}',value,unit)
                    if rng.randrange(20)==0:load['worst_current']=None;unknown.append(f'load{i}')
                    else:expected+=Decimal(value)*Decimal(10)**({'A':0,'mA':-3,'uA':-6}[unit])
                    r['sinks'].append(load)
                capacity='9'*128+'e128';r['source']['guaranteed_current']=q(capacity,'A')
                a=self.run_cli(r);self.assertEqual(a['normalized']['known_demand_subtotal'],canonical(expected))
                self.assertEqual(a['normalized']['total_demand'],None if unknown else canonical(expected));self.assertEqual(a['normalized']['unknown_instance_ids'],unknown)
                status='incompatible' if expected>Decimal(capacity) else 'indeterminate' if unknown else 'compatible-under-declared-model'
                self.assertEqual(a['status'],status)


if __name__=='__main__':unittest.main(verbosity=2)

