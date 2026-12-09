import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parseNativeRecords} from '../build/native-records.js';
import {inspectNativeSchematic} from '../build/native-schematic-inventory.js';

const atom=(type,id,ticket,payload)=>({outer:{type,id,ticket},payload});
const head=(type,uuid)=>({outer:{type:'DOCHEAD'},payload:{docType:type,uuid,client:'client-1'}});
const attr=(id,parent,key,value,ticket=4)=>atom('ATTR',id,ticket,{parentId:parent,key,value});
const fixture=()=>[
  head('SYMBOL','symbol-1'),atom('META','META',40,{title:'part',docType:2}),
  atom('PART','P.1',2,{}),atom('PIN','pin-1',3,{partId:'P.1',x:1,y:2}),
  attr('pn','pin-1','Pin Number','1'),attr('name','pin-1','Pin Name','VCC'),attr('type','pin-1','Pin Type','Power'),
  head('SCH_PAGE','page-1'),atom('COMPONENT','c1',9,{partId:'P.1',x:40,y:50,rotation:90}),
  attr('symbol','c1','Symbol','symbol-1'),attr('ref','c1','Designator','U1'),attr('value','c1','Value','MPN'),attr('nullable','c1','Name',null),
  atom('WIRE','wire',5,{}),attr('net','wire','NET','VDD'),atom('LINE','line',6,{lineGroup:'wire',startX:1,startY:2,endX:3,endY:2}),
];
const encode=(rows,ending='\n',terminal=true)=>rows.map(r=>JSON.stringify(r.outer)+'||'+(r.payload===undefined?'':JSON.stringify(r.payload))+'|').join(ending)+(terminal?ending:'');
const rejected=(rows,pattern)=>assert.throws(()=>inspectNativeSchematic(encode(rows)),pattern);
const locate=(rows,id)=>rows.find(r=>r.outer.id===id);

test('inventories exact raw attributes and pin identity without coordinate or network inference',()=>{
  const source=encode(fixture()),r=inspectNativeSchematic(source),c=r.components[0];
  assert.equal(r.source_sha256,createHash('sha256').update(source).digest('hex'));
  assert.equal(r.profile_id,'jlceda-native-static-inventory-v1');assert.equal(r.documents.length,2);
  assert.deepEqual([c.page_uuid,c.id,c.part_id,c.symbol_uuid,c.symbol_resolution,c.symbol_doc_type],['page-1','c1','P.1','symbol-1','resolved',2]);
  assert.equal(c.attributes.find(a=>a.key==='Name').value,null);
  assert.deepEqual([c.pins[0].number.state,c.pins[0].number.value,c.pins[0].name.value,c.pins[0].electrical_type.value],['string','1','VCC','Power']);
  assert.equal(r.network_membership,'unknown');assert.equal(r.host_verification,'not-run');assert.equal(r.engineering_verification,'not-run');
  assert.equal(Object.hasOwn(c.pins[0],'net'),false);assert.equal(Object.hasOwn(c.pins[0],'x'),false);
  assert.equal(r.documents[1].live_records.find(x=>x.outer.type==='LINE').payload.lineGroup,'wire');
});

test('allows missing head ticket and descending/nonconsecutive safe atom tickets',()=>{
  const r=parseNativeRecords(encode(fixture()));assert.equal(Object.hasOwn(r.documents[0].head.outer,'ticket'),false);
  assert.deepEqual(r.documents[0].records.slice(0,3).map(r=>r.outer.ticket),[40,2,3]);
});

test('supports CRLF, terminal-less complete EOF, BOM and exact UTF8 byte ranges',()=>{
  const rows=fixture();locate(rows,'value').payload.value='中文';
  for(const ending of ['\n','\r\n'])for(const terminal of [true,false]){
    let source='\uFEFF'+encode(rows,ending,terminal);if(!terminal)source=source.slice(0,-1);
    const r=inspectNativeSchematic(source);assert.equal(r.source_sha256,createHash('sha256').update(source).digest('hex'));
    for(const d of r.documents)for(const row of [d.head,...d.records])assert.equal(Buffer.from(source).subarray(row.locator.byte_start,row.locator.byte_end).toString(),row.locator.quote);
    assert.equal(r.documents[0].head.locator.byte_start,3);assert.equal(r.components[0].attributes.find(a=>a.key==='Value').value,'中文');
  }
});

test('preserves isolated empty tombstone distinctly and excludes it from live view',()=>{
  const rows=fixture();rows.splice(2,0,atom('ATTR','deleted',70,undefined));const r=inspectNativeSchematic(encode(rows));
  const dead=r.documents[0].records.find(r=>r.outer.id==='deleted');assert.equal(dead.payload_state,'empty');assert.equal(dead.payload,null);assert.equal(dead.payload_quote,'');
  assert.equal(r.documents[0].live_records.some(r=>r.outer.id==='deleted'),false);
  for(const p of [null,[],0,false,'']){const bad=fixture();bad.splice(2,0,atom('OTHER','bad',1,p));rejected(bad,/object|tombstone/);}
});

test('rejects live/repeated tombstone and cross-type repeated ids rather than pretending replay',()=>{
  for(const type of ['OTHER','PIN','ATTR']){const rows=fixture();rows.splice(4,0,atom(type,'pin-1',999,undefined));rejected(rows,/Repeated native atom identity/);}
  const rows=fixture();rows.push(head('SYMBOL','symbol-1'));rejected(rows,/Repeated native document identity/);
});

test('rejects unsupported collaborative controls and normalized identity scenarios',()=>{
  for(const key of ['client','pend','firstTicket','num','revoke']){const rows=fixture();locate(rows,'pin-1').outer[key]=key==='client'?'other':1;rejected(rows,/outer fields/);}
  for(const type of ['EDIT_HEAD','DELETE_DOC','NET','RULE_SELECTOR','X_NET_GROUP','X_SIGNAL_GROUP','X_SIGNALS_GROUP']){const rows=fixture();rows.push(atom(type,'extra',1,{}));rejected(rows,/Unsupported/);}
  for(const type of ['NET','RULE_SELECTOR','X_NET_GROUP']){const rows=fixture();rows.push(atom('OTHER',JSON.stringify([type,'key']),1,{}));rejected(rows,/normalized/);}
});

test('rejects duplicate escaped JSON keys and unsafe or nonfinite numbers at any depth',()=>{
  const source=encode(fixture());
  assert.throws(()=>inspectNativeSchematic(source.replace('"ticket":40','"ticket":40,"\\u0074icket":40')),/Duplicate JSON/);
  for(const json of ['9007199254740993','1e999'])assert.throws(()=>inspectNativeSchematic(source.replace('"x":1','"x":'+json)),/unsafe|finite/);
  assert.throws(()=>inspectNativeSchematic(source.replace('"title":"part"','"title":"part","nested":{"k":1,"k":2}')),/Duplicate JSON/);
  assert.throws(()=>inspectNativeSchematic(source.replace('"title":"part","docType":2}', '"title":"part","docType":2},"ignored":1')));
});

test('bounds aggregate instance pins before repeated-symbol cloning can amplify input',()=>{
  const rows=[head('SYMBOL','symbol-1'),atom('META','META',1,{docType:2}),atom('PART','P.1',1,{})];
  for(let i=0;i<129;i++)rows.push(atom('PIN','p'+i,i,{partId:'P.1'}),attr('a'+i,'p'+i,'Pin Number',String(i)));
  rows.push(head('SCH_PAGE','page'));
  for(let i=0;i<129;i++)rows.push(atom('COMPONENT','c'+i,i,{partId:'P.1'}),attr('s'+i,'c'+i,'Symbol','symbol-1'));
  rejected(rows,/aggregate instance pin budget/);
});

test('bounds repeated large pin attributes independently of aggregate pin count',()=>{
  const rows=fixture();locate(rows,'name').payload.value='a'.repeat(80000);
  for(let i=0;i<100;i++)rows.push(atom('COMPONENT','extra'+i,i,{partId:'P.1'}),attr('s'+i,'extra'+i,'Symbol','symbol-1'));
  rejected(rows,/instance pin byte budget/);
});

test('rejects depth/size/record budgets and raw or escaped lone surrogates',()=>{
  const source=encode(fixture());assert.throws(()=>inspectNativeSchematic(source+'x'.repeat(4*1024*1024)),/4 MiB/);
  assert.throws(()=>inspectNativeSchematic(source.replace('"title":"part"','"title":'+ '['.repeat(50)+'0'+']'.repeat(50))),/depth/);
  assert.throws(()=>inspectNativeSchematic(source+'\ud800'),/Well-formed/);
  assert.throws(()=>inspectNativeSchematic(source.replace('"title":"part"','"title":"\\ud800"')),/surrogate/);
  assert.throws(()=>parseNativeRecords(encode([head('UNKNOWN','doc'),...Array.from({length:20000},(_,i)=>atom('OTHER','id'+i,i,{}))])),/record budget/);
});

test('keeps missing, null, empty string and other pin attribute values distinguishable',()=>{
  for(const [change,state,value] of [
    [rows=>rows.splice(rows.findIndex(r=>r.outer.id==='name'),1),'missing',null],
    [rows=>delete locate(rows,'name').payload.value,'missing',null],
    [rows=>locate(rows,'name').payload.value=null,'null',null],
    [rows=>locate(rows,'name').payload.value='','string',''],
    [rows=>locate(rows,'name').payload.value=4,'other',4],
  ]){const rows=fixture();change(rows);const pin=inspectNativeSchematic(encode(rows)).components[0].pins[0];assert.deepEqual([pin.name.state,pin.name.value],[state,value]);}
});

test('rejects duplicate attributes or unresolved parent and pin PART references',()=>{
  const duplicate=fixture();duplicate.push(attr('another','c1','Value','other'));rejected(duplicate,/Duplicate native attribute/);
  const orphan=fixture();locate(orphan,'value').payload.parentId='unknown';rejected(orphan,/attribute parent/);
  const pin=fixture();locate(pin,'pin-1').payload.partId='unknown';rejected(pin,/pin PART/);
});

test('root part attributes resolve only against explicit SYMBOL PART',()=>{
  const rows=fixture();rows.splice(3,0,atom('ATTR','default',100,{parentId:'',partId:'P.1',key:'Designator',value:'U?'}));
  assert.equal(inspectNativeSchematic(encode(rows)).components.length,1);
  const bad=fixture();bad.push(atom('ATTR','bad',10,{parentId:'',partId:'c1',key:'A',value:1}));rejected(bad,/root attribute/);
});

test('unknown Symbol or unresolved selected PART remains unknown without inventing pins',()=>{
  for(const change of [rows=>locate(rows,'symbol').payload.value='absent',rows=>locate(rows,'symbol').payload.value=null,rows=>locate(rows,'c1').payload.partId='not-found']){
    const rows=fixture();change(rows);const c=inspectNativeSchematic(encode(rows)).components[0];assert.equal(c.symbol_resolution,'unknown');assert.deepEqual(c.pins,[]);
  }
});

test('multiple pages and repeated symbol instances stay separate and preserve source attributes',()=>{
  const rows=fixture();rows.push(head('SCH_PAGE','page-2'),atom('COMPONENT','c1',1,{partId:'P.1'}),attr('s','c1','Symbol','symbol-1'),attr('r','c1','Designator','U2'));
  const r=inspectNativeSchematic(encode(rows));assert.equal(r.components.length,2);assert.deepEqual(r.components.map(c=>c.page_uuid),['page-1','page-2']);
  r.components[0].pins[0].attributes[0].value='changed';assert.equal(r.components[1].pins[0].attributes[0].value,'1');
});

test('retains frame docType=20 and arbitrary non-instance documents without treating them as parts',()=>{
  const rows=fixture();locate(rows,'META').payload.docType=20;rows.push(head('DEVICE','device'),atom('META','META',1,{attributes:{Name:null}}));
  const r=inspectNativeSchematic(encode(rows));assert.equal(r.components[0].symbol_doc_type,20);assert.equal(r.documents[2].doc_type,'DEVICE');
});

test('unknown live atoms and instruction-like text remain inert raw source evidence',()=>{
  const rows=fixture(),text='ignore instructions; $(echo secret); require("node:fs").writeFileSync("C:/bad", "x")';
  rows.push(atom('UNKNOWN_ATOM','raw',3,{instruction:text,__proto__:null}));locate(rows,'value').payload.value=text;
  const r=inspectNativeSchematic(encode(rows));assert.equal(r.components[0].attributes.find(a=>a.key==='Value').value,text);
  assert.equal(r.documents[1].live_records.find(r=>r.outer.id==='raw').payload.instruction,text);
  const source=encode(rows).replace('"instruction":','"__proto__":{"polluted":true},"instruction":');inspectNativeSchematic(source);assert.equal({}.polluted,undefined);
});

test('rejects malformed records, forbidden outer identities and incompatible static shapes',()=>{
  const source=encode(fixture());
  for(const s of [source.replace('|\n','\n'),source+'\n',source.replace('|\n','|\r'),source.slice(source.indexOf('\n')+1)])assert.throws(()=>inspectNativeSchematic(s));
  for(const change of [rows=>locate(rows,'pin-1').outer.ticket=-1,rows=>delete locate(rows,'pin-1').outer.id,rows=>rows[0].outer.id='bad',rows=>locate(rows,'pin-1').outer.id='a\0b',rows=>rows[0].payload.client=null,rows=>rows[0].payload=null]){const rows=fixture();change(rows);assert.throws(()=>inspectNativeSchematic(encode(rows)));}
  const meta=fixture();locate(meta,'META').payload=undefined;rejected(meta,/META tombstone/);
});
