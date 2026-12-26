import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {compareCatalogPads,compareCatalogModulePads} from '../build/catalog-pad-comparison.js';

const header=['DOCTYPE','FOOTPRINT','1.3'];
const row=['PAD','p',0,'',1,'1',2,0,0,null,['RECT',3,4,0],[],0,0,0,1,0,2,2,-1,-1,0];
const source=Buffer.from('{"type":"DOCHEAD","ticket":1}||{"docType":"FOOTPRINT","uuid":"fp","client":"c"}|\n'+
  '{"type":"PAD","id":"a","ticket":2}||'+JSON.stringify({num:'1',layerId:1,centerX:2,centerY:0,padAngle:0,hole:null,
    defaultPad:{padType:'RECT',width:3,height:4,radius:0},topSolderExpansion:2,bottomSolderExpansion:2,
    topPasteExpansion:-1,bottomPasteExpansion:-1})+'|');
const compare=(...rows)=>compareCatalogPads(source,'fp',Buffer.from([header,[],...rows].map(x=>JSON.stringify(x)).join('\n')));
test('matching declarations retain line references and grant no authority',()=>{
  const result=compare(row);
  assert.equal(result.state,'matched-declarations');
  assert.equal(result.pads[0].target.line,3);
  assert.equal(result.write_authorized,false);
  assert.equal(result.pin_pad_verified,false);
});
test('missing radius stays unknown while a changed center is reported',()=>{
  const other=structuredClone(row);
  other[10].pop();
  assert.equal(compare(other).state,'incomplete');
  other[6]=-2;
  const result=compare(other);
  assert.equal(result.state,'different');
  assert.deepEqual(result.pads[0].comparison.filter(x=>x.state!=='equal').map(x=>[x.field,x.state]),
    [['centerX','different'],['radius','unknown']]);
});
test('reject duplicate identities, unsupported layouts and empty inventories',()=>{
  assert.throws(()=>compare(row,[row[0],'q',...row.slice(2)]),/duplicate pad number/);
  assert.throws(()=>compare(row,row),/duplicate catalog pad/);
  assert.throws(()=>compare(row.slice(0,-1)),/Unsupported/);
  assert.throws(()=>compare(),/Empty/);
  assert.throws(()=>compare(row,header),/Ambiguous/);
});
test('extra pads cannot pass as a complete inventory',()=>{
  const other=structuredClone(row);
  other[1]='q';other[5]='2';
  const result=compare(row,other);
  assert.equal(result.state,'incomplete');
  assert.equal(result.pads[1].source,null);
});

test('null expansion declarations preserve raw values and do not assume effective zero',()=>{
  const other=structuredClone(row);
  other[17]=null;
  const unknownSource=Buffer.from(source.toString().replace('"topSolderExpansion":2','"topSolderExpansion":null'));
  const result=compareCatalogPads(unknownSource,'fp',Buffer.from([header,other].map(x=>JSON.stringify(x)).join('\n')));
  assert.equal(result.state,'incomplete');
  assert.deepEqual(result.pads[0].comparison.find(x=>x.field==='topSolderExpansion'),
    {field:'topSolderExpansion',source:null,target:null,state:'unknown'});
});

function moduleFixture({net='VDD',pinName='VCC',symbol='s',catalogRow=row}={}) {
  const atom=(type,id,data)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
  const head=(docType,uuid)=>atom('DOCHEAD',null,{docType,uuid,client:'fixture'});
  const attr=(id,parentId,key,value)=>atom('ATTR',id,{parentId,key,value});
  const part={Supplier:'LCSC','Supplier Part':'C100','Manufacturer Part':'X01'};
  const props={...part,'Unique ID':'u',Designator:'R1',Device:'d',Footprint:'fp',Symbol:'s'};
  const bytes=Buffer.from([header,catalogRow].map(x=>JSON.stringify(x)).join('\n'));
  const candidate={device_uuid:'d2',footprint:{uuid:'fp2',sha256:createHash('sha256').update(bytes).digest('hex'),bytes},
    attributes:Object.entries({...part,Symbol:'s2',Footprint:'fp2'}).map(([key,value])=>({device_uuid:'d2',key,value}))};
  const bundle=Buffer.from(source.toString()+'\n'+
    head('BOARD','b')+atom('META','m',{title:'Board'})+
    head('SCH','sch')+atom('META','m',{title:'Main',board:'b'})+
    head('DEVICE','d')+atom('META','m',{attributes:{...part,Symbol:symbol,Footprint:'fp'}})+
    head('SYMBOL','s')+atom('PART','unit',{})+atom('PIN','pin',{partId:'unit'})+
    attr('n','pin','Pin Number','1')+attr('name','pin','Pin Name','VCC')+
    head('SCH_PAGE','page')+atom('META','m',{title:'Page',schematic:'sch'})+
    atom('COMPONENT','sch-r',{partId:'unit',attrs:props})+
    head('PCB','pcb')+atom('META','m',{title:'PCB',board:'b',parent:''})+
    atom('COMPONENT','pcb-r',{attrs:props})+atom('PAD_NET',JSON.stringify(['PAD_NET','pcb-r','1','a']),{padNet:net}));
  const enet=Buffer.from(JSON.stringify({version:'2.0.0',components:{u:{props,
    pinInfoMap:{'1':{name:pinName,number:'1',net:'VDD'}}}},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
  return {candidate,run:(candidates=[candidate])=>compareCatalogModulePads('fixture.epru',bundle,enet,'b','u',candidates)};
}

test('module comparison binds source SCH, ENET, PCB and catalog pad without authorizing remap',()=>{
  const r=moduleFixture().run();
  assert.equal(r.state,'matched-declarations');
  assert.deepEqual([r.source.device_uuid,r.catalog.device_uuid,r.source.footprint_uuid,r.catalog.footprint_uuid],['d','d2','fp','fp2']);
  const [link]=r.rows;
  assert.deepEqual([link.sourcePin.atom_id,link.exportPin.pointer,link.sourcePad.atom_id,link.net,link.catalogPad.id],
    ['pin','/components/u/pinInfoMap/1','a','VDD','p']);
  assert.equal(link.declaration.document_uuid,'pcb');
  for (const key of ['revision_verified','library_identity_verified','pin_pad_verified','engineering_verified','write_authorized'])
    assert.equal(r[key],false);
});

test('catalog match cannot hide changed nets, pin names, device associations or unknown geometry',()=>{
  for(const opts of [{net:'GND'},{net:''},{pinName:'GND'}])
    assert.throws(()=>moduleFixture(opts).run(),/conflicting pin/);
  assert.throws(()=>moduleFixture({symbol:'wrong'}).run(),/properties disagree/);
  const catalogRow=structuredClone(row);
  catalogRow[10].pop();
  assert.equal(moduleFixture({catalogRow}).run().state,'incomplete');
  catalogRow[6]=22;
  assert.equal(moduleFixture({catalogRow}).run().state,'different');
});

test('catalog remap rejects absent or duplicate candidates, altered bytes and mixed associations',()=>{
  const {run,candidate}=moduleFixture();
  assert.throws(()=>run([]),/One catalog/);
  assert.throws(()=>run([candidate,candidate]),/One catalog/);
  for (const change of [
    c=>c.footprint.bytes[0]++,
    c=>c.footprint.uuid='wrong',
    c=>c.attributes[0].device_uuid='wrong',
    c=>c.attributes.push(c.attributes[1]),
    c=>c.attributes.find(a=>a.key==='Manufacturer Part').value='X02',
  ]) {
    const fixture=moduleFixture();
    change(fixture.candidate);
    assert.throws(()=>fixture.run(),/mismatch|ambiguous|disagree/);
  }
});
