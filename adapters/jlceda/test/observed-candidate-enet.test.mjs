import assert from 'node:assert/strict';
import test from 'node:test';
import {normalizeEnetV2} from '../build/enet-v2.js';
import {compareObservedCandidateEnet as compare} from '../build/observed-candidate-enet.js';

function graph(rows,suffix='') {
  const components=Object.fromEntries(rows.map(([designator,pins],i)=>[`component-${i}${suffix}`,{
    props:{Designator:designator},pinInfoMap:Object.fromEntries(Object.entries(pins).map(([number,net])=>[number,{name:number,number,net}]))
  }]));
  const r=normalizeEnetV2(JSON.stringify({version:'2.0.0',components,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
  assert.equal(r.state,'normalized'); return r.graph;
}
const base=[['R1',{'1':'V','2':'INTERNAL'}],['LED1',{'1':'INTERNAL','2':'RETURN'}],['J1',{'1':'V','2':'RETURN'}]];
const pads=[{ref:'R1',pin:'1',net:'V'},{ref:'R1',pin:'2',net:'INTERNAL'},{ref:'LED1',pin:'1',net:'INTERNAL'},{ref:'LED1',pin:'2',net:'RETURN'}];
const side=(name,pin,net)=>[name,{[pin]:net}];

test('compares by exact Designator and pin and counts side-only and common differences separately',()=>{
  const s=graph([...base,side('C1','1','OLD'),side('C2','1',''),side('X1','01','NC_LABEL')]);
  const p=graph([...base,side('C1','1','NEW'),side('C2','1','NEW'),side('X1','1','NC_LABEL')].reverse(),'-pcb');
  const r=compare(s,p,[...pads].reverse());
  assert.equal(r.state,'observed-candidate-match'); assert.equal(r.engineering_verified,false);
  assert.deepEqual(r.board,{schematic_endpoints:9,pcb_endpoints:9,common:8,different:2,different_both_nonempty:1,schematic_only:1,pcb_only:1});
  assert.deepEqual(r.nets.map(x=>[x.net,x.scope,x.schematic_endpoints.length]),[['INTERNAL','internal',2],['RETURN','boundary',2],['V','boundary',2]]);
  assert.deepEqual(r,compare(s,p,pads));
});

test('detects different full network endpoint sets even when counts and all four scoped pads agree',()=>{
  const p=graph([...base.slice(0,2),['J2',{'1':'V','2':'RETURN'}]]);
  const r=compare(graph(base),p,pads);
  assert.equal(r.state,'observed-candidate-mismatch'); assert.ok(r.endpoints.every(x=>x.matched));
  assert.equal(r.nets.find(x=>x.net==='V').scope,'unresolved');
  assert.equal(r.nets.find(x=>x.net==='V').matched,false);
});

test('empty reported net and missing endpoint are distinct, neither implies a candidate match',()=>{
  const s=graph([['R1',{'1':'','2':'INTERNAL'}],...base.slice(1)]);
  const p=graph([['R1',{'2':'INTERNAL'}],...base.slice(1)]);
  const r=compare(s,p,[{...pads[0],net:''},...pads.slice(1)]);
  assert.equal(r.state,'observed-candidate-mismatch');
  assert.deepEqual(r.endpoints[0],{ref:'R1',pin:'1',schematic_net:'',pcb_net:null,pad_net:'',matched:false});
});

test('blocks ambiguous non-candidate designators and duplicate endpoints instead of selecting a row',()=>{
  const pcb=graph(base);
  assert.match(compare(graph([...base,side('J1','3','OTHER')]),pcb,pads).reason,/duplicate Designator/);
  const bad=graph(base); bad.components[0].pins.push(bad.components[0].pins[0]);
  assert.match(compare(bad,pcb,pads).reason,/duplicate endpoint/);
  delete pcb.components[0].props.Designator;
  assert.match(compare(graph(base),pcb,pads).reason,/missing or invalid Designator/);
});

test('rejects duplicate, missing and out-of-scope pad rows',()=>{
  const g=graph(base);
  for (const changed of [pads.slice(1),[pads[1],...pads.slice(1)],[{...pads[0],pin:'01'},...pads.slice(1)]]) {
    assert.equal(compare(g,g,changed).state,'blocked');
  }
  assert.equal(compare(g,g,[{...pads[0],net:'OTHER'},...pads.slice(1)]).state,'observed-candidate-mismatch');
});

test('common net names spanning candidates do not establish an internal link if every shared net leaves scope',()=>{
  const g=graph([...base,side('X1','1','INTERNAL')]);
  const r=compare(g,g,pads);
  assert.equal(r.state,'observed-candidate-mismatch');
  assert.equal(r.has_internal_link,false);
  assert.ok(r.endpoints.every(x=>x.matched));
});
