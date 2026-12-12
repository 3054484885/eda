"""Exact fractional independent baseline for actual C++ line clipping."""
from fractions import Fraction
import copy,json,random,subprocess,unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
EXE=ROOT/'.runtime/pcb-transform-kernel/build/eda_pcb_boundary_cli.exe'

class PcbBoundaryTests(unittest.TestCase):
    def invoke(self,r):
        raw=r if isinstance(r,bytes) else json.dumps(r).encode()
        p=subprocess.run([str(EXE)],input=raw,capture_output=True,timeout=15)
        self.assertEqual(p.stderr,b'');return p.returncode,json.loads(p.stdout)
    def request(self,segments=None):
        return dict(schema_version=1,unit='pcb-mil-1e-4',bounds=[[0,0],[10,10]],segments=segments or [])
    def segment(self,a,b,id='s'):
        return dict(id=id,net='N',layer=1,width=7,start=a,end=b)
    def frac(self,f):return Fraction(int(f['numerator']),int(f['denominator']))
    def baseline(self,a,b,lo,hi):
        # Independent enumerate candidate t values and retain points inside the closed rectangle.
        ts={Fraction(0),Fraction(1)}
        for k in range(2):
            if a[k]!=b[k]:
                for edge in [lo[k],hi[k]]:ts.add(Fraction(edge-a[k],b[k]-a[k]))
        valid=[]
        for t in ts:
            if 0<=t<=1 and all(lo[k]<=a[k]+(b[k]-a[k])*t<=hi[k] for k in range(2)):valid.append(t)
        return (min(valid),max(valid)) if valid else None
    def test_crossing_contained_outside_point_touch_boundary_and_fraction(self):
        pairs=[([-5,5],[15,5]),([1,1],[9,9]),([-5,-5],[-1,-1]),([-5,5],[5,15]),
               ([0,-5],[0,15]),([-1,0],[2,2]),([15,5],[-5,5])]
        code,out=self.invoke(self.request([self.segment(a,b,str(i)) for i,(a,b) in enumerate(pairs)]))
        self.assertEqual(code,0)
        self.assertEqual([r['relation'] for r in out['rows']],['clipped','contained','outside','point-touch','clipped','clipped','clipped'])
        r=out['rows'][5];self.assertEqual(self.frac(r['clipped_centerline'][0][1]),Fraction(2,3))
        self.assertEqual(out['module_ownership'],'not-inferred');self.assertEqual(out['copper_envelope'],'not-computed')
        self.assertEqual(len(out['rows'][3]['boundary_points']),1)
        self.assertEqual(out['rows'][0]['width'],7)
    def test_seeded_fraction_differential_and_reversal(self):
        rng=random.Random(771);pairs=[]
        for _ in range(450):
            a=[rng.randrange(-30,31) for _ in range(2)];b=[rng.randrange(-30,31) for _ in range(2)]
            if a!=b:pairs.extend([(a,b),(b,a)])
        code,out=self.invoke(self.request([self.segment(a,b,str(i)) for i,(a,b) in enumerate(pairs)]))
        self.assertEqual(code,0)
        for row,(a,b) in zip(out['rows'],pairs):
            expected=self.baseline(a,b,[0,0],[10,10])
            if expected is None:self.assertEqual(row['relation'],'outside');self.assertIsNone(row['clipped_centerline']);continue
            self.assertEqual(tuple(map(self.frac,row['interval'])),expected)
            for point,t in zip(row['clipped_centerline'],expected):
                self.assertEqual([self.frac(f) for f in point],[a[k]+(b[k]-a[k])*t for k in range(2)])
    def test_strict_failure_and_resource_limits(self):
        base=self.request([self.segment([-5,5],[15,5])])
        edits=[lambda r:r.update(schema_version=True),lambda r:r.update(extra=1),lambda r:r.update(bounds=[[0,0],[0,1]]),
               lambda r:r['segments'][0].update(width=0),lambda r:r['segments'][0].update(start=[0.1,0]),
               lambda r:r['segments'][0].update(end=r['segments'][0]['start']),
               lambda r:r['segments'].append(copy.deepcopy(r['segments'][0])),lambda r:r['segments'][0].update(layer=0)]
        for edit in edits:
            r=copy.deepcopy(base);edit(r);self.assertEqual(self.invoke(r)[0],2)
        for raw in [b'{"schema_version":1,"schema_version":1}',b'{} {}',b' '* (4*1024*1024+1)]:self.assertEqual(self.invoke(raw)[0],2)
    def test_extreme_rational_arithmetic_and_orientation(self):
        a=[-100000000,-99999999];b=[100000000,100000000]
        code,out=self.invoke(self.request([self.segment(a,b)]));self.assertEqual(code,0)
        expected=self.baseline(a,b,[0,0],[10,10]);r=out['rows'][0]
        self.assertEqual(tuple(map(self.frac,r['interval'])),expected)
        for p,t in zip(r['clipped_centerline'],expected):self.assertEqual([self.frac(f) for f in p],[a[k]+(b[k]-a[k])*t for k in range(2)])
if __name__=='__main__':unittest.main()
