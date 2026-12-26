import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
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
function run(value,source){
  const paired=source!==undefined;
  const cli=fileURLToPath(new URL('../build/browser-pins-cli.js',import.meta.url));
  const result=spawnSync(process.execPath,[cli,...(paired?['--compare-enet']:[])],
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
