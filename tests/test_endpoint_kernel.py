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
    def test_v2_axes_and_cardinal_rotation(self):
        expected={0:[12,-23],90:[13,-18],180:[8,-17],270:[7,-22]}
        for angle,point in expected.items():
            r=self.request();r['schema_version']=2
            r['pins']=[dict(id='p',origin=[10,20],local=[2,3],origin_axis='down',local_axis='down',rotation=angle)]
            r['segments']=[dict(id='s',group='w',start=[point[0],-point[1]],end=[point[0]+1,-point[1]],axis='down')]
            Draft202012Validator(json.loads((ROOT/'knowledge/schemas/endpoint-request-v2.schema.json').read_text('utf-8'))).validate(r)
            code,out=self.run_cli(r);self.assertEqual(code,0);self.assertEqual(out['schema_version'],2)
            self.assertEqual(out['rows'][0]['point'],point);self.assertEqual(len(out['rows'][0]['endpoint_hits']),1)
        for field,value in [('rotation',45),('rotation',True),('origin_axis',None),('local_axis','invalid')]:
            bad=deepcopy(r);bad['pins'][0][field]=value
            self.assertEqual(self.run_cli(bad)[0],2)
    def test_hit_expansion_is_bounded(self):
        r=self.request();r['pins']=[dict(id=str(i),origin=[0,0],local=[0,0]) for i in range(257)]
        r['segments']=[dict(id=str(i),group='w',start=[0,0],end=[1,0]) for i in range(256)]
        self.assertEqual(self.run_cli(r)[0],2)
    def test_v3_point_carriers_separate_from_segments(self):
        r=dict(schema_version=3,unit='sch-raw-0.01inch',axis='up',pins=[dict(id='p',origin=[10,20],local=[2,3],origin_axis='down',local_axis='down',rotation=90)],segments=[dict(id='s',group='wire',start=[13,18],end=[14,18],axis='down')],points=[dict(id='z',group='point-wire',point=[13,18],axis='down'),dict(id='near',group='near',point=[13,19],axis='down')])
        Draft202012Validator(json.loads((ROOT/'knowledge/schemas/endpoint-request-v3.schema.json').read_text('utf-8'))).validate(r)
        code,out=self.run_cli(r);self.assertEqual(code,0);row=out['rows'][0]
        self.assertEqual(row['point'],[13,-18]);self.assertEqual(row['point_hits'],[dict(point_id='z',group='point-wire')]);self.assertEqual(len(row['endpoint_hits']),1)
        for mutate in [lambda x:x['points'][0].update(id='s'),lambda x:x['points'][0].update(axis=None),lambda x:x['points'][0].update(point=[True,0]),lambda x:x.update(points=x['points']*2),lambda x:x.update(schema_version=2)]:
            bad=deepcopy(r);mutate(bad);self.assertEqual(self.run_cli(bad)[0],2)
    def test_v3_combined_hit_limit(self):
        r=dict(schema_version=3,unit='sch-raw-0.01inch',axis='up',pins=[dict(id=str(i),origin=[0,0],local=[0,0],origin_axis='up',local_axis='up',rotation=0) for i in range(256)],segments=[dict(id='s'+str(i),group='w',start=[0,0],end=[1,0],axis='up') for i in range(128)],points=[dict(id='z'+str(i),group='w',point=[0,0],axis='up') for i in range(128)])
        self.assertEqual(self.run_cli(r)[0],0)
        r['points'].append(dict(id='overflow',group='w',point=[0,0],axis='up'));self.assertEqual(self.run_cli(r)[0],2)
    def test_v4_wire_partitions_and_intersection_classes(self):
        def segment(id,group,a,b):return dict(id=id,group=group,start=a,end=b,axis='up')
        r=dict(schema_version=4,unit='sch-raw-0.01inch',axis='up',pins=[],segments=[segment('a','one',[0,0],[10,0]),segment('b','one',[10,0],[10,10]),segment('isolated','one',[30,0],[40,0]),segment('cross','two',[5,-5],[5,5]),segment('tee','three',[2,0],[2,4]),segment('end','four',[-2,0],[0,0]),segment('overlap','five',[1,0],[3,0])],points=[dict(id='p',group='one',point=[10,5],axis='up')])
        Draft202012Validator(json.loads((ROOT/'knowledge/schemas/endpoint-request-v4.schema.json').read_text('utf-8'))).validate(r)
        code,out=self.run_cli(r);self.assertEqual(code,0);g=next(g for g in out['wire_geometry']['groups'] if g['group']=='one')
        self.assertEqual({frozenset(c) for c in g['components']},{frozenset(['a','b','p']),frozenset(['isolated'])})
        classes={frozenset([x['a_id'],x['b_id']]):x['kind'] for x in out['wire_geometry']['cross_group_intersections']}
        for other,kind in [('cross','interior-crossing'),('tee','endpoint-interior'),('end','endpoint-endpoint'),('overlap','collinear-overlap')]:self.assertEqual(classes[frozenset(['a',other])],kind)
        bad=deepcopy(r);bad['segments'][0]['end']=[10,1];self.assertEqual(self.run_cli(bad)[0],2)
        old=deepcopy(bad);old['schema_version']=3;self.assertEqual(self.run_cli(old)[0],0)
    def test_v4_cross_pair_limit(self):
        r=dict(schema_version=4,unit='sch-raw-0.01inch',axis='up',pins=[],segments=[],points=[dict(id=str(i),group=str(i),point=[0,0],axis='up') for i in range(363)])
        self.assertEqual(self.run_cli(r)[0],2)
if __name__=='__main__':unittest.main()
