"""Independent integer baseline for actual C++ endpoint executable (build explicitly)."""
import json,os,random,subprocess,unittest
from copy import deepcopy
from pathlib import Path
from jsonschema import Draft202012Validator
ROOT=Path(__file__).resolve().parents[1]
EXE=ROOT/'.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe'
class EndpointTests(unittest.TestCase):
    def run_cli(self,payload):
        raw=payload if isinstance(payload,bytes) else json.dumps(payload).encode('utf-8')
        r=subprocess.run([str(EXE)],input=raw,capture_output=True,timeout=15)
        self.assertEqual(r.stderr,b'');return r.returncode,json.loads(r.stdout)
    def request(self):
        return dict(schema_version=1,unit='sch-raw-0.01inch',axis='up',pins=[dict(id='pin',origin=[10,20],local=[-5,0])],segments=[dict(id='line',group='wire',start=[5,20],end=[0,20])])
    def test_schema_and_exact_translation(self):
        r=self.request();Draft202012Validator(json.loads((ROOT/'knowledge/schemas/endpoint-request-v1.schema.json').read_text('utf-8'))).validate(r)
        code,out=self.run_cli(r);self.assertEqual(code,0);self.assertEqual(out['rows'][0]['point'],[5,20]);self.assertEqual(len(out['rows'][0]['endpoint_hits']),1)
        self.assertEqual(out['electrical_connectivity'],'not-verified')
    def test_interiors_multiple_groups_and_nonhits_remain_separate(self):
        r=self.request();r['segments'] += [dict(id='cross',group='other',start=[5,0],end=[5,40]),dict(id='near',group='near',start=[6,20],end=[8,20])]
        _,out=self.run_cli(r);self.assertEqual([h['group'] for h in out['rows'][0]['interior_hits']],['other']);self.assertEqual(len(out['rows'][0]['endpoint_hits']),1)
    def test_strict_json_and_budget_failures(self):
        cases=[]
        for key,value in [('schema_version',True),('schema_version',1.0),('axis','down'),('extra',1)]:
            r=self.request();r[key]=value;cases.append(r)
        for point in [[True,0],[0.5,1],[10000001,0]]:
            r=self.request();r['pins'][0]['local']=point;cases.append(r)
        r=self.request();r['segments'][0]['end']=r['segments'][0]['start'];cases.append(r)
        r=self.request();r['pins']*=2;cases.append(r)
        cases += [b'{"schema_version":1,"schema_version":1}',b'\xff',b'{"x":'+b'['*30+b'0'+b']'*30+b'}']
        for case in cases:
            with self.subTest(case=str(case)[:100]):
                code,out=self.run_cli(case);self.assertEqual(code,2);self.assertEqual(out['status'],'invalid')
    def test_random_integer_baseline(self):
        rng=random.Random(100)
        r=self.request();r['pins']=[dict(id=str(i),origin=[rng.randrange(-10,11),rng.randrange(-10,11)],local=[0,0]) for i in range(150)]
        r['segments']=[dict(id=str(i),group=str(i%3),start=[rng.randrange(-10,11),rng.randrange(-10,11)],end=[rng.randrange(-10,11),rng.randrange(-10,11)]) for i in range(40)]
        r['segments']=[s for s in r['segments'] if s['start']!=s['end']]
        _,out=self.run_cli(r)
        for pin,row in zip(r['pins'],out['rows']):
            expected=[dict(segment_id=s['id'],group=s['group']) for s in r['segments'] if pin['origin'] in [s['start'],s['end']]]
            self.assertEqual(row['endpoint_hits'],expected)
if __name__=='__main__':unittest.main()
