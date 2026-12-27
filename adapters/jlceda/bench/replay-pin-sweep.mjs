// Fixed RA6E2 experiment. Read-only, no editor, no network. Only emit a summary.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {RA6E2_INVENTORY_SHA} from '../build/scoped-pin-controls-replay.js';
import {inventory as readInventory} from '../build/project-inventory.js';

const cwd=fileURLToPath(new URL('../../../',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
function pinned(bytes,digest){
  assert.equal(sha(bytes),digest);
  return bytes;
}
const run=(exe,...args)=>execFileSync(exe,args,{cwd,windowsHide:true,timeout:120000,maxBuffer:2**22,stdio:['ignore','pipe','pipe']});
const node=(digest,script,...args)=>JSON.parse(pinned(run(process.execPath,'adapters/jlceda/'+script+'.js',...args),digest));

function compare(controls,sweep,source,pair){
  assert.ok(controls.status==='controls-consistent' && sweep.status==='sweep-consistent' &&
    controls.supervisor_run_id!==sweep.supervisor_run_id && controls.project_uuid!==sweep.project_uuid &&
    controls.pcb_uuid===source.pcb_uuid && sweep.pcb_uuid===source.pcb_uuid);
  assert.ok(source.inventory_sha256===RA6E2_INVENTORY_SHA && pair.inputs.inventory_sha256===RA6E2_INVENTORY_SHA &&
    pair.result.candidate===null && pair.result.engineering_verified===false);
  const cases=new Map(sweep.cases.map(c=>[c.case_id,c]));
  const selected=pair.unit_pair.links.filter(l=>l.membership==='selected');
  const links=new Map(selected.map(l=>[l.component_id+'/'+l.pin_id,l]));
  assert.ok(cases.size===69 && sweep.cases.length===69 && selected.length===69 && links.size===69,'coverage');
  const padIds=new Set(), matched=[];
  for(const component of source.components){
    const {designator,pcb_instance:pcb,rows}=component;
    const uid=component.pcb_primitive.fields['Unique ID'].claims[0].value;
    const logical=pair.result.observation.components.find(c=>c.logical_id===uid);
    assert.ok(logical?.designator===designator && logical.pins.length===rows.length && pcb.document_uuid===source.pcb_uuid);
    const pins=new Map(logical.pins.map(p=>[p.number,p]));
    for(const row of rows){
      const number=row.number, key=designator+'/'+number, pick=cases.get(key), pin=pins.get(number);
      const link=links.get(uid+'/'+number), unit=logical.units.find(u=>u.primitive_id===link?.unit_id);
      const pad=row.footprint_pad.atom_id, id=pcb.atom_id+pad;
      assert.ok(pick && pick.designator===designator && pick.pin_number===number && pick.component_primitive_id===pcb.atom_id &&
        pick.matched_pad_id===id && same(pick.selected_primitive_ids,[id]) && !padIds.has(id),'selection');
      assert.ok(link && same(link.pcb_source,pcb) && same(link.pad_ids,[id]) && link.raw_name===row.pcb_pad_net.net_name &&
        same(JSON.parse(row.pcb_pad_net.source.atom_id),['PAD_NET',pcb.atom_id,number,pad]),'board declaration');
      assert.ok(unit && pin && pin.name===row.name && pin.primitive_id===link.unit_id &&
        same(unit.source,row.schematic_instance) && same(pin.source,row.symbol_pin) &&
        link.instance_pin===link.unit_id+'-'+row.symbol_pin.atom_id && pin.enet_pin.net===link.raw_name,'source pin');
      padIds.add(id);
      cases.delete(key);
      links.delete(uid+'/'+number);
      matched.push({key,id,unit:unit.source,pin:pin.source,pad:row.footprint_pad,assignment:row.pcb_pad_net});
    }
  }
  assert.ok(!cases.size && !links.size);
  const byKey=new Map(matched.map(m=>[m.key,m.id]));
  assert.ok(same(controls.cases.map(c=>c.matched_pad_id),['U1/1','U1/6','U1/13',null,'U1/1'].map(k=>k&&byKey.get(k))),'controls');
  return matched;
}

function checkEnets(e5,live){
  const a=pinned(readFileSync(join(e5,'reader/project-netlist.enet')),
    '985b4db2b8ac1f9de03bd21b9c5532f35f81bd9c2af49dbe13580ab1d0e05c03');
  const probe=JSON.parse(pinned(readFileSync(join(live,'pcb-reader/probe-result.json')),
    '6b15e7ff314832c96d0ee1c77ebe1a5de680a2078cc1fd8d59324f21dff77a07'));
  const b=pinned(Buffer.from(probe.host_observation.editor.handshake.payload.pair.schematic.raw_enet),
    '4052502dc5a7c0116240ca34500b3088ddcabbf6ede3713bbc2ba6f6a99cc5f0');
  for(const bytes of [a,b]){
    const id=JSON.parse(bytes).projectId;
    assert.ok(/^[a-f0-9]{64}$/u.test(id) && bytes.indexOf(id)===44 && bytes.lastIndexOf(id)===44);
  }
  assert.ok(a.subarray(0,44).equals(b.subarray(0,44)) && a.subarray(108).equals(b.subarray(108)));
  const changed=a.subarray(44,108).filter((v,i)=>v!==b[44+i]).length;
  assert.equal(changed,61);
  return {e5_sha256:sha(a),unit_sha256:sha(b),project_id_only_changed_bytes:changed};
}

async function main(){
  assert.equal(process.argv.length,5);
  const [repo,old,acquisition]=process.argv.slice(2).map(p=>realpathSync(p));
  assert.ok([repo,old,acquisition,cwd].every(p=>/^D:\\/iu.test(p)));
  const controls=join(old,'scoped-host-m41-ra6e2-pin-doc-cold-20261218');
  const sweep=join(old,'scoped-host-m41-ra6e2-pin-controls-v2');
  const reference=join(acquisition,'scoped-project-observation.json'), source=join(acquisition,'source');
  const e5=join(cwd,'.runtime/e5-owned-lineage-d2368d65fb6c'), live=join(cwd,'.runtime/m41-unit-pins-live');
  const commit='6afb7258e8e46bd636240e8113a48a883f9488f8',tree='598582b85c3876dd72c16e1281f8236ce5f3eaf7';
  const roots=[...['intake-snapshot/project','writer/input/project','saved-snapshot/project','reader/input/project'].map(p=>join(e5,p)),
    ...[join(live,'pcb-reader'),controls,sweep].map(p=>join(p,'input/project'))];
  const inventory=JSON.parse(pinned(readFileSync(join(e5,'saved-snapshot/snapshot-seal.json')),
    '1397b7caa297d938284471b20bc2e79ea6f037b9919e51ef2e7ea9f52741ad96')).inventory;
  pinned(JSON.stringify(inventory),RA6E2_INVENTORY_SHA);
  const gitInventory=sha(JSON.stringify(inventory.map(({path,sha256,bytes})=>({path,sha256,size:bytes}))));
  // Bind the sealed inventory to Git once. Still read every byte of all seven copies.
  const {source:s,comparison:c,verification_status}=JSON.parse(run('python','-B','scripts/verify_git_snapshot.py',
    '--repository',repo,'--commit',commit,'--subdirectory','samples/RA6E2-eprj3','--snapshot',roots[0]));
  assert.ok(verification_status==='verified' && s.selected_tree===tree && s.commit===commit &&
    c.compared_file_count===21 && c.git_inventory_sha256===gitInventory && c.snapshot_inventory_sha256===gitInventory);
  for(const root of roots){
    assert.equal(realpathSync(root),root);
    const files=await readInventory(root);
    assert.equal(files.size,inventory.length);
    for(const {path,bytes,sha256} of inventory){
      const data=files.get(path);
      assert.ok(data?.length===bytes && sha(data)===sha256);
    }
  }
  const engine='65b073139c6deddaf531a0d755f756dc3fe205df4abde7a069fa15ec99aaaa57';
  const read='build/scoped-pin-controls-replay-cli';
  const input=[
    [reference,'8517a933b5a4610c7653a487cf4b8bbbf02f2482ccde865238dde2f3a1ec83fc'],
    [join(controls,'probe-result.json'),'be64e47614979780f93acaf37d820f5245d347c5e5b03bc01af4696caa512ef4'],
    [join(sweep,'probe-result.json'),'c53cdbd678ff61046c8c4f985b9e80c2a05be181bfc91053cb6a76d0753f6395']];
  const recheck=()=>input.forEach(([path,digest])=>pinned(readFileSync(path),digest));
  recheck();
  const five=node('4322a807ba04784108a25bad46189c098104cecc5a37c2d857f4cb7699bf0545',read,controls,reference,engine);
  const all=node('cd15c15e471acdb88f397f5eed9cc730d116289264a8453e8e705e898e8aca59',read,sweep,reference,engine,source);
  const locators=node('3dc78f4ec79eeb051042e99aeca484c1c720b96d8a8e5a464afe774ccea6d35a','build/ra6e2-pin-locator-candidates-cli',source);
  const pairBytes=pinned(run(process.execPath,'adapters/jlceda/bench/replay-source-closure.mjs',e5,
    '.runtime/m41-pages-n1.json','.runtime/real-enet-candidate-persistence/resolve.json','--unit-pair',live),
    'da9f41dba12905384ae7808632b508d46a7d112250acdf6e8436533031da7b08');
  const pair=JSON.parse(pairBytes), enets=checkEnets(e5,live);
  recheck();
  const rows=compare(five,all,locators,pair);
  for(const row of rows){
    const cases=all.cases.filter(c=>c.case_id!==row.key);
    assert.throws(()=>compare(five,{...all,cases},locators,pair),/coverage/);
  }
  const wrongControl=structuredClone(five);
  wrongControl.cases[3].matched_pad_id=five.cases[0].matched_pad_id;
  assert.throws(()=>compare(wrongControl,all,locators,pair),/controls/);
  for(const [field,reason] of [['symbol_pin',/source pin/],['pcb_pad_net',/board declaration/]]){
    const changed=structuredClone(locators), [first,second]=changed.components[0].rows;
    first[field]=second[field];
    assert.throws(()=>compare(five,all,changed,pair),reason);
  }
  let swaps=0, within=0;
  for(const [i,a] of rows.entries())for(const b of rows.slice(i+1)){
    if(a.assignment.net_name!==b.assignment.net_name)continue;
    const cases=all.cases.map(c=>{
      const id=c.case_id===a.key?b.id:c.case_id===b.key?a.id:null;
      return id?{...c,matched_pad_id:id,selected_primitive_ids:[id]}:c;
    });
    assert.throws(()=>compare(five,{...all,cases},locators,pair),/selection/);
    if(a.key.split('/')[0]===b.key.split('/')[0])within++;
    swaps++;
  }
  assert.ok(swaps===72 && within===29);
  console.log(JSON.stringify({schema_version:1,kind:'ra6e2-pin-selection-crosscheck',commit,tree,
    git_inventory_sha256:gitInventory,inventory_sha256:RA6E2_INVENTORY_SHA,snapshots:roots.length,files_per_snapshot:inventory.length,
    controls:five.status,sweep:all.status,matched:rows.length,links_sha256:sha(JSON.stringify(rows)),same_net_swaps_rejected:swaps,
    same_component_swaps_rejected:within,missing_cases_rejected:rows.length,unit_pair_sha256:sha(pairBytes),enets,
    scope:'selected-emitted-only',source_authenticated:false,common_revision:'unknown',pin_pad_authority:'unknown',
    engineering_verified:false,engineering_gate:'blocked'}));
}
try{await main()}catch{console.error('RA6E2 pin selection cross-check rejected');process.exitCode=1;}
