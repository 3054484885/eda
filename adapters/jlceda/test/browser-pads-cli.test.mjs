import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {header} from '../build/browser-pins.js';

const pads=[['01','Secret'],['01','secret'],['1',null],['2',''],['3','A'],['4',''],['X','B']]
  .map(([number,net],i)=>({primitive_id:'pad'+i,parent_id:'part',number,net}));
const receipt={...header(),state:'pads-candidate',reason:null,
  context:{project_id:'project',pcb_id:'pcb',tab_id:'pcb@project',document_type:3},
  component:{primitive_id:'part',unique_id:'unique',designator:'U5',pads},
  bindings:{device:null,footprint:{library_uuid:'lib',uuid:'fp',name:null}},physical_mapping:'not-run'};
const part={props:{'Unique ID':'unique',Designator:'U5',Footprint:'FP'},
  pinInfoMap:Object.fromEntries(Object.entries({'01':'Secret',1:'A',2:'B',3:'',4:'',5:'NONE'})
    .map(([number,net])=>[number,{number,net,name:'private'}]))};
const enet=JSON.stringify({version:'2.0.0',components:{unique:part},
  designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});
function run(value,source,mode='--compare-enet'){
  const paired=source!==undefined;
  const cli=fileURLToPath(new URL('../build/browser-pins-cli.js',import.meta.url));
  const result=spawnSync(process.execPath,[cli,...(paired?[mode]:[])],
    {input:JSON.stringify(paired?{receipt:value,enet:source}:value),encoding:'utf8',windowsHide:true,timeout:5000});
  assert.doesNotMatch(result.stdout+result.stderr,/Secret|unique|private|U5/);
  return result;
}
test('offline PCB comparison locates each pad by index and never merges empty, unreported or missing nets',()=>{
  const result=run(receipt,enet);
  assert.equal(result.status,0,result.stderr);
  const data=JSON.parse(result.stdout), c=data.comparison;
  assert.deepEqual(data.nets,{named:4,empty:2,unreported:1});
  assert.equal(data.pad_instances,7);
  assert.equal(data.distinct_numbers,6);
  assert.equal(data.no_connected,undefined);
  assert.equal(data.physical_mapping,'not-run');
  assert.deepEqual(c.pad_indices,{same_named:[0],different_named:[1],missing:[6],unreported:[2],
    empty_pad:[3],empty_enet:[4],both_empty:[5]});
  assert.deepEqual(c.bindings,{device:'unknown',footprint:'different-uuid'});
  assert.equal(c.enet_numbers_missing_in_selection,1);
  assert.equal(c.instances_missing_in_enet,1);
  assert.equal(c.common_revision,'unknown');
  assert.equal(c.same_project,'unknown');
  assert.equal(data.engineering_verified,false);
  const plain=JSON.parse(run(receipt).stdout);
  assert.equal(plain.comparison,null);
  assert.equal(plain.canonical_sha256,data.canonical_sha256);
});
test('PCB receipt rejects wrong authority, version, board, extra data, unsorted rows and detached pads',()=>{
  const change=p=>({component:{...receipt.component,pads:p}});
  for(const patch of [{extension_version:'0.4.0'},{physical_mapping:'matched'},{state:'bindings-candidate'},
    {context:{...receipt.context,document_type:1}},{bindings:{...receipt.bindings,symbol:null}},
    change([...pads].reverse()),change([pads[0],pads[0]]),
    ...[{parent_id:'other'},{primitive_id:'part'},{net:' '},{net:undefined},{number:' '},{extra:1}]
      .map(fields=>change([{...pads[0],...fields}]))]){
    const result=run({...receipt,...patch});
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
});
test('PCB comparison requires exact UID, designator and valid numbered declarations',()=>{
  for(const source of [enet.replace('unique','other'),enet.replace('U5','u5'),
    enet.replace('"number":"1"','"number":"01"'),enet.replace('Secret',' ')]){
    assert.equal(run(receipt,source).status,1);
  }
});

const item={component:receipt.component,bindings:receipt.bindings};
const second={...item,component:{primitive_id:'second',unique_id:'two',designator:'U6',
  pads:pads.map(p=>({...p,parent_id:'second'}))}};
const board={...header(),state:'board-candidate',reason:null,context:receipt.context,project_modified_at:null,
  items:[item,second],pcb_netlist:null,physical_mapping:'not-run'};
function sourceWith(id,label){
  const data=JSON.parse(enet);
  data.components[id]={...part,props:{...part.props,Designator:label,'Unique ID':id}};
  return JSON.stringify(data);
}
test('board indices retain single comparisons, parent-scoped numbers and both missing directions',()=>{
  const source=sourceWith('two','U6');
  const out=JSON.parse(run(board,source).stdout);
  assert.equal(out.component_count,2);
  assert.equal(out.distinct_numbers,12);
  assert.equal(out.pad_instances,14);
  assert.deepEqual(out.nets,{named:8,empty:4,unreported:2});
  assert.equal(out.comparison.missing_in_enet,0);
  assert.equal(out.comparison.missing_in_board,0);
  assert.deepEqual(out.comparison.items,board.items.map((x,index)=>({index,
    comparison:JSON.parse(run({...receipt,...x},source).stdout).comparison})));
  const partial=JSON.parse(run(board,sourceWith('third','U7')).stdout).comparison;
  assert.equal(partial.missing_in_enet,1);
  assert.equal(partial.missing_in_board,1);
  assert.deepEqual(partial.items[1],{index:1,comparison:null});
  assert.equal(partial.physical_mapping,'not-run');
  assert.equal(partial.common_revision,'unknown');
  const legacy={...receipt,extension_version:'0.5.0'};
  assert.equal(JSON.parse(run(legacy,enet).stdout).canonical_sha256,
    createHash('sha256').update(JSON.stringify(legacy)).digest('hex'));
});
test('board rejects ambiguous ENET identities, malformed receipts and version impersonation',()=>{
  for(const source of [sourceWith('two','U7'),sourceWith('third','U6'),sourceWith('third','U5'),sourceWith(' ','U7'),
    enet.replace('"Unique ID"','"UID"'),enet.replace('U5','u5')]){
    const result=run(board,source);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
  for(const patch of [{extension_version:'0.5.0'},{project_modified_at:' '},{project_modified_at:undefined},
    {items:[]},{items:[second,item]},{items:[{...item,extra:1}]},{items:[item],physical_mapping:'ok'},
    ...['primitive_id','unique_id','designator'].map(key=>({items:[item,{...second,component:{...second.component,
      [key]:item.component[key],...(key==='primitive_id'?{pads}:{})}}]}))]){
    assert.equal(run({...board,...patch}).status,1);
  }
});
test('offline board limits are inclusive and never drop overflow',()=>{
  const make=(n,m)=>Array.from({length:n},(_,i)=>{
    const id='p'+String(i).padStart(3,'0');
    return {bindings:item.bindings,component:{primitive_id:id,designator:id,unique_id:id,
      pads:Array.from({length:m},(_,j)=>({...pads[0],parent_id:id,primitive_id:String(j).padStart(3,'0')}))}};
  });
  for(const [n,m,status] of [[256,16,0],[257,1,1],[17,256,1],[1,257,1]]){
    const result=run({...board,items:make(n,m)});
    assert.equal(result.status,status,result.stderr);
    if(!status)assert.equal(JSON.parse(result.stdout).pad_instances,4096);
  }
});

const strict='--require-pcb-enet';
const original=JSON.stringify({...JSON.parse(sourceWith('two','U6')),projectId:'project'});
function stamped(text,patch={}){
  return {...board,board_link:null,pcb_netlist:{api:'pcb_Net.getNetlist',format:'JLCEDA',bytes:Buffer.byteLength(text),
    sha256:createHash('sha256').update(text).digest('hex'),samples:2,...patch}};
}
test('strict PCB requires a bound board and preserves old unbound reads without a downgrade',()=>{
  const {pcb_netlist,...old}=board;
  const legacy={...old,extension_version:'0.6.0'};
  for(const value of [legacy,board]){
    assert.equal(JSON.parse(run(value,original).stdout).comparison.pcb_netlist_match,null);
    assert.equal(run(value,original,strict).status,1);
  }
  assert.equal(run(receipt,original,strict).status,1);
  assert.equal(run(old).status,1);
  assert.equal(run({...stamped(original),extension_version:'0.6.0'}).status,1);
  assert.equal(run({...receipt,extension_version:'0.6.0'}).status,0);
  assert.equal(run(stamped(original)).status,0);
  for(const mode of [strict,'--compare-enet']){
    const out=JSON.parse(run(stamped(original),original,mode).stdout);
    assert.equal(out.comparison.pcb_netlist_match,true);
    for(const text of [original+' ',original.replace('Secret','secret')])
      assert.equal(run(stamped(original),text,mode).status,1);
    for(const text of [enet,original.replace('project"','PROJECT"')])
      assert.equal(run(stamped(text),text,mode).status,1);
    assert.equal(run(stamped(original,{bytes:1}),original,mode).status,1);
  }
});
test('digest metadata rejects wrong source, bad digest, size and sample count',()=>{
  for(const patch of [{api:'sch_Netlist.getNetlist'},{format:'EasyEDA'},{samples:1},{extra:1},
    {sha256:'a'.repeat(64)+'\n'},{sha256:'F'.repeat(64)},{bytes:0},{bytes:1048577},{bytes:1.5}]){
    assert.equal(run(stamped(original,patch)).status,1);
  }
});
