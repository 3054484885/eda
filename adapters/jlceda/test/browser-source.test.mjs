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

const doc=(docType,uuid)=>row('DOCHEAD',undefined,{docType,uuid});
const meta=(Footprint=fp,Symbol=sym)=>row('META','META',{attributes:{Symbol,Footprint}});
const part=n=>row('PART','PrivateUnit'+n,{});
const globalKey='Global Net Name';
const flagSymbol=(uuid,docType)=>[doc('SYMBOL',uuid),part(2),row('META','META',{docType})];
const extra=(n,attrs={})=>row('COMPONENT','PrivatePart'+n,{partId:'PrivateUnit2',attrs});
const globalAttr=(n,value)=>attr(n,globalKey,value,'Global'+n);

test('classify only unobserved components with an explicit symbol and its own PART and numeric type',()=>{
  const types=[18,20,2,17,19,21,22,'18',99,undefined];
  const rows=types.flatMap((t,i)=>flagSymbol(sym+i,t));
  const result=check([...rows,doc('SYMBOL',sym),part(1),row('META','META',{docType:18}),
    doc('DEVICE',dev),meta(fp,sym+'0'),...complete,
    ...types.flatMap((_,i)=>[extra(i+2),attr(i+2,'Symbol',sym+i),globalAttr(i+2,'PrivateNet')]),
    extra(12),attr(12,'Symbol',sym),extra(13),attr(13,'Device',dev)]);
  const {net_flags,sheet_symbols,other_symbols,unresolved,global_name}=result.unobserved;
  assert.deepEqual([result.unobserved_components,net_flags,sheet_symbols,other_symbols,unresolved],[12,1,1,5,5]);
  assert.equal(global_name.text,1);
  assert.doesNotMatch(JSON.stringify(result),/Private|U99/);
});

test('explicit net flag text is compared independently with Name and a symbol-bound device declaration',()=>{
  const net='PrivateNet',other='PrivateOther';
  const device=(uuid,Symbol)=>[doc('DEVICE',uuid),row('META','META',{attributes:{Symbol,[globalKey]:net}})];
  const values=[undefined,null,'',42,net,net.toLowerCase(),net];
  const result=check([...flagSymbol(sym,18),...device(dev,sym),...device(other,'PrivateForeign'),...complete,
    ...values.flatMap((v,i)=>{
      const n=i+2;
      return [extra(n),attr(n,'Symbol',sym),attr(n,'Device',i===6?other:dev),attr(n,'Name',i===4?other:net),
        ...(v===undefined?[]:[globalAttr(n,v)])];
    })]);
  assert.deepEqual(result.unobserved.global_name,{absent:1,null_value:1,empty:1,text:3,invalid:1});
  assert.deepEqual(result.unobserved.direct_vs_device,{match:1,mismatch:1,unknown:5});
  assert.deepEqual(result.unobserved.direct_vs_name,{match:1,mismatch:2,unknown:4});
  assert.doesNotMatch(JSON.stringify(result),/Private|U99/i);
});

test('bound net flag examples, preserve exact emitted names and keep all conflict counts',()=>{
  const lines=[...flagSymbol(sym,18),doc('DEVICE',dev),
    row('META','META',{attributes:{Symbol:sym,[globalKey]:'PrivateVCC'}}),...complete,
    ...Array.from({length:14},(_,i)=>[extra(i+2),attr(i+2,'Symbol',sym),attr(i+2,'Device',dev),
      attr(i+2,'Name','Private3V3'),globalAttr(i+2,'Private3V3')]).flat()];
  const r=compareSource(lines.join('\n'),page,[unit(1)],undefined,false,true,new Set(['Private3V3','privatevcc']));
  const {sample,conflicts,truncated}=r.unobserved;
  assert.deepEqual([sample.length,conflicts,truncated],[12,14,true]);
  assert.deepEqual(sample[0].in_emitted_nets,{global:true,name:true,device:false});
  assert.deepEqual(sample.map(f=>f.component_line),Array.from({length:12},(_,i)=>13+5*i));
  assert.doesNotMatch(JSON.stringify(r),/private|U99/i);
});

test('missing global name stays absent when Name disagrees with device',()=>{
  const lines=[...flagSymbol(sym,18),doc('DEVICE',dev),
    row('META','META',{attributes:{Symbol:sym,[globalKey]:'PrivateVCC'}}),...complete,
    extra(2),attr(2,'Symbol',sym),attr(2,'Device',dev),attr(2,'Name','Private3V3')];
  const r=check(lines).unobserved;
  assert.deepEqual([r.conflicts,r.global_name.absent,r.name_vs_device.mismatch,r.direct_vs_device.unknown],[1,1,1,1]);
  assert.deepEqual([r.sample[0].global_line,r.sample[0].in_emitted_nets.global],[null,null]);
  assert.doesNotMatch(JSON.stringify(r),/private/i);
});

test('duplicate or competing inline net flag attributes cannot select a winner',()=>{
  for(const key of [globalKey,'Name']){
    const base=[...flagSymbol(sym,18),...complete,attr(2,'Symbol',sym),attr(2,key,'PrivateNet','First')];
    assert.equal(check([...base,extra(2)]).unobserved.net_flags,1);
    assert.throws(()=>check([...base,extra(2),attr(2,key,'PrivateNet','Second')]));
    assert.throws(()=>check([...base,extra(2,{[key]:'PrivateOther'})]));
  }
});

const declared={declared_match:0,declared_mismatch:0,unresolved:0,host_unknown:0,
  direct_conflict:0,missing_direct_match:0};

test('a shared template can conflict with fourteen direct footprints that all match the host',()=>{
  const items=Array.from({length:14},(_,i)=>unit(i+1));
  const other='PrivateTemplate';
  const result=check([doc('SYMBOL',sym),...items.map((_,i)=>part(i+1)),doc('FOOTPRINT',other),
    doc('DEVICE',dev),meta(other),head,...items.flatMap((_,i)=>[
      ...identity(i+1),attr(i+1,'Device',dev),attr(i+1,'Footprint',fp)])],items);
  assert.deepEqual(result.fields.footprint,{...counts,match:14});
  assert.deepEqual(result.fields.symbol,{...counts,absent:14});
  assert.deepEqual(result.declarations.footprint,{...declared,declared_mismatch:14,direct_conflict:14});
  assert.deepEqual(result.declarations.symbol,{...declared,declared_match:14,missing_direct_match:14});
  assert.doesNotMatch(JSON.stringify(result),/Private|U99/);
});

test('preserve empty direct values, absent values and unreported host bindings separately',()=>{
  const second=unit(2);
  second.bindings.symbol=null;
  const result=check([doc('DEVICE',dev),meta(),doc('FOOTPRINT',fp),doc('SYMBOL',sym),part(1),part(2),
    head,...identity(1),attr(1,'Device',dev),attr(1,'Footprint',''),
    ...identity(2),attr(2,'Device',dev),...identity(3),attr(3,'Device','')],[unit(1),second,unit(3)]);
  assert.deepEqual(result.fields.footprint,{...counts,empty:1,absent:2});
  assert.deepEqual(result.declarations.footprint,{...declared,declared_match:2,missing_direct_match:1,unresolved:1});
  assert.deepEqual(result.declarations.symbol,{...declared,declared_match:1,missing_direct_match:1,
    host_unknown:1,unresolved:1});
});

test('do not borrow a PART or META from an unrelated document or resolve an absent template',()=>{
  const lines=[doc('DEVICE',dev),meta(),doc('SYMBOL',sym),part(2),doc('SYMBOL','PrivateOther'),part(1)];
  const result=check([...lines,...complete]);
  for(const key of ['symbol','footprint'])assert.deepEqual(result.declarations[key],{...declared,unresolved:1});
  const foreign=check([doc('DEVICE','PrivateOther'),meta(),doc('DEVICE',dev),meta('',''),
    doc('SYMBOL',sym),part(1),doc('FOOTPRINT',fp),...complete]);
  for(const key of ['symbol','footprint'])assert.equal(foreign.declarations[key].unresolved,1);
});

test('different IDs conflict even when the declared target is missing, unknown is not agreement',()=>{
  const lines=[doc('DEVICE',dev),meta('OtherFootprint',''),...complete];
  const result=compareSource(lines.join('\n'),page,[unit(1)],undefined,true);
  assert.deepEqual(result.declarations.footprint,{...declared,unresolved:1,direct_conflict:1});
  assert.equal(result.locators[0].footprint.direct_conflict,true);
  assert.equal(result.locators[0].symbol.direct_conflict,null);
});

test('reject ambiguous document, device META and symbol PART identities and wrong target types',()=>{
  const device=doc('DEVICE',dev),symbol=doc('SYMBOL',sym),footprint=doc('FOOTPRINT',fp);
  for(const prefix of [[device,meta(),symbol,part(1),footprint,footprint],
    [device,meta(),meta(),symbol,part(1),footprint],[device,meta(),symbol,part(1),part(1),footprint],
    [device,meta(sym),symbol,part(1),footprint],[device,meta(fp,fp),symbol,part(1),footprint]])
    assert.throws(()=>check([...prefix,...complete]));
});
