from copy import deepcopy
import json
import os
from pathlib import Path
import subprocess
import unittest

ROOT=Path(__file__).resolve().parents[3]
EXE=Path(os.environ.get('EDA_CHANGE_CLI',ROOT/'.runtime/change-k1-kernel/build/eda_change_cli.exe'))


def item(id='r01'):
    return dict(id=id,priority='required',origin=dict(kind='user-declaration',text='power'),criterion=dict(kind='range',parameter='voltage',requested=dict(lower=dict(value='1',unit='V'),upper=dict(value='5',unit='V')),conditions={}))


def request():
    r=dict(schema_version=1,kind='product-requirements',requirements_id='power01',product_intent='power product',items=[item(),item('r02')])
    return dict(schema_version=1,request_id='req-01',baseline=r,proposed=deepcopy(r),locked_requirement_ids=['r01'])


class CLITests(unittest.TestCase):
    def test_authoritative_schema_and_embedded_product_contract(self):
        from jsonschema import Draft202012Validator
        spec=json.loads((ROOT/'knowledge/schemas/product-requirements-v1.schema.json').read_text('utf-8'))
        schema=json.loads((ROOT/'knowledge/schemas/requirement-change-request-v1.schema.json').read_text('utf-8'))
        Draft202012Validator.check_schema(schema)
        Draft202012Validator(schema).validate(request())
        expected={k:v for k,v in spec.items() if k not in {'$schema','title','$id'}}
        self.assertEqual(schema['properties']['baseline'],expected)
        self.assertEqual(schema['properties']['proposed'],expected)
        self.assertEqual(schema['properties']['schema_version'].get('type'),'integer')
        for payload in [request(),dict(request(),request_id='bad id'),dict(request(),extra=1)]:
            errors=list(Draft202012Validator(schema).iter_errors(payload))
            result=self.run_cli(payload)
            self.assertEqual(bool(errors),result['status']=='invalid')

    def run_cli(self,payload):
        raw=payload if isinstance(payload,bytes) else json.dumps(payload,ensure_ascii=False).encode()
        p=subprocess.run([str(EXE)],input=raw,capture_output=True,timeout=10)
        self.assertEqual(p.stderr,b'')
        r=json.loads(p.stdout)
        self.assertEqual(set(r),{'schema_version','request_id','status','reason_codes','changes','lock_checks','global_changes','recheck_requirement_ids'})
        self.assertEqual(p.returncode,2 if r['status']=='invalid' else 0)
        if r['status']=='invalid':
            for key in ['changes','lock_checks','global_changes','recheck_requirement_ids']: self.assertEqual(r[key],[])
        schema=ROOT/'knowledge/schemas/requirement-change-result-v1.schema.json'
        if schema.exists():
            from jsonschema import Draft202012Validator
            Draft202012Validator(json.loads(schema.read_text('utf-8'))).validate(r)
        return r

    def test_unchanged_and_object_order(self):
        r=request(); r['proposed']['items'][0]=dict(reversed(list(r['proposed']['items'][0].items())))
        self.assertEqual(self.run_cli(r)['status'],'unchanged')

    def test_delete_rename_and_added(self):
        r=request(); r['proposed']['items'].pop(0)
        a=self.run_cli(r); self.assertEqual(a['status'],'lock-conflict'); self.assertEqual(a['lock_checks'][0]['status'],'removed')
        r=request(); r['proposed']['items'][0]['id']='r03'
        a=self.run_cli(r); self.assertEqual([v['change_type'] for v in a['changes']],['removed','added'])
        self.assertEqual(a['recheck_requirement_ids'],['r02','r03'])
        r=request(); r['locked_requirement_ids']=['r01','r02']
        r['proposed']['items'][0]['priority']='preference'; r['proposed']['items'].pop(1)
        self.assertEqual(self.run_cli(r)['reason_codes'],['locked_item_changed','locked_item_removed'])

    def test_fields_and_unit_representation(self):
        for field in ['priority','origin','criterion']:
            r=request()
            if field=='priority': r['proposed']['items'][0][field]='preference'
            elif field=='origin': r['proposed']['items'][0][field]=dict(kind='system-assumption',text='assumed')
            else: r['proposed']['items'][0][field]['requested']['lower']=dict(value='1000',unit='mV')
            a=self.run_cli(r); self.assertEqual(a['status'],'lock-conflict'); self.assertEqual(a['changes'][0]['changed_fields'],[field])
        r=request(); r['proposed']['items'][1]['priority']='preference'
        self.assertEqual(self.run_cli(r)['status'],'changes-allowed')
        r=request(); target=r['proposed']['items'][0]
        target['priority']='preference'; target['origin']=dict(kind='system-assumption',text='assumed')
        target['criterion']['requested']['lower']=dict(value='1000',unit='mV')
        self.assertEqual(self.run_cli(r)['changes'][0]['changed_fields'],['priority','origin','criterion'])

    def test_global_and_conservative_recheck(self):
        r=request(); r['proposed']['product_intent']='new power product'; r['proposed']['items'].reverse()
        a=self.run_cli(r); self.assertEqual(a['global_changes'],['product_intent','item_order'])
        self.assertEqual(a['status'],'changes-allowed'); self.assertEqual(a['recheck_requirement_ids'],['r01','r02'])

    def test_type_and_exact_numeric_conditions(self):
        for old,new,expected in [('1','1.0','lock-conflict'),('1.0','1.00','unchanged'),('1.00000000000000001','1.0','lock-conflict'),('true','1','lock-conflict'),('"1"','1','lock-conflict'),('1e-128','2e-128','lock-conflict')]:
            r=request()
            r['baseline']['items'][0]['criterion']['conditions']['value']='OLD'
            r['proposed']['items'][0]['criterion']['conditions']['value']='NEW'
            raw=json.dumps(r).replace('"OLD"',old).replace('"NEW"',new)
            self.assertEqual(self.run_cli(raw.encode())['status'],expected)

    def test_invalid_prechecks(self):
        mutations=[lambda r:r.update(schema_version=1.0),lambda r:r.update(extra=1),lambda r:r.update(locked_requirement_ids=['r02','r01']),lambda r:r.update(locked_requirement_ids=['missing']),lambda r:r['proposed'].update(requirements_id='different'),lambda r:r['proposed']['items'].append(deepcopy(r['proposed']['items'][0])),lambda r:r['proposed']['items'][0]['origin'].update(text='absent'),lambda r:r['proposed']['items'][0]['criterion']['requested']['lower'].update(value='6'),lambda r:r['proposed']['items'][0]['criterion']['requested']['lower'].update(unit='A'),lambda r:r['proposed']['items'][0]['criterion']['conditions'].update(x=9007199254740992),lambda r:r['proposed'].update(product_intent='\u3000'),lambda r:r['proposed'].update(schema_version=True)]
        for mutate in mutations:
            r=request(); mutate(r)
            with self.subTest(r=r): self.assertEqual(self.run_cli(r)['status'],'invalid')
        r=request(); r['proposed']['items'][0]['criterion']['conditions']['value']='BADNUMBER'
        raw=json.dumps(r).replace('"BADNUMBER"','1e129').encode()
        a=self.run_cli(raw); self.assertEqual(a['status'],'invalid'); self.assertEqual(a['request_id'],'req-01')

    def test_unimplemented(self):
        r=request()
        for key in ['baseline','proposed']: r[key]['items'][0]['criterion']=dict(kind='unimplemented',domain='mechanical',description='board outline')
        self.assertEqual(self.run_cli(r)['status'],'unchanged')

    def test_protocol_resource_errors(self):
        for payload,reason in [(b'{"x":1,"\\u0078":2}','duplicate_key'),(b'['*33+b'0'+b']'*33,'depth_limit'),(b' '*(4*1024*1024+1),'input_too_large'),(b'{} {}','malformed_json'),(b'{"x":"\xff"}','malformed_json')]:
            self.assertEqual(self.run_cli(payload)['reason_codes'],[reason])


if __name__=='__main__': unittest.main(verbosity=2)
