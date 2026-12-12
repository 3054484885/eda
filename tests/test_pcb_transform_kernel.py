"""Actual C++ center transform and independent integer baseline, not EDA acceptance."""
import copy
import json
from pathlib import Path
import random
import subprocess
import unittest

ROOT=Path(__file__).resolve().parents[1]
EXE=ROOT/'.runtime/pcb-transform-kernel/build/eda_pcb_transform_cli.exe'

class PcbTransformTests(unittest.TestCase):
    def invoke(self,r):
        data=r if isinstance(r,bytes) else json.dumps(r).encode()
        p=subprocess.run([str(EXE)],input=data,capture_output=True,timeout=15)
        self.assertEqual(p.stderr,b'')
        return p.returncode,json.loads(p.stdout)

    def test_clearance_capsule_corner_threshold_and_half_tick(self):
        a=dict(id='a',center=[0,0],size=[2,10],angle=90,type='OVAL')
        b=dict(id='b',center=[8,5],size=[2,2],angle=0,type='RECT')
        r=dict(schema_version=2,unit='pcb-mil-1e-4',bounds=[-5,-5,9,6],gap=4,shapes=[a,b])
        # Segment ends at (4,0); nearest corner (7,4) is 5 away, minus radius 1.
        code,out=self.invoke(r);self.assertEqual(code,0)
        self.assertEqual(out['pairs'],[]);self.assertEqual(out['outside'],[])
        r['gap']=5;self.assertEqual(self.invoke(r)[1]['pairs'],[[0,1,'below-gap']])
        b.update(center=[6,0],type='ELLIPSE');r['gap']=0
        self.assertEqual(self.invoke(r)[1]['pairs'],[[0,1,'contact']])
        b.update(center=[8,0],size=[3,3]);out=self.invoke(r)[1]
        self.assertEqual(out['extents_x2'][1],[13,-3,19,3]);self.assertEqual(out['outside'],[1])
        for changes in [dict(id='a'),dict(angle=45),dict(size=[3,4]),dict(type='POLYGON')]:
            self.assertEqual(self.invoke(dict(r,shapes=[a,dict(b,**changes)]))[0],2)

    def test_trace_distance_independent_projection(self):
        from fractions import Fraction
        rng=random.Random(451)
        pad=dict(id='p',center=[0,0],size=[20000001]*2,angle=0,type='ELLIPSE')
        lines=[]
        expected=[]
        for i in range(500):
            x,y,u,v=[rng.randint(-190000000,190000000) for _ in range(4)]
            lines.append(dict(id=str(i),start=[x,y],end=[u,v],width=9999999))
            dx,dy=u-x,v-y
            t=max(0,min(1,Fraction(-x*dx-y*dy,dx*dx+dy*dy)))
            d=(x+t*dx)**2+(y+t*dy)**2
            if d<22000000**2:
                expected.append([0,i,'contact' if d<=15000000**2 else 'below-gap'])
        r=dict(schema_version=3,unit='pcb-mil-1e-4',bounds=[-1,-1,1,1],gap=7000000,shapes=[pad],lines=lines)
        self.assertEqual(self.invoke(r)[1]['pairs'],expected)
        pad.update(type='RECT',size=[4,4])
        line=dict(id='l',start=[-10,16],end=[14,-2],width=2)
        # 3x+4y=34; nearest corner (2,2) is 4 away; copper gap is 3.
        r.update(lines=[line],gap=3)
        self.assertEqual(self.invoke(r)[1]['pairs'],[])
        r.update(gap=4)
        self.assertEqual(self.invoke(r)[1]['pairs'],[[0,0,'below-gap']])
        for a,b in [([-100,0],[100,0]),([3,2],[8,8])]:
            line.update(start=a,end=b)
            self.assertEqual(self.invoke(r)[1]['pairs'],[[0,0,'contact']])
        line.update(end=line['start'])
        self.assertEqual(self.invoke(r)[0],2)

    def request(self):
        return dict(schema_version=1,unit='pcb-mil-1e-4',frame='explicit-cartesian',tolerance=2,
                    pads=[dict(id='p',net='N',origin=[100,200],local=[10,20],rotation=90,mirror_x=False,layer=1)],
                    endpoints=[dict(id='e',net='N',point=[80,210],layer=1)])

    def test_transform_exact_near_other_net_and_layer_separation(self):
        r=self.request()
        r['endpoints'] += [dict(id='near',net='N',point=[81,211],layer=1),
                           dict(id='outside',net='N',point=[82,212],layer=1),
                           dict(id='other',net='X',point=[80,210],layer=1),
                           dict(id='layer',net='N',point=[80,210],layer=2)]
        code,out=self.invoke(r);self.assertEqual(code,0)
        p=out['rows'][0];self.assertEqual(p['point'],[80,210])
        self.assertEqual([h['endpoint_id'] for h in p['same_net_exact']],['e'])
        self.assertEqual(p['same_net_near'],[dict(endpoint_id='near',delta=[1,1],distance_squared=2)])
        self.assertEqual([h['endpoint_id'] for h in p['other_or_unknown_net']],['other'])
        self.assertEqual(out['electrical_connectivity'],'not-verified')
        self.assertEqual(out['pad_shape'],'not-transformed')

    def test_seeded_cardinal_rotation_and_mirror_differential(self):
        rng=random.Random(614)
        for mirror in [False,True]:
            for angle in [0,90,180,270]:
                r=self.request();r['pads']=[];r['endpoints']=[]
                expected=[]
                for i in range(60):
                    origin=[rng.randrange(-100000,100000) for _ in range(2)]
                    local=[rng.randrange(-10000,10000) for _ in range(2)]
                    x,y=local;x=-x if mirror else x
                    for _ in range(angle//90): x,y=-y,x
                    world=[origin[0]+x,origin[1]+y];expected.append(world)
                    r['pads'].append(dict(id=str(i),net='N',origin=origin,local=local,rotation=angle,mirror_x=mirror,layer=1))
                    r['endpoints'].append(dict(id=str(i),net='N',point=world,layer=1))
                code,out=self.invoke(r);self.assertEqual(code,0)
                self.assertEqual([p['point'] for p in out['rows']],expected)

    def test_unknown_net_is_never_same_net_even_if_both_empty(self):
        r=self.request();r['pads'][0]['net']='';r['endpoints'][0]['net']=''
        _,out=self.invoke(r);p=out['rows'][0]
        self.assertEqual(p['same_net_exact'],[]);self.assertEqual(len(p['other_or_unknown_net']),1)

    def test_strict_identity_json_types_precision_and_budgets(self):
        edits=[lambda r:r.update(schema_version=True),lambda r:r.update(tolerance=-1),
               lambda r:r.update(tolerance=10001),lambda r:r.update(extra=1),
               lambda r:r['pads'][0].update(rotation=45),lambda r:r['pads'][0].update(mirror_x=0),
               lambda r:r['pads'][0].update(origin=[0.1,0]),lambda r:r['pads'][0].update(layer=0),
               lambda r:r['pads'].append(copy.deepcopy(r['pads'][0])),
               lambda r:r['endpoints'].append(copy.deepcopy(r['endpoints'][0]))]
        for edit in edits:
            r=self.request();edit(r);code,out=self.invoke(r)
            self.assertEqual(code,2);self.assertEqual(out['status'],'invalid')
        for raw in [b'{"schema_version":1,"schema_version":1}',b'[]',b'{} {}',b' '* (4*1024*1024+1)]:
            self.assertEqual(self.invoke(raw)[0],2)

    def test_extreme_nonmatching_positions_do_not_overflow_squared_distance(self):
        r=self.request();r['pads'][0].update(origin=[1000000000]*2,local=[1000000000]*2,rotation=0)
        r['endpoints'][0]['point']=[-1000000000]*2
        code,out=self.invoke(r);self.assertEqual(code,0)
        self.assertEqual(out['rows'][0]['same_net_exact'],[])
        self.assertEqual(out['rows'][0]['point'],[2000000000]*2)

    def test_match_expansion_budget_refuses_partial_results(self):
        r=self.request();r['pads']=[dict(id=str(i),net='N',origin=[0,0],local=[0,0],rotation=0,mirror_x=False,layer=1) for i in range(257)]
        r['endpoints']=[dict(id=str(i),net='N',point=[0,0],layer=1) for i in range(256)]
        self.assertEqual(self.invoke(r)[0],2)

if __name__=='__main__':unittest.main()
