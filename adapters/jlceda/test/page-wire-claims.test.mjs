import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {observeProjectReadOnly} from '../build/source-project.js';
import {observePageWireClaims,compareUnnamedWires} from '../build/page-wire-claims.js';

const [projectId,board,sch,a,b]=[...'abcde'].map(c=>c.repeat(16));
const head=(docType,uuid)=>[{type:'DOCHEAD'},{docType,uuid,client:'test'}];
const row=(type,id,data)=>[{type,id,ticket:1},data];
const wire=id=>row('WIRE',id,{});
const net=(id,parentId,value,valueVisible)=>row('ATTR',id,{parentId,key:'NET',value,valueVisible});
const bytes=rows=>Buffer.from(rows.map(([h,v])=>JSON.stringify(h)+'||'+JSON.stringify(v)+'|\n').join(''));

function fixture(first,second=[]){
  const profile={boards:{[board]:{uuid:board,title:'A'}},schematics:{[sch]:{uuid:sch,name:'S',board}},
    sheets:{[a]:{uuid:a,title:'P',schematic_uuid:sch},[b]:{uuid:b,title:'Q',schematic_uuid:sch}},pcbs:{},panels:{}};
  const page=(uuid,title,rows)=>bytes([head('SCH_PAGE',uuid),row('META','META',{title,schematic:sch}),...rows]);
  const files=new Map([['sample.eprj3',Buffer.from(JSON.stringify({format:'folder',profile}))],
    ['sch/S/S.ecfg',bytes([head('SCH',sch),row('META','META',{board,title:'S'})])],
    ['sch/S/P.esch2',page(a,'P',first)],['sch/S/Q.esch2',page(b,'Q',second)]]);
  const pinInfoMap=Object.fromEntries(['GND','GND',' GND ','$1N2258',''].map((net,i)=>
    [String(i+1),{number:String(i+1),name:'P'+i,net}]));
  const raw=Buffer.from(JSON.stringify({version:'2.0.0',projectId,designRule:{},differentialPair:{},netClass:{},
    equalLengthNetGroup:{},components:{x:{props:{'Unique ID':'x'},pinInfoMap}}}));
  const project=observeProjectReadOnly('sample.eprj3',files,{project_uuid:projectId,enet:{path:'reader/project-netlist.enet',bytes:raw}});
  return {project,raw,files};
}
const run=({project,raw})=>observePageWireClaims(project,raw,projectId,a);

test('wire text visibility and duplicate names preserve page-local groups without claiming net coverage',()=>{
  const input=fixture([wire('w'),net('n','w','GND',false),wire('v'),net('m','v','GND',true)],
    [net('n','w','GND',true),wire('w'),wire('v'),net('m','v',' GND ',false)]);
  const out=run(input),p=out.pages.find(x=>x.uuid===a);
  assert.equal(p.board,board);
  assert.equal(p.path,'sch/S/P.esch2');
  assert.equal(p.sha256,createHash('sha256').update(input.files.get(p.path)).digest('hex'));
  const w=p.wires.find(x=>x.id==='w'),[claim]=w.claims;
  assert.deepEqual([w.line,w.state,w.name,w.exported],[3,'named','GND',true]);
  assert.deepEqual([claim.id,claim.line,claim.value,claim.visibility],['n',4,'GND','hidden']);
  const {wires,claims,visible,hidden,export_nets}=out.summary;
  assert.deepEqual([wires,claims,visible,hidden,export_nets],[4,4,2,2,3]);
  const gnd=out.nets.find(n=>n.name==='GND');
  assert.equal(gnd.pins,2);
  assert.deepEqual([...gnd.declared_pages].sort(),[a,b]);
  assert.deepEqual(out.nets.find(n=>n.name===' GND ').declared_pages,[b]);
  assert.deepEqual([out.hidden_nets,out.hierarchical_blocks,out.engineering_verified,out.engineering_gate],
    ['unknown','unknown',false,'blocked']);
});

test('an export suffix, a foreign parent and a non-NET label cannot name a wire',()=>{
  const out=run(fixture([wire('e2258'),row('ATTR','label',{parentId:'e2258',key:'Name',value:'$1N2258'})],
    [net('orphan','e2258','$1N2258',true),wire('v'),net('m','v','gnd',false)]));
  const [w]=out.pages.find(p=>p.uuid===a).wires,q=out.pages.find(p=>p.uuid===b);
  assert.deepEqual([w.state,w.name,w.exported,w.claims],['missing',null,null,[]]);
  assert.deepEqual(q.orphan_claims.map(x=>x.id),['orphan']);
  assert.equal(q.wires[0].exported,false);
  assert.deepEqual(out.nets.find(n=>n.name==='$1N2258').declared_pages,[]);
  assert.deepEqual([out.summary.missing,out.summary.export_without_wire],[1,3]);
});

test('competing, empty and malformed claims never promote a wire or coerce visibility',()=>{
  const out=run(fixture([wire('w'),net('one','w','GND'),net('two','w','GND',null),
    wire('v'),net('empty','v','',false),wire('t'),net('bad','t',17,'false'),
    wire('x'),net('x1','x','GND',true),net('x2','x',' GND ',false)]));
  const byId=new Map(out.pages.find(p=>p.uuid===a).wires.map(w=>[w.id,w]));
  for(const [id,state] of [['w','multiple'],['v','empty'],['t','invalid'],['x','multiple']]){
    const w=byId.get(id);
    assert.deepEqual([w.state,w.name,w.exported],[state,null,null]);
  }
  assert.deepEqual(byId.get('w').claims.map(c=>c.visibility),['unspecified','unspecified']);
  assert.equal(byId.get('t').claims[0].visibility,'invalid');
  assert.deepEqual([out.summary.missing,out.summary.export_without_wire],[0,3]);
});

test('wire comparison refuses a different export, a nonpage or a missing sibling binding',()=>{
  const input=fixture([]),{project,raw}=input;
  assert.throws(()=>run({...input,raw:Buffer.from(raw.toString().replace('GND','VCC'))}));
  assert.throws(()=>observePageWireClaims(project,raw,projectId,sch));
  project.bindings=project.bindings.filter(x=>x.uuid!==b);
  assert.throws(()=>run(input));
});

function traces(extra=[]){
  const report=run(fixture([wire('plain'),wire('other'),row('LINE','dot',{lineGroup:'plain',
    startX:10,startY:20,endX:10,endY:20}),row('COMPONENT','c',{partId:'A'}),
    row('LINE','other-dot',{lineGroup:'other',startX:10,startY:20,endX:10,endY:20}),...extra],[wire('plain')]));
  const {uuid,path,sha256,wires}=report.pages.find(p=>p.uuid===a);
  const loc=(atom_id,line)=>({document_uuid:uuid,document_type:'SCH_PAGE',path,sha256,atom_id,line});
  const contact=group=>({group,source:loc(group,wires.find(w=>w.id===group).line),
    hits:[group==='plain'?{kind:'point',geometry_id:'dot',source:loc('dot',5)}:
      {kind:'point',geometry_id:'other-dot',source:loc('other-dot',7)}]});
  const pin=n=>({id:JSON.stringify(['c','p'+n]),component_source:loc('c',6),point:[10,20],
    contacts:[contact('plain')],exported:{net:'GND',pointer:'/components/x/pinInfoMap/'+n}});
  const check=(direct,relative=[])=>compareUnnamedWires(report,direct,relative).find(w=>w.id==='plain');
  return {pin,contact,check};
}

test('distinct endpoints at one point match across trace bases without a numeric wire suffix',()=>{
  const {pin,check}=traces(),w=check([pin(2)],[pin(1)]);
  assert.deepEqual([w.state,w.candidate,w.source_name],['same-observed-endpoint-set','GND',null]);
  assert.deepEqual(w.hits.map(h=>h.basis),['direct','device-canvas-relative']);
  assert.equal(new Set(w.hits.map(h=>h.pin.exported.pointer)).size,2);
});

test('a name or equal count cannot replace an exact, unambiguous endpoint set',()=>{
  const {pin,contact,check}=traces();
  const mixed=pin(2),multi=pin(2);
  mixed.exported.net=' GND ';
  multi.contacts.push(contact('other'));
  for(const rows of [[pin(1)],[pin(1),pin(2),pin(3)],[pin(1),pin(3)],[pin(1),mixed],[pin(1),multi]]){
    const w=check(rows);
    assert.deepEqual([w.state,w.candidate],['unresolved',null]);
  }
});

test('preserve an explicit empty NET even after matching, excluding whitespace, invalid and competing claims',()=>{
  const empty=net('one','plain','',false),{pin,check}=traces([empty]);
  const row=check([pin(1),pin(2)]);
  assert.deepEqual([row.source_state,row.source_name,row.candidate],['empty','','GND']);
  for(const extra of [[empty,net('two','plain','')],[net('one','plain',' ')],[net('one','plain',null)]]){
    const input=traces(extra);
    assert.equal(input.check([input.pin(1),input.pin(2)]),undefined);
  }
});

test('duplicate pins and pointers, stale locators and contacts without geometry fail closed',()=>{
  const {pin,check}=traces();
  for(const edit of [p=>p.id=pin(1).id,p=>p.exported.pointer=pin(1).exported.pointer,
    p=>p.component_source.document_uuid=b,p=>p.contacts[0].source.document_uuid=b,
    p=>p.contacts[0].source.sha256='0'.repeat(64),p=>p.contacts[0].source.line++,
    p=>p.contacts[0].hits[0].source.document_uuid=b,p=>p.contacts[0].hits[0].source.line++,
    p=>p.contacts[0].hits[0].geometry_id='other-dot',p=>p.contacts[0].hits=[]]){
    const second=pin(2);
    edit(second);
    assert.throws(()=>check([pin(1)],[second]),Error,edit.toString());
  }
});
