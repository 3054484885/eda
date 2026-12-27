import test from 'node:test';
import assert from 'node:assert/strict';
import {pageItems} from '../build/browser-pins.js';
import {compareSource} from '../build/browser-source.js';

const page='PrivatePage', dev='PrivateDevice', sym='PrivateSymbol', fp='PrivateFootprint';
const ref=uuid=>({library_uuid:'PrivateLibrary',uuid,name:'PrivateName'});
function unit(n){
  return {component:{primitive_id:'PrivatePart'+n,unique_id:'PrivateUID',designator:'U99',
    subpart_name:'PrivateUnit'+n,pins:[{primitive_id:'PrivatePin'+n,number:String(n),name:'',no_connected:null}]},
    bindings:{device:ref(dev),symbol:ref(sym),footprint:ref(fp)}};
}
const row=(type,id,body)=>JSON.stringify({type,id})+'||'+JSON.stringify(body)+'|';
const head=row('DOCHEAD',undefined,{docType:'SCH_PAGE',uuid:page});
const attr=(n,key,value,id=key.replace(' ','')+n)=>row('ATTR',id,{parentId:'PrivatePart'+n,key,value});
const identity=(n,attrs={})=>[
  row('COMPONENT','PrivatePart'+n,{partId:'PrivateUnit'+n,attrs}),
  attr(n,'Designator','U99'),attr(n,'Unique ID','PrivateUID')];
const complete=[head,...identity(1),attr(1,'Device',dev),attr(1,'Symbol',sym),attr(1,'Footprint',fp)];
const check=(lines,items=[unit(1)])=>compareSource(lines.join('\r\n'),page,pageItems(items));
const counts={match:0,mismatch:0,absent:0,empty:0,host_unknown:0};

test('empty geometry still reserves an ID and unsupported page records fail closed',()=>{
  const line='{"type":"LINE","id":"line1"}||';
  assert.equal(check([...complete,line]).fields.device.match,1);
  for(const extra of [[line,line+'|'],[line.replace('line1','PrivatePart1')],
    [row('ATTR_UPDATE','other',{parentId:'PrivatePart1',key:'Device',value:dev})]])
    assert.throws(()=>check([...complete,...extra]));
});

test('only direct ATTR values count, even for units sharing a UID and a designator',()=>{
  const second=unit(2);
  second.bindings.symbol=null;
  const result=check([head,...identity(1,{FootprintName:fp}),attr(1,'Device',dev),attr(1,'Symbol',sym),
    ...identity(2),attr(2,'Device',''),attr(2,'Symbol',sym),attr(2,'Footprint','PrivateWrong'),
    row('COMPONENT','PrivateExtra',{partId:'PrivateOther',attrs:{}}),
    attr(1,'Comment','Private||text|')],[second,unit(1)]);
  assert.equal(result.observed_units,2);
  assert.equal(result.source_components,3);
  assert.equal(result.unobserved_components,1);
  assert.deepEqual(result.fields,{
    device:{...counts,match:1,empty:1},symbol:{...counts,match:1,host_unknown:1},
    footprint:{...counts,absent:1,mismatch:1}});
  assert.deepEqual(result.issues,[
    {unit_index:1,component_line:2,attr_line:null,field:'footprint',state:'absent'},
    {unit_index:2,component_line:7,attr_line:10,field:'device',state:'empty'},
    {unit_index:2,component_line:7,attr_line:11,field:'symbol',state:'host_unknown'},
    {unit_index:2,component_line:7,attr_line:12,field:'footprint',state:'mismatch'}]);
  assert.doesNotMatch(JSON.stringify(result),/Private|U99/);
});

test('matching direct references are observed without carrying their names or IDs',()=>{
  const result=check(complete);
  for(const key of ['device','symbol','footprint'])assert.deepEqual(result.fields[key],{...counts,match:1});
  assert.deepEqual(result.issues,[]);
  assert.doesNotMatch(JSON.stringify(result),/Private|U99/);
});

test('limit issues to twelve without truncating counts',()=>{
  const items=Array.from({length:5},(_,i)=>unit(i+1));
  const result=check([head,...items.flatMap((_,i)=>identity(i+1))],items);
  assert.equal(result.issues.length,12);
  for(const key of ['device','symbol','footprint'])assert.deepEqual(result.fields[key],{...counts,absent:5});
});

test('reject missing, foreign or concatenated pages and unmatched instance identities',()=>{
  for(const lines of [complete.slice(1),[head.replace(page,'OtherPage'),...complete.slice(1)],
    [...complete,head],[...complete,head.replace(page,'OtherPage')], [head,...identity(2)],
    complete.filter((_,i)=>i!==2),complete.filter((_,i)=>i!==3)])
    assert.throws(()=>check(lines));
  for(const key of ['unique_id','designator','subpart_name']){
    const item=unit(1);
    item.component[key]+='Changed';
    assert.throws(()=>check(complete,[item]),key);
  }
});

test('reject duplicate IDs, duplicate ATTRs, conflicting inline identity and orphaned references',()=>{
  for(const lines of [[...complete,complete[1]], [...complete,attr(1,'Comment','test','Device1')],
    [...complete,attr(1,'Device',dev,'DifferentID')],[...complete,attr(2,'Symbol',sym)],
    [head,...identity(1,{Footprint:'PrivateWrong'}),...complete.slice(4)]])
    assert.throws(()=>check(lines));
});

test('reject escaped duplicate keys, malformed framing and empty identity records',()=>{
  for(const line of [complete[4].replace('"value":','"v\\u0061lue":"other","value":'),
    complete[4].replace('"type":','"type":"LINE","type":'),complete[4].slice(0,-1),
    complete[4].split('||')[0]+'|||',complete[4].split('||')[0]+'||'])
    assert.throws(()=>check([...complete.slice(0,4),line,...complete.slice(5)]));
});
