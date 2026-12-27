import test from 'node:test';
import assert from 'node:assert/strict';
import {observeProjectReadOnly} from '../build/source-project.js';
import {pageSymbolKinds,labelContacts} from '../build/source-labels.js';

const [boardA,boardB,schA,schB,a,b,symbol,device]=[...'abcdef01'].map(c=>c.repeat(16));
const head=(docType,uuid)=>[{type:'DOCHEAD'},{docType,uuid,client:'test'}];
const row=(type,id,data)=>[{type,id,ticket:1},data];
const meta=(docType,id='META')=>row('META',id,{docType});
const attr=(key,value,id=key)=>row('ATTR',id,{parentId:'c',key,value,valueVisible:false});
const bytes=rows=>Buffer.from(rows.map(([h,v])=>JSON.stringify(h)+'||'+JSON.stringify(v)+'|\n').join(''));
const globalKey='Global Net Name';
const deviceMeta=(Symbol=symbol,id='META')=>row('META',id,{attributes:{Symbol,[globalKey]:'VCC'}});
function page(uuid,schematic,{types=[meta(18)],refs=[attr('Symbol',symbol)],devices=[deviceMeta()],partId='A'}={}){
  return bytes([head('DEVICE',device),...devices,head('SYMBOL',symbol),...types,
    row('PART','A',{}),row('PART','B',{}),row('PIN','p',{partId:'A',display:false}),
    row('PIN','q',{partId:'B',display:true}),row('ATTR','name',{key:'Pin Name',parentId:'q',value:'P',valueVisible:false}),
    head('SCH_PAGE',uuid),row('META','META',{title:'P',schematic}),row('COMPONENT','c',{partId}),
    ...refs,attr('Device',device),attr(globalKey,'3V3'),attr('Name','3V3')]);
}
function fixture(first,second){
  const profile={boards:{},schematics:{},sheets:{},pcbs:{},panels:{}},files=new Map();
  for(const [name,board,sch,uuid,opts] of [['S',boardA,schA,a,first],['T',boardB,schB,b,second]]){
    profile.boards[board]={uuid:board,title:name};
    profile.schematics[sch]={uuid:sch,name,board};
    profile.sheets[uuid]={uuid,title:'P',schematic_uuid:sch};
    files.set('sch/'+name+'/'+name+'.ecfg',bytes([head('SCH',sch),row('META','META',{board,title:name})]));
    files.set('sch/'+name+'/P.esch2',page(uuid,sch,opts));
  }
  files.set('sample.eprj3',Buffer.from(JSON.stringify({format:'folder',profile})));
  return observeProjectReadOnly('sample.eprj3',files);
}
const component=opts=>pageSymbolKinds(fixture(opts)).find(p=>p.uuid===a).components[0];

test('identically named pages and local symbols retain board, part and actual PIN display',()=>{
  const project=fixture({}, {types:[meta(17)],partId:'B'}),pages=pageSymbolKinds(project);
  assert.equal(pages.length,2);
  for(const [uuid,board,kind,pin,line,display] of [[a,boardA,18,'p',7,false],[b,boardB,17,'q',8,true]]){
    const p=pages.find(p=>p.uuid===uuid),binding=project.bindings.find(r=>r.uuid===uuid);
    assert.deepEqual([p.board,p.path,p.sha256],[board,binding.path,binding.observation.source.sha256]);
    const [c]=p.components;
    assert.deepEqual([c.id,c.line,c.kind,c.basis],['c',12,kind,'direct']);
    assert.deepEqual(c.pins.map(r=>[r.id,r.line,r.display]),[[pin,line,display]]);
  }
});

test('symbol classification requires a unique numeric META of a supported kind and the specified part',()=>{
  for(const kind of [2,17,18,19,20,21,22])assert.equal(component({types:[meta(kind)]}).kind,kind);
  for(const types of [[],[meta('18')],[meta(23)],[meta(18),meta(18,'copy')]])
    assert.equal(component({types}).kind,null);
  assert.equal(component({partId:'missing'}).kind,null);
});

test('device fallback requires a missing direct symbol and a unique same-file declaration',()=>{
  const c=component({refs:[]});
  assert.deepEqual([c.kind,c.basis],[18,'device-candidate']);
  for(const refs of [[attr('Symbol','')],[attr('Symbol',' ')],[attr('Symbol',symbol),attr('Symbol',symbol,'copy')]]){
    const r=component({refs});
    assert.equal(r.kind,null);
    assert.equal(r.basis,null);
  }
  for(const devices of [[],[deviceMeta(),deviceMeta(symbol,'copy')]]){
    assert.equal(component({refs:[],devices}).kind,null);
    assert.equal(component({devices}).device_global,null);
  }
});

test('explicit instance values stay separate from matching and unrelated device declarations',()=>{
  const c=component({});
  assert.deepEqual([c.global.state,c.global.value,c.name.value],['explicit','3V3','3V3']);
  assert.deepEqual([c.device_global.value,c.device_global.line],['VCC',2]);
  assert.equal(component({devices:[deviceMeta('9'.repeat(16))]}).device_global,null);
});

function geometry(){
  const pages=pageSymbolKinds(fixture()),page=pages.find(p=>p.uuid===a);
  const {uuid,board,path,sha256}=page;
  const wires=['one','two'].map((id,i)=>({id,line:30+i,name:'3V3',lines:[{id:'L'+id,line:40+i}]}));
  const report={pages:[{uuid,board,path,sha256,wires}],active_page:a};
  const loc=(atom_id,line)=>({document_uuid:uuid,document_type:'SCH_PAGE',path,sha256,atom_id,line});
  const hit=w=>({group:w.id,source:loc(w.id,w.line),hits:[{geometry_id:w.lines[0].id,source:loc(w.lines[0].id,w.lines[0].line)}]});
  const pins=[['flag',18],['port',19],['R1',2],['R2',2]].map(([id,kind],i)=>{
    const base=page.components[0],line=20+i;
    const c={...base,id,kind,line,symbol:id+'-lib'};
    page.components.push(c);
    return {id:JSON.stringify([id,'p']),component_source:loc(id,line),
      pin_source:{...loc('p',7),document_uuid:c.symbol,document_type:'SYMBOL'},
      exported:i<2?null:{net:i===2?'3V3':'VCC',pointer:'/pins/'+i},contacts:[hit(wires[i%2])]};
  });
  page.components.shift();
  return {pages,report,pins,run:()=>labelContacts(pages,report,pins,[])};
}

test('same name on separate wires cannot borrow endpoints, device names or port ownership',()=>{
  const {pins,run}=geometry();
  const [a,b]=run().label_wires.map(w=>w.labels[0]);
  assert.deepEqual([a.kind,a.wire.global,a.wire.device_global],[18,'equal','different']);
  assert.deepEqual(a.endpoints.map(p=>[p.id,p.wire]),[[pins[2].id,'equal']]);
  assert.deepEqual([b.kind,b.endpoints[0].id,b.endpoints[0].wire],[19,pins[3].id,'different']);
  pins[2].exported=null;
  assert.equal(run().label_wires[0].labels[0].endpoints[0].wire,'unknown');
});

test('multi-wire contacts stay ambiguous and missing or stale trace rows fail closed',()=>{
  const {pins,run}=geometry();
  pins[0].contacts.push(pins[1].contacts[0]);
  const [a,b]=run().label_wires;
  assert.equal(a.labels[0].wire.global,'unknown');
  assert.deepEqual(b.labels.map(r=>r.endpoints[0].wire),['unknown','different']);
  for(const edit of [p=>p.pin_source.line++,p=>p.pin_source.document_uuid='other',p=>p.component_source.line++,
    p=>p.contacts[0].hits[0].source.line++]) {
    const g=geometry();
    edit(g.pins[0]);
    assert.throws(g.run,/mismatch/);
  }
  pins.pop();
  assert.throws(run,/census/);
});
