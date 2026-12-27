import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {header,projectReceipt} from '../build/browser-pins.js';
import {attributeBinding,captureJson} from '../build/browser-source.js';

const cli=fileURLToPath(new URL('../build/browser-pins-cli.js',import.meta.url));
const release=fileURLToPath(new URL('../../../distributions/eda-online-check.mjs',import.meta.url));
const project_id='PrivateProject',internal='PrivateInternal',boundary='PrivateBoundary',name='PrivatePin';
const bindings={device:null,footprint:null};
const id=label=>'Private'+label;
const unit=(primitive_id,designator,subpart_name,...numbers)=>({bindings:{...bindings,symbol:null},
  component:{primitive_id,designator,unique_id:id(designator),subpart_name,
    pins:numbers.map((number,i)=>({primitive_id:'pin'+i,name,number,no_connected:null}))}});
const part=(primitive_id,designator,...rows)=>({bindings,component:{primitive_id,designator,unique_id:id(designator),
  pads:rows.map(([number,net],i)=>({primitive_id:'pad'+i,parent_id:primitive_id,number,net}))}});
const enetPart=(label,rows)=>({props:{'Unique ID':id(label),Designator:label},
  pinInfoMap:Object.fromEntries(Object.entries(rows).map(([number,net])=>[number,{name,number,net}]))});

function fixture(){
  const batch={...header(),reason:null,project_modified_at:null,physical_mapping:'not-run',
    board_link:{board_name:'PrivateBoard',board_id:null,schematic_id:'sch',pcb_id:'pcb',page_ids:['pg']}};
  const page={...batch,state:'page-candidate',scope:'current-page-parts',unit_coverage:'unverified',
    design_wide_coverage:'unverified',context:{project_id,page_id:'pg',tab_id:'s',document_type:1},
    items:[unit('a','U1','A','1'),unit('b','H2',null,'1','2'),unit('c','U1','B','01')]};
  const board={...batch,state:'board-candidate',context:{project_id,pcb_id:'pcb',tab_id:'p',document_type:3},
    items:[part('d','H2',['1',internal],['2','']),part('e','U1',['1',internal],['01',boundary],['01',null])]};
  const sch={PrivateU1:enetPart('U1',{1:internal,'01':boundary}),PrivateH2:enetPart('H2',{1:internal,2:''}),
    PrivateX3:enetPart('X3',{1:boundary})};
  return {page,board,sch,pcb:structuredClone(sch)};
}

const digest=line=>createHash('sha256').update(line).digest('hex');
function pairLines({page,board,sch,pcb}){
  function line(receipt,key,api,components){
    const enet=JSON.stringify({version:'2.0.0',projectId:project_id,components,
      designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});
    const stamp={api,format:'JLCEDA',samples:2,bytes:Buffer.byteLength(enet),
      sha256:digest(enet)};
    return JSON.stringify({receipt:{...receipt,[key]:stamp},enet});
  }
  return [line(page,'schematic_netlist','sch_Netlist.getNetlist',sch),line(board,'pcb_netlist','pcb_Net.getNetlist',pcb)];
}

function run(data=fixture(),args=['U1','H2'],status=0){
  return invoke(pairLines(data).join('\n'),['--module',...args],status);
}

function invoke(input,args,status,entry=cli){
  const r=spawnSync(process.execPath,[entry,'--require-page-board-lines',...args],
    {input,encoding:'utf8',windowsHide:true,timeout:5000});
  assert.equal(r.status,status,r.stderr);
  assert.doesNotMatch(r.stdout+r.stderr,/Private|U1|H2|X3/);
  if(status){
    assert.equal(r.stdout,'');
    assert.equal(JSON.parse(r.stderr).state,'rejected');
    return;
  }
  assert.equal(r.stderr,'');
  const out=JSON.parse(r.stdout);
  assert.deepEqual([out.kind,out.state,out.engineering_gate,out.engineering_verified,out.host_authenticated],
    ['page-board-module','candidate-checked','blocked',false,false]);
  assert.deepEqual([out.scope,out.design_wide_coverage,out.unit_coverage,out.common_revision,out.physical_mapping,out.intentional_nc],
    ['emitted-only','unverified','unverified','unknown','not-run','unknown']);
  return out;
}

function referenceCase(data=fixture()){
  // Different bytes for the same graph make a swapped pair of source digests observable.
  data.pcb=Object.fromEntries(Object.entries(data.pcb).reverse());
  const lines=pairLines(data);
  const ref={schema_version:1,kind:'module-reference',engineering_verified:false,
    project_id,page_id:data.page.context.page_id,pcb_id:data.board.context.pcb_id,
    schematic_enet_sha256:digest(JSON.parse(lines[0]).enet),pcb_enet_sha256:digest(JSON.parse(lines[1]).enet),
    units:data.page.items.map(x=>x.component),boards:data.board.items.map(x=>x.component)};
  return {lines,ref};
}
const referenceArgs=sha=>['--module-reference',sha,'U1','H2'];

function jointCase(data){
  const {lines,ref}=referenceCase(data);
  const profile={boards:{b:{uuid:'b',title:'PrivateBoard'}},schematics:{sch:{uuid:'sch',name:'A',board:'b'}},
    sheets:{pg:{uuid:'pg',title:'P1',schematic_uuid:'sch'}},pcbs:{pcb:{uuid:'pcb',title:'Layout',board:'b'}},
    panels:{},blockSymbols:{}};
  const manifest=()=>'\uFEFF'+JSON.stringify({format:'folder',profile},null,2).replaceAll('\n','\r\n')+'\r\n';
  const raw=manifest(),line=JSON.stringify(ref);
  const input=(r=line,m=raw)=>[...lines,r,m].join('\r\n');
  const args=(r=line,m=raw)=>['--manifest',digest(m),...referenceArgs(digest(r))];
  return {lines,ref,profile,manifest,raw,line,input,args};
}

function captureCase(data=fixture()){
  data.page.items[1].component.subpart_name='H';
  for(const {component:c} of data.page.items)for(const pin of c.pins)
    pin.primitive_id=c.primitive_id+'-'+pin.primitive_id;
  const joint=jointCase(data);
  const {receipt,enet}=JSON.parse(joint.lines[0]),page=projectReceipt(receipt);
  const record=(type,id,body)=>JSON.stringify({type,id})+'||'+JSON.stringify(body)+'|';
  const rows=[record('DOCHEAD','p',{docType:'SCH_PAGE',uuid:'pg'})],attributes=[];
  for(const {component:c} of page.items){
    const parentId=c.primitive_id;
    rows.push(record('COMPONENT',parentId,{partId:c.subpart_name}));
    for(const [key,value] of [['Designator',c.designator],['Unique ID',c.unique_id]]){
      const id='attr'+attributes.length;
      rows.push(record('ATTR',id,{parentId,key,value}));
      attributes.push({id,parentId,key,value});
    }
  }
  const source=rows.join('\n'),binding=digest(attributeBinding(page,digest(source),attributes));
  const capture=captureJson(page,enet,source,attributes,binding);
  const input=(first=capture,r=joint.line,m=joint.raw)=>[first,joint.lines[1],r,m].join('\r\n');
  const args=(r,m)=>['--attribute-capture',binding,...joint.args(r,m)];
  return {joint,capture,binding,input,args};
}

function bindingCase(){
  const data=fixture();
  for(const side of ['page','board'])for(const item of data[side].items){
    const key=item.component.primitive_id;
    item.bindings=Object.fromEntries(Object.keys(item.bindings).map(kind=>[kind,{
      library_uuid:id(side+kind),uuid:id(key+kind),name:id('Display'+key),
      ...(kind==='device'&&key==='d'?{uuid_path:'uuid.uuid'}:{})}]));
  }
  const sample=captureCase(data);
  const ref=structuredClone(sample.joint.ref);
  ref.schema_version=2;
  for(const [rows,items] of [[ref.units,data.page.items],[ref.boards,data.board.items]]){
    rows.forEach((row,i)=>{
      row.bindings=structuredClone(items[i].bindings);
      for(const value of Object.values(row.bindings))delete value.name;
    });
  }
  return {...sample,ref};
}

const bindingArgs=line=>['--binding-reference',digest(line),'U1','H2'];
test('object equality never hides a different library or a project-local PCB reference',()=>{
  const {joint,ref}=bindingCase();
  const board=JSON.parse(joint.lines[1]);
  const original=JSON.stringify(ref);
  const input=line=>[joint.lines[0],JSON.stringify(board),line].join('\n');
  for(const row of [board.receipt.items[0],ref.boards[0]]){
    row.bindings.device.library_uuid=project_id;
    row.bindings.device.uuid=ref.units[1].bindings.device.uuid;
    row.bindings.footprint.library_uuid=ref.units[1].bindings.footprint.library_uuid;
  }
  invoke(input(original),bindingArgs(original),1);
  const line=JSON.stringify(ref);
  const {reference}=invoke(input(line),bindingArgs(line),0,release);
  assert.equal(reference.unit_bindings.length,3);
  assert.deepEqual(reference.unit_bindings.find(row=>row.page_index===1),{
    page_index:1,board_index:0,
    device:{same_library:false,same_object_uuid:true,schematic_library_equals_project:false,pcb_library_equals_project:true,
      schematic_uuid_path:null,pcb_uuid_path:'uuid.uuid'},
    footprint:{same_library:true,same_object_uuid:false,schematic_library_equals_project:false,pcb_library_equals_project:false}});
});

test('strict reference binds both libraries per primitive while tolerating reordered observations',()=>{
  const {joint,ref,capture,binding,input}=bindingCase();
  ref.units.reverse().forEach(u=>u.pins.reverse());
  ref.boards.reverse().forEach(b=>b.pads.reverse());
  const line=JSON.stringify(ref),args=bindingArgs(line);
  const plain=invoke([...joint.lines,line].join('\n'),args,0);
  const {reference}=plain;
  assert.deepEqual([reference.sha256,reference.state,reference.bindings_checked,reference.library_authority,
    reference.producer_authenticated],[digest(line),'matching-observations',true,'unknown',false]);
  const withManifest=['--manifest',digest(joint.raw),...args];
  const paired=invoke(joint.input(line),withManifest,0);
  assert.equal(paired.manifest.sha256,digest(joint.raw));
  assert.deepEqual(paired,{...plain,manifest:paired.manifest});
  const flags=['--attribute-capture',binding,...withManifest];
  const {source_trace,...rest}=invoke(input(capture,line),flags,0,release);
  assert.deepEqual(rest,paired);
  assert.equal(source_trace.attribute_binding_sha256,binding);
  ref.units[0].bindings.symbol.library_uuid=id('Different');
  const altered=JSON.stringify(ref);
  invoke(input(capture,altered),[...flags.slice(0,4),...bindingArgs(altered)],1,release);
});

test('binding references and component-only references cannot substitute for one another',()=>{
  const {joint,ref}=bindingCase(),v2=JSON.stringify(ref);
  const input=line=>[...joint.lines,line].join('\n');
  invoke(input(v2),referenceArgs(digest(v2)),1);
  invoke(input(joint.line),bindingArgs(joint.line),1,release);
  invoke(input(v2),bindingArgs(joint.line),1);
  const old=invoke(input(joint.line),referenceArgs(digest(joint.line)),0);
  assert.equal(Object.hasOwn(old.reference,'bindings_checked'),false);
});

test('strict reference rejects rehashed binding edits, missing observations and matching nulls',()=>{
  const {joint,ref}=bindingCase();
  for(const change of [
    r=>r.units[0].bindings.device.library_uuid=id('Other'),
    r=>r.units[1].bindings.symbol.uuid=id('Other'),
    r=>delete r.units[2].bindings.footprint,
    r=>r.boards[0].bindings.footprint.library_uuid=id('Other'),
    r=>r.boards[1].bindings.device.uuid=id('Other'),
    r=>delete r.boards[0].bindings.device.uuid_path,
    r=>r.boards[1].bindings.device.uuid_path='uuid.uuid',
    r=>r.units[0].bindings.device.name=id('Displaya'),
    r=>r.schema_version=1
  ]){
    const copy=structuredClone(ref);
    change(copy);
    const line=JSON.stringify(copy);
    invoke([...joint.lines,line].join('\n'),bindingArgs(line),1);
  }
  for(const [index,rows,key] of [[0,'units','symbol'],[1,'boards','footprint']]){
    const copy=structuredClone(ref),lines=[...joint.lines],packet=JSON.parse(lines[index]);
    packet.receipt.items[0].bindings[key]=copy[rows][0].bindings[key]=null;
    lines[index]=JSON.stringify(packet);
    const line=JSON.stringify(copy);
    invoke([...lines,line].join('\n'),bindingArgs(line),1,release);
  }
});

test('one capture gives the standalone source trace and the same manifest-bound module',()=>{
  const {joint,capture,binding,input,args}=captureCase();
  const baseline=invoke(joint.input(),joint.args(),0);
  const single=spawnSync(process.execPath,[cli,'--require-attribute-capture',binding,'--trace-pins'],
    {input:capture,encoding:'utf8',windowsHide:true,timeout:5000});
  assert.deepEqual([single.status,single.stderr],[0,'']);
  const trace=JSON.parse(single.stdout);
  assert.equal(trace.canonical_receipt_sha256,baseline.page_sha256);
  assert.equal(trace.enet_sha256,baseline.schematic_enet_sha256);
  assert.equal(trace.attributes.match,6);
  assert.deepEqual(trace.locators.map(u=>u.component_line),[2,5,8]);
  assert.deepEqual(trace.pin_trace.map(u=>[u.source,u.pins.length]),[['unresolved',1],['unresolved',2],['unresolved',1]]);
  for(const entry of [cli,release])
    assert.deepEqual(invoke(input(),args(),0,entry),{...baseline,source_trace:trace});
});

test('capture-bound module refuses stale captures, rehashed substitutions and incomplete options',()=>{
  const {joint,capture,input,args}=captureCase();
  const packet=JSON.parse(capture);
  packet.attributes[0].value='PrivateChanged';
  invoke(input(JSON.stringify(packet)),args(),1);
  invoke(input(),['--attribute-capture',digest('wrong'),...joint.args()],1,release);
  joint.profile.sheets.pg2={uuid:'pg2',title:'P2',schematic_uuid:'sch'};
  const extra=joint.manifest();
  invoke(input(capture,joint.line,extra),args(joint.line,extra),1);
  joint.ref.units[0].pins[0].number='02';
  const other=JSON.stringify(joint.ref);
  invoke(input(capture,other),args(other),1,release);
  invoke(input(),[...args().slice(0,2),...args().slice(4)],1);
  invoke(input(),args().slice(0,4),1);
});

test('only the capture gets the larger budget and its board must belong to the same observation scope',()=>{
  const {joint,capture,input,args}=captureCase();
  const full=(line,mib)=>line+' '.repeat(mib*1024*1024-Buffer.byteLength(line));
  const first=full(capture,4);
  joint.lines[1]=full(joint.lines[1],1);
  invoke(input(first),args(),0,release);
  invoke(input(first+' '),args(),1);
  joint.lines[1]+=' ';
  invoke(input(),args(),1,release);
  joint.lines[1]=joint.lines[1].trimEnd();
  invoke(input().replace('\r\n','\r\n'+joint.lines[0]+'\r\n'),args(),1);
  const board=JSON.parse(joint.lines[1]);
  board.receipt.board_link.schematic_id='OtherSchematic';
  joint.lines[1]=JSON.stringify(board);
  invoke(input(),args(),1);
});

test('joint check preserves the module report and independently pins the multiline manifest in both CLIs',()=>{
  const {lines,line,raw,input,args}=jointCase();
  const baseline=invoke([...lines,line].join('\n'),referenceArgs(digest(line)),0);
  const expected={...baseline,manifest:{sha256:digest(raw),state:'matching-declarations',board_pages:1,other_pages:0,
    simulations:0,unassigned_pcbs:0,board_id_observed:false,source_files_checked:false,producer_authenticated:false}};
  assert.deepEqual(invoke(input(),args(),0),expected);
  assert.deepEqual(invoke([...lines,line,raw].join('\n'),args(),0,release),expected);
});

test('joint check rejects shared page omissions and substituted module observations even when rehashed',()=>{
  const {ref,profile,manifest,input,args}=jointCase();
  profile.sheets.pg2={uuid:'pg2',title:'P2',schematic_uuid:'sch'};
  const extra=manifest();
  invoke(input(undefined,extra),args(undefined,extra),1,release);
  ref.units[0].pins[0].name='PrivateOther';
  const other=JSON.stringify(ref);
  invoke(input(other),args(other),1);
});

test('joint check rejects either stale digest, missing sections and duplicated flags without fallback',()=>{
  const {lines,line,raw,input,args}=jointCase();
  invoke(input(),args(line+'\r\n'),1);
  invoke(input(),args(line,raw.trimEnd()),1,release);
  invoke([...lines,raw].join('\n'),args(),1);
  invoke([...lines,line].join('\n'),args(),1);
  for(const option of [args().slice(0,2),args().slice(2,4)])invoke(input(),[...args().slice(0,2),...option,...args().slice(2)],1);
});

test('joint check enforces each 1 MiB byte limit independently of total input size',()=>{
  const {lines,line,raw,input,args}=jointCase();
  const fill=s=>s+' '.repeat(1024*1024-Buffer.byteLength(s));
  const full=fill(line),manifest=fill(raw);
  invoke([...lines.map(fill),full,manifest].join('\r\n'),args(full,manifest),0);
  invoke(input(full+' '),args(full+' '),1);
  invoke(input(line,manifest+' '),args(line,manifest+' '),1);
});

test('module reference matches reordered units, pins, boards and pads without promoting the candidate',()=>{
  const {lines,ref}=referenceCase();
  ref.units.reverse().forEach(u=>u.pins.reverse());
  ref.boards.reverse().forEach(b=>b.pads.reverse());
  const line=JSON.stringify(ref),sha256=digest(line);
  const result=invoke([...lines,line,''].join('\r\n'),referenceArgs(sha256),0);
  const baseline=invoke(lines.join('\n'),['--module','U1','H2'],0);
  assert.deepEqual(result,{...baseline,reference:{sha256,state:'matching-observations',producer_authenticated:false}});
});

test('module reference requires exactly three lines, strict JSON and the digest of the original bytes',()=>{
  const {lines,ref}=referenceCase(),line=JSON.stringify(ref),args=referenceArgs(digest(line));
  for(const rows of [lines,[...lines,line+' '],[...lines,line,line]])invoke(rows.join('\n'),args,1);
  invoke([...lines,line].join('\n'),referenceArgs('0'.repeat(64)),1);
  const duplicate=line.replace('"kind":','"k\\u0069nd":"module-reference","kind":');
  invoke([...lines,duplicate].join('\n'),referenceArgs(digest(duplicate)),1);
});

function rejectChanges(changes){
  for(const change of changes){
    const {lines,ref}=referenceCase();
    change(ref);
    const line=JSON.stringify(ref);
    invoke([...lines,line].join('\n'),referenceArgs(digest(line)),1);
  }
}

test('module reference binds context, both ENET sources and exact candidate schema even when rehashed',()=>{
  rejectChanges([r=>r.project_id='PrivateOther',r=>r.page_id='other',r=>r.pcb_id='other',
    r=>r.schematic_enet_sha256=r.pcb_enet_sha256,r=>r.pcb_enet_sha256=r.schematic_enet_sha256,
    r=>r.engineering_verified=true,r=>r.extra=null,r=>r.units[0].pins[0].extra=null]);
});

test('module reference rejects partial coverage, substituted identities and pins moved between units',()=>{
  rejectChanges([r=>r.units.pop(),r=>r.boards.pop(),r=>r.units[0].unique_id=id('H2'),
    r=>r.boards[0].designator='U1',r=>r.units[0].subpart_name='B',
    r=>{const [a,,b]=r.units; [a.pins,b.pins]=[b.pins,a.pins];},
    r=>r.units[0].pins[0].name='PrivateOther',r=>r.units[0].pins[0].no_connected=false]);
});

test('module reference binds individual repeated pads, their parents and unknown versus blank nets',()=>{
  rejectChanges([r=>r.boards[1].pads.pop(),r=>r.boards[1].pads[2].primitive_id='pad1',
    r=>r.boards[1].pads[2].parent_id='d',r=>r.boards[1].pads[2].number='1',
    r=>r.boards[1].pads[2].net='',r=>r.boards[1].pads[1].net=internal]);
});

test('module keeps all units, exact numbers, blank pins and repeated pad instances independent of selection order',()=>{
  const r=run(),s=r.summary;
  assert.deepEqual(run(fixture(),['H2','U1']),r);
  assert.deepEqual([s.components,s.units,s.pins,s.internal_nets,s.boundary_nets,s.boundary_pins,s.external_endpoints,
    s.empty_pins,s.multiple_pads,s.conflict_nets],[2,3,4,1,1,1,1,1,1,0]);
  assert.deepEqual(r.components[0].units.map(u=>u.page_index),[0,2]);
  assert.deepEqual(r.components[0].units[1].pins[0].pad_indices,[1,2]);
  assert.deepEqual(r.components[0].pad_indices.unreported,[2]);
  const net=r.nets.find(n=>n.kind==='boundary');
  assert.deepEqual(net.schematic,net.pcb);
  assert.deepEqual(net.schematic.outside,[[2,0]]);
});

test('module refuses missing, repeated, single and inexact designators',()=>{
  for(const args of [[],['U1'],['U1','U1'],['U1','H2','H2'],['U1','X3'],['u1','H2'],['U1','']])run(fixture(),args,1);
});

test('module refuses partial unit coverage, duplicate pins, mismatched pin sets and missing components',()=>{
  for(const change of [x=>x.page.items.pop(),x=>x.board.items.pop(),x=>delete x.pcb.PrivateU1,
    x=>x.page.items[2].component.pins[0].number='1',x=>x.sch.PrivateU1=enetPart('U1',{1:internal,2:boundary}),
    x=>x.pcb.PrivateH2=enetPart('H2',{1:internal,2:'',3:''})]){
    const x=fixture();
    change(x);
    run(x,undefined,1);
  }
});

test('module refuses legacy receipts without board linkage',()=>{
  const x=fixture();
  for(const r of [x.page,x.board]){
    r.extension_version='0.8.0';
    delete r.board_link;
  }
  run(x,undefined,1);
});

test('module checks ENET-only outside endpoints even when equal counts hide substitutions',()=>{
  for(const replace of [false,true]){
    const x=fixture();
    delete x.pcb.PrivateX3;
    if(replace)x.pcb.PrivateX4=enetPart('X4',{1:boundary});
    const r=run(x),s=r.summary;
    assert.deepEqual([s.internal_nets,s.boundary_nets,s.conflict_nets,s.external_endpoints],[1,0,1,0]);
    const net=r.nets.find(n=>n.kind==='conflict');
    assert.deepEqual([net.schematic.outside.length,net.pcb.outside.length],[1,Number(replace)]);
  }
});

test('module separates a singleton from an internal net and retains one-sided named conflicts',()=>{
  const x=fixture();
  delete x.sch.PrivateX3;
  delete x.pcb.PrivateX3;
  x.pcb.PrivateH2.pinInfoMap[2].net='PrivateAdded';
  const r=run(x),s=r.summary;
  assert.deepEqual([s.singleton_nets,s.internal_nets,s.conflict_nets,s.empty_pins],[1,1,1,0]);
  assert.equal(r.nets.find(n=>n.kind==='conflict').schematic,null);
});

test('module keeps each ENET versus no-connect conflict even if a pad net was never reported',()=>{
  const x=fixture();
  x.page.items[0].component.pins[0].no_connected=true;
  x.board.items[1].component.pads[0].net=null;
  for(const side of ['both','sch','pcb']){
    for(const key of ['sch','pcb'])x[key].PrivateU1.pinInfoMap[1].net=side==='both'||key===side?internal:'';
    const r=run(x),u=r.components[0].units[0];
    assert.equal(u.pins[0].marked_with_named_pad,null);
    assert.deepEqual(u.pin_indices.marked_with_named_net,side==='pcb'?[]:[0]);
    assert.deepEqual(u.pin_indices.marked_with_named_pcb_net,side==='sch'?[]:[0]);
    assert.deepEqual([r.summary.marked_with_named_schematic_net,r.summary.marked_with_named_pcb_net],
      [Number(side!=='pcb'),Number(side!=='sch')]);
  }
});

test('module flags pad changes and missing numbers independently of ENET agreement',()=>{
  const x=fixture();
  x.board.items[1].component.pads[0].net='PrivateDifferent';
  x.board.items[0].component.pads[1].number='3';
  const r=run(x);
  assert.deepEqual([r.summary.without_pad,r.summary.extra_pads,r.summary.conflict_nets],[1,1,0]);
  assert.deepEqual(r.components[0].pad_indices.different_named,[0]);
  assert.deepEqual(r.components[1].extra_pad_indices,[1]);
});
