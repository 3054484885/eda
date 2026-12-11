import test from 'node:test';
import assert from 'node:assert/strict';
import {observeBundle} from '../build/source-bundle.js';
import {observeDevices} from '../build/source-device.js';

// Partial parser fixtures; not deliverable EDA designs.
const row=(type,id,data)=>JSON.stringify({type,...(id?{id}:{}),ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
function fixture({symbol='sym',footprint='fp',device='dev',meta={attributes:{Symbol:'sym',Footprint:'fp'}},controls={},extra=''}={}){
 return observeBundle('test.epru',Buffer.from(
  head('SYMBOL','sym')+row('PART','part',{})+row('PIN','pin',{partId:'part'})+attr('n','pin','Pin Number','01')+
  head('FOOTPRINT','fp')+row('PAD','pad',{num:'01'})+
  head('DEVICE','dev')+row('META','META',meta)+
  head('BOARD','b')+row('META','META',{title:'B'})+
  head('SCH','s')+row('META','META',{title:'S',board:'b'})+
  head('SCH_PAGE','p')+row('META','META',{title:'P',schematic:'s'})+
  row('COMPONENT','c',{partId:'part',...controls})+attr('d','c','Device',device)+attr('s','c','Symbol',symbol)+attr('f','c','Footprint',footprint)+extra));
}

test('device declarations compare explicit references without claiming pin mapping or disabled swaps',()=>{
 const r=observeDevices(fixture()),c=r.components[0];
 assert.equal(c.library_comparisons.symbol.state,'equal-source-claims');
 assert.equal(c.library_comparisons.footprint.state,'equal-source-claims');
 assert.equal(c.library_comparisons.symbol.library.source.field,'/attributes/Symbol');
 assert.equal(c.number_observations[0].number,'01');assert.equal(c.number_observations[0].state,'equal-number-declarations');
 assert.equal(c.number_observations[0].electrical_mapping,'not-proven');
 assert.ok(c.instance_controls.every(v=>v.state==='absent-in-source'&&v.value===null));
 assert.equal(r.summary.host_verification,'not-run');
});

test('empty, null, missing and conflicting instance/library claims never inherit',()=>{
 for(const symbol of ['',null,'different']){
  const c=observeDevices(fixture({symbol})).components[0];
  assert.equal(c.library_comparisons.symbol.state,symbol==='different'?'different-source-claims':'unknown');
  assert.equal(c.library_comparisons.symbol.inheritance,'not-applied');
  assert.equal(c.number_observations.some(v=>v.state==='equal-number-declarations'),false);
 }
 for(const meta of [{},{attributes:null},{attributes:{Symbol:null}},{attributes:{Symbol:''}}]){
  const c=observeDevices(fixture({meta})).components[0];assert.equal(c.library_comparisons.symbol.state,'unknown');
 }
 const missing=observeDevices(fixture({device:'missing'})).components[0];assert.equal(missing.attribute_state,'missing');
});

test('instance controls preserve false, null and objects as source data without enabling a mapping',()=>{
 const c=observeDevices(fixture({controls:{pinSwap:false,pinSwapInfo:null,pinMap:{'01':'2'}}})).components[0];
 assert.deepEqual(c.instance_controls.map(v=>v.value),[false,null,{'01':'2'}]);
 assert.ok(c.instance_controls.every(v=>v.state==='reported-uninterpreted'&&v.source.field==='/'+v.key));
 assert.equal(c.mapping_verification,'not-run');
});

test('ambiguous instance attribute and multiple DEVICE metadata never choose a winner',()=>{
 const c=observeDevices(fixture({extra:attr('other','c','Symbol','sym')})).components[0];
 assert.equal(c.library_comparisons.symbol.instance.state,'ambiguous');assert.equal(c.library_comparisons.symbol.state,'unknown');
 const p=fixture();const d=p.observation.documents.find(d=>d.doc_type==='DEVICE');
 d.atoms.push({...d.atoms[0],id:'second',line:999});
 const ambiguous=observeDevices(p).components[0];assert.equal(ambiguous.attribute_state,'ambiguous');assert.equal(ambiguous.library_comparisons.symbol.library.value,null);
});

test('duplicate pad numbers, missing numbers and other symbol parts stay unresolved',()=>{
 const p=fixture(),sym=p.observation.documents.find(d=>d.doc_type==='SYMBOL'),fp=p.observation.documents.find(d=>d.doc_type==='FOOTPRINT');
 fp.atoms.push({...fp.atoms[0],id:'duplicate',line:998});
 fp.atoms.push({...fp.atoms[0],id:'unknown',line:999,data:{num:null}});
 const r=observeDevices(p),c=r.components[0];
 assert.equal(c.number_observations[0].state,'ambiguous-number');assert.equal(c.unresolved_footprint_pads.length,1);
 assert.equal(r.summary.equal_number_declarations,0);
 sym.atoms.find(a=>a.type==='PIN').data.partId='missing';
 const orphan=observeDevices(p).components[0];assert.equal(orphan.orphan_pins.length,1);
 assert.equal(orphan.number_observations[0].state,'ambiguous-number');
});

test('one-sided duplicate numbers remain ambiguous even with no opposite library',()=>{
 const pads=fixture({symbol:null});
 const fp=pads.observation.documents.find(d=>d.doc_type==='FOOTPRINT');
 fp.atoms.push({...fp.atoms[0],id:'second-pad',line:998});
 const pc=observeDevices(pads).components[0];
 assert.equal(pc.number_observations[0].state,'ambiguous-number');
 assert.equal(pc.number_observations[0].pins.length,0);
 assert.equal(pc.number_observations[0].pads.length,2);
 const pins=fixture({footprint:null});
 const sym=pins.observation.documents.find(d=>d.doc_type==='SYMBOL');
 const pin=sym.atoms.find(a=>a.type==='PIN');
 const number=sym.atoms.find(a=>a.type==='ATTR'&&a.data.key==='Pin Number');
 sym.atoms.push({...pin,id:'second-pin',line:997});
 sym.atoms.push({...number,id:'second-number',line:998,data:{...number.data,parentId:'second-pin'}});
 const sc=observeDevices(pins).components[0];
 assert.equal(sc.number_observations[0].state,'ambiguous-number');
 assert.equal(sc.number_observations[0].pins.length,2);
 assert.equal(sc.number_observations[0].pads.length,0);
 assert.equal(sc.number_observations[0].electrical_mapping,'not-proven');
});
