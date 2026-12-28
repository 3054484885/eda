// Frozen desktop getters in a simulated browser. No editor, clipboard or network.
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {runInNewContext} from 'node:vm';
import {fileURLToPath} from 'node:url';

const root=new URL('../../../',import.meta.url);
const withReference=process.argv[2]==='--reference',scopeOnly=process.argv[2]==='--board-scope';
const bound=process.argv[2]==='--binding-reference';
const attributesOnly=process.argv[2]==='--attributes',captureModule=bound||process.argv[2]==='--capture-module';
assert.equal(process.argv.length,withReference||scopeOnly||attributesOnly||captureModule?3:2);
const digest=text=>createHash('sha256').update(text).digest('hex');
function frozen(file,sha256){
  const data=readFileSync(new URL(file,root));
  assert.equal(createHash('sha256').update(data).digest('hex'),sha256);
  return data;
}
const extension_sha256='d4b2729266c074ad4c7ffd926230180054a148fd52c7231f7a3973b88933581a';
const portable_sha256='e915bd415b38b569718b7c06dec88a706620e31189084ed4f7092f09d69e4430';
const source_sha256='ecb4666f49c29286117ddb1d373ccae57e73bc3872a2a91a4a5236a2de0cce05';
const pageSource=frozen('.runtime/m41-unit-pins-live/pcb-reader/input/project/sch/Schematic1/P1.esch2',source_sha256).toString('utf8');
const probe_sha256='6b15e7ff314832c96d0ee1c77ebe1a5de680a2078cc1fd8d59324f21dff77a07';
const input=execFileSync('git',['show','e2aa588996fd292b8906fe16d4094189f731c90a:distributions/eda-online-context-probe.eext'],
  {cwd:root,windowsHide:true});
assert.equal(digest(input),extension_sha256);
const code=execFileSync('python',['-c',
  "import io,sys,zipfile; sys.stdout.buffer.write(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read('dist/index.js'))"],
  {input,encoding:'utf8',windowsHide:true});
const probe=JSON.parse(frozen('.runtime/m41-unit-pins-live/pcb-reader/probe-result.json',probe_sha256));
const {pads,pair}=probe.host_observation.editor.handshake.payload;
const {schematic:sch,bindings}=pair;
const {project_uuid:parentProjectUuid,schematic_uuid:uuid,page_uuid:page}=sch;
const name=probe.scoped_page_preflight.selected.board_title;
const pcb={itemType:'PCB',uuid:pads.board_uuid,parentProjectUuid,parentBoardName:name};
const schematic={itemType:'Schematic',uuid,parentProjectUuid,parentBoardName:name,
  page:[{itemType:'Schematic Page',uuid:page,parentSchematicUuid:uuid}]};
// Project tree and API object shapes are fixtures. No inferred board UUID or modification time.
const tree={itemType:'Project',uuid:parentProjectUuid,data:[{itemType:'Board',name,parentProjectUuid,schematic,pcb}]};
const ref=({library_uuid,uuid})=>({libraryUuid:library_uuid,uuid});
function component(c){
  return {getState_PrimitiveId:()=>c.primitive_id,getState_UniqueId:()=>c.unique_id,
    getState_Designator:()=>c.designator,getState_Component:()=>ref(c.device),getState_Footprint:()=>ref(c.footprint)};
}
const units=sch.instance_pins.map(u=>{
  const c=bindings.schematic.find(v=>v.primitive_id===u.primitive_id);
  assert.ok(c.unique_id===u.unique_id && c.designator===u.designator);
  return {...component(c),getState_ComponentType:()=>'part',getState_Symbol:()=>ref(c.symbol),
    getState_SubPartName:()=>u.subpart_name,getAllPins:()=>u.pins.map(p=>({
      getState_PrimitiveId:()=>p.primitive_id,getState_PinNumber:()=>p.number,
      getState_PinName:()=>p.name,getState_NoConnected:()=>p.no_connected}))};
});
const items=pads.components.map(u=>{
  const c=bindings.pcb.find(v=>v.primitive_id===u.id);
  assert.ok(c.designator===u.designator);
  return {...component(c),getState_PrimitiveType:()=>'Component',getAllPins:()=>u.pads.map(p=>({
    getState_PrimitiveType:()=>'ComponentPad',getState_ParentComponentPrimitiveId:()=>u.id,
    getState_PrimitiveId:()=>p.id,getState_PadNumber:()=>p.number,getState_Net:()=>p.net}))};
});
function simulatedTab(board,joint=false,project=tree,current=pcb,fixture){
  const lines=[];
  let partsRead=0,netsRead=0;
  const eda={sys_Environment:{isClient:()=>false},dmt_Project:{getCurrentProjectInfo:()=>project},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({parentProjectUuid,documentType:board?3:1,
      uuid:board?current.uuid:page,tabId:board?(current===pcb?pads.tab_id:current.uuid):sch.tab_id})},
    dmt_Pcb:{getCurrentPcbInfo:()=>current},sys_Dialog:{showInformationMessage:s=>lines.push(s)},
    sys_FileManager:{getDocumentSource:()=>fixture?.text??pageSource},
    sch_PrimitiveAttribute:fixture?.api,
    sch_PrimitiveComponent:{getAll:()=>units},pcb_PrimitiveComponent:{getAll:()=>{partsRead++;return items;}},
    sch_Netlist:{getNetlist:()=>sch.raw_enet},pcb_Net:{getNetlist:()=>{netsRead++;return pair.pcb_raw;}}};
  const globals={eda,crypto:webcrypto,setTimeout,clearTimeout,performance,Blob,ArrayBuffer};
  runInNewContext(code,globals);
  const api=globals.edaEsbuildExportName;
  if(joint)return async(expected)=>{
    board=false;
    partsRead=netsRead=0;
    const start=performance.now();
    const staged=await api.probeOnlineStagePage();
    board=true;
    const result=await api.probeOnlineCompareBoard();
    const elapsed=performance.now()-start;
    assert.equal(staged.state,'page-staged');
    assert.equal(lines.length,2);
    const {提示,...summary}=JSON.parse(lines[1]);
    if(expected===null){
      assert.deepEqual([result.state,result.reason,summary.state,summary.reason],
        ['incomplete','identity-conflict','incomplete','identity-conflict']);
      assert.deepEqual([partsRead,netsRead],[0,0]);
    }else{
      assert.equal(result.state,'candidate-checked',result.reason);
      assert.deepEqual([partsRead,netsRead],[2,2]);
      assert.deepEqual(summary,expected);
    }
    const line=lines.splice(0).join('\n');
    assert.ok(![parentProjectUuid,uuid,page,current.uuid].some(id=>line.includes(id)));
    assert.ok(!/"(?:enet|receipt|items|pins|unique_id|designator|primitive_id|project_id|library_uuid|net)"\s*:/u.test(line));
    return {line,elapsed,partsRead,netsRead};
  };
  const privateMenu=board?api.probeOnlinePrivateBoard:api.probeOnlinePrivatePage;
  const localMenu=board?api.probeOnlineCheckBoard:api.probeOnlineCheckPage;
  return async local=>{
    const start=performance.now();
    const result=await (local==='capture'?api.probeOnlinePrivateAttributes:
      local==='source'?api.probeOnlineSource:local?localMenu:privateMenu)();
    const elapsed=performance.now()-start;
    assert.equal(result.extension_version,'0.18.0');
    assert.equal(lines.length,1);
    const message=lines.pop(),capture=local==='capture'?message:undefined;
    const line=capture?JSON.stringify(result):message, data=JSON.parse(line);
    if(local){
      assert.equal(result.state,'candidate-checked',result.reason);
      if(local==='source'||capture)assert.equal(result.kind,'page-source-summary');
      else assert.equal(result.side,board?'pcb':'page');
      assert.equal(result.engineering_verified,false);
      assert.equal(result.common_revision,'unknown');
      assert.equal(result.physical_mapping,'not-run');
      assert.equal(result.design_wide_coverage,'unverified');
      assert.ok(JSON.stringify(data)===JSON.stringify(result));
      assert.ok(![parentProjectUuid,uuid,page,pcb.uuid].some(id=>line.includes(id)));
      assert.ok(!/"(?:enet|receipt|items|pins|unique_id|designator|primitive_id|project_id|library_uuid|net)"\s*:/u.test(line));
    }else{
      assert.equal(result.state,board?'board-candidate':'page-candidate',result.reason);
      assert.ok(data.enet===(board?pair.pcb_raw:sch.raw_enet));
    }
    return {line,elapsed,capture};
  };
}
const portable=fileURLToPath(new URL('distributions/eda-online-check.mjs',root));
const standard=fileURLToPath(new URL('../build/browser-pins-cli.js',import.meta.url));
const check=(a,b,cli=standard,...args)=>spawnSync(process.execPath,[cli,'--require-page-board-lines',...args],
  {input:a+'\n'+b,encoding:'utf8',windowsHide:true});
const manifest_sha256='a4b1f839d15161699fb45189b556bd2dc7ce4ab0a65726cb2833e0cefaf7222a';
const readManifest=()=>frozen('.runtime/m41-unit-pins-live/pcb-reader/input/project/RA6E2.eprj3',manifest_sha256);
function addOtherPage(line,profile){
  const envelope=JSON.parse(line);
  envelope.receipt.board_link.page_ids=Object.keys(profile.sheets).sort();
  return JSON.stringify(envelope);
}
async function replayScope(){
  // Hold all PCB2 content constant, including both ENETs. Only the observed tree and tab vary.
  const raw=readManifest();
  const {profile}=JSON.parse(raw);
  frozen('distributions/eda-online-check.mjs',portable_sha256);
  const pcbs=Object.values(profile.pcbs).map(p=>({...pcb,uuid:p.uuid,title:p.title,
    parentBoardName:p.board?profile.boards[p.board].title:''}));
  assert.deepEqual(pcbs.filter(p=>!p.parentBoardName).map(p=>p.title).sort(),['PCB1','PCB1_1']);
  assert.deepEqual(pcbs.filter(p=>p.parentBoardName).map(p=>p.title).sort(),['PCB2','PCB3']);
  const data=Object.values(profile.boards).map(b=>{
    const schs=Object.values(profile.schematics).filter(s=>s.board===b.uuid);
    const boards=pcbs.filter(p=>p.parentBoardName===b.title);
    assert.deepEqual([schs.length,boards.length],[1,1]);
    const id=schs[0].uuid;
    const pages=Object.values(profile.sheets).filter(t=>t.schematic_uuid===id)
      .map(t=>({itemType:'Schematic Page',uuid:t.uuid,parentSchematicUuid:id}));
    return {itemType:'Board',name:b.title,parentProjectUuid,uuid:b.uuid,pcb:boards[0],
      schematic:{...schematic,uuid:id,parentBoardName:b.title,page:pages}};
  });
  const project={...tree,data:[...data,...pcbs.filter(p=>!p.parentBoardName)]};
  const a=(await simulatedTab(false,false,project)(false)).line;
  const cases=[];
  for(const current of pcbs){
    const b=(await simulatedTab(true,false,project,current)(false)).line;
    const ok=current.title==='PCB2';
    assert.equal(current.uuid===pcb.uuid,ok);
    const out=check(a,b,portable,'--summary');
    const pinned=cli=>check(a,b+'\n'+raw,cli,'--manifest',manifest_sha256);
    const verified=pinned(portable),dev=pinned(standard);
    assert.deepEqual([verified.status,verified.stdout,verified.stderr],[out.status,dev.stdout,out.stderr]);
    assert.equal(dev.status,out.status);
    if(ok){
      assert.equal(out.status,0);
      const report=JSON.parse(out.stdout);
      const {manifest,...summary}=JSON.parse(verified.stdout);
      assert.deepEqual(summary,report);
      assert.deepEqual([manifest.sha256,manifest.board_pages,manifest.other_pages,manifest.simulations,
        manifest.unassigned_pcbs,manifest.board_id_observed],[manifest_sha256,1,1,2,2,true]);
      // Both receipts see the same wrong extra page. The pair alone cannot detect the mistake.
      const wrong=line=>addOtherPage(line,profile);
      assert.equal(check(wrong(a),wrong(b),portable,'--summary').status,0);
      const rejected=check(wrong(a),wrong(b)+'\n'+raw,portable,'--manifest',manifest_sha256);
      assert.deepEqual([rejected.status,rejected.stdout,JSON.parse(rejected.stderr).state],[1,'','rejected']);
      assert.deepEqual([report.state,report.matched_components,report.matched_pins,report.engineering_verified],
        ['candidate-checked',35,173,false]);
    }else assert.deepEqual([out.status,out.stdout,JSON.parse(out.stderr)],[1,'',{state:'rejected',engineering_verified:false}]);
    const {partsRead,netsRead}=await simulatedTab(false,true,project,current)(ok?JSON.parse(out.stdout):null);
    cases.push({pcb:current.title,scope:ok?'same-board':current.parentBoardName?'other-board':'unassigned',
      cli_exit:out.status,manifest_exit:verified.status,joint_pcb_component_reads:partsRead,joint_pcb_netlist_reads:netsRead});
  }
  console.log(JSON.stringify({kind:'m41-board-scope-replay',schema_version:1,manifest_sha256,source_sha256,probe_sha256,
    extension_sha256,portable_sha256,cases,simulated_tree:true,fixed_pcb_content:'PCB2',
    online_host_tested:false,engineering_verified:false}));
}
function readReference(){
  const option=bound?'--binding-reference':'--module-reference';
  const raw=execFileSync(process.execPath,['adapters/jlceda/bench/replay-source-closure.mjs',
    '.runtime/e5-owned-lineage-d2368d65fb6c','.runtime/m41-pages-n1.json',
    '.runtime/real-enet-candidate-persistence/resolve.json',option,'.runtime/m41-unit-pins-live'],
    {cwd:root,encoding:'utf8',windowsHide:true});
  const line=raw.slice(0,-1),sha256=digest(line);
  assert.equal(raw.at(-1),'\n');
  assert.equal(sha256,bound?'cda03135627ce72b0fdebe20df1f1f87c5ba85ac6a4477c25c5b6156c77f7f14':
    'ccf66b0ae0411a7b4dc9e82a9522f49f3567b2f5ef0f1315d9fb379d6b83f41a');
  return {line,sha256,option};
}

// Check the copy-dependent fields without normalizing any observation passed to the CLI.
function compareCopies(){
  const copies=[
    ['nested','24e8c8937919ed205bb2b7aa1ce2d0b903b20d2a1655ad56d718c1e88142a0d9'],
    ['final','328983fc5423d1bfff2f78c7d32bccab11e342b8c7ba9a84f8be96a93d75165e']
  ];
  const projects=new Set([parentProjectUuid]);
  const byId=rows=>new Map(rows.map(row=>[row.primitive_id,row]));
  const base=byId(bindings.pcb);
  assert.deepEqual([base.size,bindings.pcb.length,bindings.schematic.length],[35,35,38]);
  for(const [suffix,sha] of copies){
    const sample=JSON.parse(frozen('.runtime/m41-livebind-'+suffix+'/pcb-reader/probe-result.json',sha));
    const other=sample.host_observation.editor.handshake.payload.pair;
    const project=other.schematic.project_uuid;
    assert.ok(project&&!projects.has(project));
    projects.add(project);
    assert.equal(byId(bindings.schematic).size,38);
    assert.ok(isDeepStrictEqual(byId(other.bindings.schematic),byId(bindings.schematic)));
    const rows=byId(other.bindings.pcb);
    assert.deepEqual([other.bindings.schematic.length,rows.size,other.bindings.pcb.length],[38,35,35]);
    for(const [id,a] of base){
      const b=rows.get(id);
      assert.ok(b&&a.designator===b.designator&&a.unique_id===b.unique_id);
      for(const key of ['device','footprint']){
        assert.ok(a[key].library_uuid===parentProjectUuid&&b[key].library_uuid===project);
        assert.ok(isDeepStrictEqual(a[key].uuid,b[key].uuid));
      }
    }
  }
  return {additional_probes:copies.map(([,sha])=>sha),projects:projects.size,stable_schematic_units:38,
    stable_pcb_components:base.size,project_relative_library_fields_per_copy:base.size*2};
}
function compareProcesses(separate,together,expected,rounds){
  const process_ms={separate:[],together:[]};
  for(let i=0;i<=rounds;i++){
    for(const k of [i%2,1-i%2]){
      const start=performance.now(),results=k?together():separate(),elapsed=performance.now()-start;
      assert.ok(results.every((out,j)=>out.status===0 && out.stderr==='' && out.stdout===expected[k][j].stdout));
      if(i)(k?process_ms.together:process_ms.separate).push(elapsed);
    }
  }
  return process_ms;
}
function checkCapturedModule({board,reference,manifest},packet,capture,envelope,binding,disk){
  const tail=[board,reference.line,manifest].join('\n');
  const args=['--manifest',manifest_sha256,reference.option,reference.sha256,'U1','H2'];
  const separate=()=>[spawnSync(process.execPath,[portable,'--require-attribute-capture',binding,'--trace-pins'],
    {input:capture,encoding:'utf8',windowsHide:true}),check(envelope,tail,portable,...args)];
  const together=(cli=portable)=>[check(capture,tail,cli,'--attribute-capture',binding,...args)];
  const [trace,baseline]=separate(),[combined]=together(),[dev]=together(standard);
  assert.ok([trace,baseline,combined,dev].every(out=>out.status===0&&out.stderr===''));
  assert.ok(dev.stdout===combined.stdout);
  const {source_trace:t,...module}=JSON.parse(combined.stdout);
  assert.ok(isDeepStrictEqual(t,JSON.parse(trace.stdout))&&isDeepStrictEqual(module,JSON.parse(baseline.stdout)));
  assert.deepEqual([t.canonical_receipt_sha256,t.enet_sha256,t.attribute_binding_sha256,t.source_sha256],
    [module.page_sha256,module.schematic_enet_sha256,binding,digest(packet.source)]);
  const s=module.summary;
  assert.deepEqual([s.components,s.units,s.pins,s.internal_nets,s.boundary_nets,s.boundary_pins,
    s.external_endpoints,s.conflict_nets,module.scope,module.engineering_gate,module.common_revision,
    module.physical_mapping,module.engineering_verified],[2,5,69,8,32,53,83,0,'emitted-only','blocked','unknown','not-run',false]);
  const boards=JSON.parse(board).receipt.items,lines=packet.source.split(/\r?\n/u);
  const id=n=>JSON.parse(lines[n-1].split('||')[0]).id;
  const body=n=>JSON.parse(lines[n-1].slice(lines[n-1].indexOf('||')+2).replace(/\|$/u,''));
  const selected=[],sources={direct:0,declared:0,unresolved:0};
  for(const {board_index,units} of module.components){
    const pcb=boards[board_index].component;
    for(const {page_index:i,pins} of units){
      const c=packet.receipt.items[i].component,loc=t.locators[i],group=t.pin_trace[i];
      selected.push(i);
      assert.deepEqual([c.designator,c.unique_id,loc.unit_index,group.unit_index,id(loc.component_line),
        body(loc.unique_id_line).value,body(loc.designator_line).value,loc.footprint.state,group.pins.length,pins.length],
        [pcb.designator,pcb.unique_id,i+1,i+1,c.primitive_id,c.unique_id,c.designator,'absent',c.pins.length,c.pins.length]);
      assert.equal(group.source,disk?(loc.symbol.attr_line?'direct':'declared'):'unresolved');
      sources[group.source]+=pins.length;
      for(const [j,p] of pins.entries()){
        const pin=c.pins[j],row=group.pins[j];
        assert.deepEqual([row.pin_index,p.enet_nets],[j+1,'same-named']);
        assert.ok(p.pad_indices.length&&p.pad_indices.every(k=>pcb.pads[k].number===pin.number));
        if(disk){
          assert.deepEqual([c.primitive_id+'-'+id(row.pin_line),body(row.number_line).value,body(row.name_line).value],
            [pin.primitive_id,pin.number,pin.name]);
        }else assert.deepEqual([row.pin_line,row.number_line,row.name_line,row.number,row.name],[null,null,null,'unknown','unknown']);
      }
    }
  }
  assert.deepEqual([new Set(selected).size,selected.filter(i=>t.locators[i].symbol.state==='absent').length,
    sources.direct+sources.declared+sources.unresolved],[5,4,69]);
  const units=module.components.flatMap(c=>c.units);
  if(bound){
    const r=module.reference;
    assert.deepEqual([r.sha256,r.bindings_checked,r.library_authority,r.producer_authenticated,r.unit_bindings.length],
      [reference.sha256,true,'unknown',false,5]);
    assert.deepEqual(r.unit_bindings.map(x=>[x.board_index,x.page_index]),
      module.components.flatMap(c=>c.units.map(u=>[c.board_index,u.page_index])));
    for(const row of r.unit_bindings)for(const key of ['device','footprint'])
      assert.deepEqual(row[key],{same_library:false,same_object_uuid:true,
        schematic_library_equals_project:false,pcb_library_equals_project:true});
    const other=JSON.parse(board);
    other.receipt.items[r.unit_bindings[0].board_index].bindings.footprint.library_uuid='other';
    const failure=check(capture,[JSON.stringify(other),reference.line,manifest].join('\n'),portable,
      '--attribute-capture',binding,...args);
    assert.deepEqual([failure.status,failure.stdout,JSON.parse(failure.stderr)],[1,'',{state:'rejected',engineering_verified:false}]);
  }
  const counts=values=>Object.fromEntries(Object.entries(Object.groupBy(values,v=>v)).map(([k,v])=>[k,v.length]));
  return {summary:s,selected_pin_sources:sources,missing_direct_footprints:selected.length,
    ...(bound?{reference:module.reference,changed_pcb_library_rejected:true}:{}),
    selected_unit_bindings:{device:counts(units.map(u=>u.device)),footprint:counts(units.map(u=>u.footprint)),
      footprint_declaration:counts(selected.map(i=>t.locators[i].footprint.declaration))},
    page_sha256:module.page_sha256,board_sha256:module.board_sha256,
    page_footprint_declarations:t.declarations.footprint,stdout_sha256:digest(combined.stdout),
    trace_sha256:digest(trace.stdout),module_sha256:digest(baseline.stdout),
    ...(disk?{process_ms:compareProcesses(separate,together,[[trace,baseline],[combined]],7)}:{})};
}
async function replayAttributes(){
  frozen('distributions/eda-online-check.mjs',portable_sha256);
  const active_sha256='5d58592210e4fb39d51f721063eea24742424cfef32deedc4297cfe43a3f71be';
  const active=frozen('.runtime/scoped-host-m41-native-p1-20261227/active-page-source.txt',active_sha256).toString('utf8');
  // Getter values simulated from an independently saved page text, never an online API capture.
  const rows=active.split(/\r?\n/u).flatMap((line,i)=>{
    const pos=line.indexOf('||'), {id,type}=JSON.parse(line.slice(0,pos));
    const {uuid,docType,parentId,key,value}=JSON.parse(line.slice(pos+2).replace(/\|$/u,''));
    if(i===0)assert.deepEqual([type,docType,uuid],['DOCHEAD','SCH_PAGE',page]);
    return type==='ATTR'?[{id,parentId,key,value}]:[];
  });
  assert.equal(rows.length,625);
  const getters=rows.map(a=>({getState_PrimitiveId:()=>a.id,getState_ParentPrimitiveId:()=>a.parentId,
    getState_Key:()=>a.key,getState_Value:()=>a.value}));
  const joint=captureModule?{board:(await simulatedTab(true)(false)).line,reference:readReference(),manifest:readManifest()}:null;
  const cases=[];
  for(const text of [pageSource,active]){
    let calls=0;
    const tab=simulatedTab(false,false,tree,pcb,{text,api:{getAll:()=>++calls%2?getters:getters.toReversed()}});
    const {line,capture}=await tab('capture');
    assert.equal(calls,2);
    const packet=JSON.parse(capture);
    assert.ok(packet.source===text&&packet.enet===sch.raw_enet&&packet.attributes.length===625);
    const envelope=JSON.stringify({receipt:packet.receipt,enet:packet.enet});
    const {attributes:a,attribute_binding_sha256:binding,source_sha256:sha,engineering_gate}=JSON.parse(line);
    const disk=text===pageSource;
    assert.deepEqual([sha,engineering_gate,a.match,a.mismatch,a.source_only,a.host_only],
      [disk?source_sha256:active_sha256,'blocked',disk?624:625,disk?1:0,0,0]);
    assert.deepEqual(a.sample,disk?[{source_line:2679,source_value:'empty',host_value:'null_value',
      same_parent:true,same_key:true,same_value:false}]:[]);
    if(joint){
      cases.push({sha,binding,attributes:a,...checkCapturedModule(joint,packet,capture,envelope,binding,disk)});
      continue;
    }
    let traceBytes;
    for(const cli of [standard,portable]){
      const out=spawnSync(process.execPath,[cli,'--require-page-source',sha,'--attributes',binding],
        {input:envelope+'\n'+JSON.stringify(rows)+'\n'+text,encoding:'utf8',windowsHide:true});
      assert.deepEqual([out.status,out.stdout,out.stderr],[0,line+'\n','']);
      const run=(...args)=>execFileSync(process.execPath,[cli,'--require-attribute-capture',binding,...args],
        {input:capture,encoding:'utf8',windowsHide:true});
      assert.ok(run()===out.stdout);
      const traced=run('--trace-pins');
      traceBytes??=traced;
      assert.ok(traced===traceBytes);
      const {pin_trace:pins,locators,attributes,engineering_gate}=JSON.parse(traced);
      assert.deepEqual(attributes,a);
      assert.equal(engineering_gate,'blocked');
      assert.deepEqual([locators.length,pins.flatMap(g=>g.pins).length],[38,173]);
      const selected=locators.filter((_,i)=>['U1','H2'].includes(packet.receipt.items[i].component.designator));
      assert.deepEqual([selected.length,selected.filter(r=>r.footprint.attr_line===null).length,
        selected.filter(r=>r.symbol.attr_line===null).length],[5,5,4]);
      if(!disk)assert.ok(pins.every(row=>row.source==='unresolved'));
    }
    cases.push({sha,binding,attributes:a,capture_bytes:Buffer.byteLength(capture),
      trace_sha256:createHash('sha256').update(traceBytes).digest('hex')});
  }
  console.log(JSON.stringify({...(joint?{schema_version:1,kind:'m41-capture-module-replay',node:process.version,
    manifest_sha256,reference_sha256:joint.reference.sha256,independent_capture:false,
    ...(bound?{copy_comparison:compareCopies()}:{})}:{kind:'m41-attribute-replay'}),
    extension_sha256,portable_sha256,probe_sha256,
    simulated_getters:true,online_host_tested:false,engineering_verified:false,cases}));
}
if(attributesOnly||captureModule)await replayAttributes();
else if(scopeOnly)await replayScope();
else{
const pageTab=simulatedTab(false),pcbTab=simulatedTab(true);
const left=(await pageTab(false)).line,right=(await pcbTab(false)).line;
const observed=JSON.parse(left).receipt.items.map(item=>item.component);
assert.deepEqual(observed.filter(c=>c.designator==='U1').map(c=>c.pins.length).sort((a,b)=>a-b),[4,4,12,29]);
assert.equal(observed.flatMap(c=>c.pins).filter(p=>p.no_connected===true).length,3);
const result=check(left,right);
assert.equal(result.status,0);
const r=JSON.parse(result.stdout);
assert.equal(r.state,'candidate-checked');
assert.equal(r.board_link,'matching-observations');
assert.equal(r.engineering_verified,false);
assert.equal(r.physical_mapping,'not-run');
assert.equal(r.common_revision,'unknown');
assert.equal(r.host_authenticated,false);
assert.equal(r.pcb_binding_observations.nested_device_uuid,35);
assert.deepEqual([r.matched.length,r.page_only.length,r.board_only.length],[35,0,0]);
const matched=r.matched.flatMap(c=>c.units),pins=matched.flatMap(u=>u.pins);
assert.equal(matched.length,38);
assert.equal(pins.length,173);
assert.equal(pins.filter(p=>p.enet_nets==='same-named').length,170);
assert.equal(pins.filter(p=>p.enet_nets==='empty-both').length,3);
assert.equal(r.membership.named.same_name_same_set,170);
assert.equal(r.membership.empty_both,3);
assert.ok(pins.every(p=>[1,2].includes(p.pad_indices.length)&&p.marked_with_named_pad===false));
assert.equal(pins.filter(p=>p.pad_indices.length===2).length,2);
assert.ok(r.matched.every(c=>!c.extra_pad_indices.length));
const names=r.page_comparison.logical.flatMap(c=>c.comparison.units).reduce((n,c)=>n+c.matching_names,0);
const indices=r.board_comparison.items.map(c=>c.comparison.pad_indices);
assert.equal(names,173);
assert.equal(indices.flatMap(p=>p.same_named).length,172);
assert.equal(indices.flatMap(p=>p.both_empty).length,3);
for(const [a,b] of [[right,left],[left,right.slice(0,-1)],[left,JSON.stringify({...JSON.parse(right),enet:pair.pcb_raw+' '})]]){
  const failure=check(a,b);
  assert.equal(failure.status,1);
  assert.equal(failure.stdout,'');
  assert.equal(JSON.parse(failure.stderr).state,'rejected');
  for(const args of [[],['--summary'],['--module','U1','H2']]){
    const rejected=check(a,b,portable,...args);
    assert.deepEqual([rejected.status,rejected.stdout,rejected.stderr],[1,'',failure.stderr]);
  }
}
// Synthetic compatibility input only. A release change affects both canonical receipt hashes.
function legacy(line,version='0.11.0'){
  const row=JSON.parse(line);
  row.receipt.extension_version=version;
  return JSON.stringify(row);
}
const historical=check(legacy(left),legacy(right));
assert.equal(historical.status,0);
const legacy_fixture_sha256=digest(historical.stdout);
assert.equal(legacy_fixture_sha256,'886389f1eb90fef72dfb771c9775c2f0d34d4a242b873d8413f446dc0ef750ee');
assert.deepEqual({...JSON.parse(historical.stdout),page_sha256:r.page_sha256,board_sha256:r.board_sha256},r);
const previous=check(legacy(left,'0.12.0'),legacy(right,'0.12.0'),portable);
assert.equal(previous.status,0);
const previous_fixture_sha256=digest(previous.stdout);
assert.equal(previous_fixture_sha256,'27280262b007d6fe9c207ea655a84a51844eb394b4404ebaa42ad16399af6e40');
const compact=check(left,right,portable,'--summary');
assert.equal(compact.status,0);
const brief=JSON.parse(compact.stdout);
for(const version of ['0.13.0','0.14.0','0.15.0','0.16.0','0.17.0']){
  const last=check(legacy(left,version),legacy(right,version),portable);
  assert.equal(last.status,0);
  assert.deepEqual({...JSON.parse(last.stdout),page_sha256:r.page_sha256,board_sha256:r.board_sha256},r);
}
const sourceLine=(await pageTab('source')).line;
const source_check=JSON.parse(sourceLine);
assert.deepEqual(source_check.summary,brief.schematic);
assert.deepEqual([source_check.source_sha256,source_check.engineering_gate,source_check.source_bytes,
  source_check.source_components,source_check.observed_units,source_check.unobserved_components,
  source_check.issue_count,source_check.issues.length,source_check.truncated],
  [source_sha256,'blocked',Buffer.byteLength(pageSource),72,38,34,32,12,true]);
const counts={match:0,mismatch:0,absent:0,empty:0,host_unknown:0};
assert.deepEqual(source_check.fields,{device:{...counts,match:37,empty:1},symbol:{...counts,match:30,absent:8},
  footprint:{...counts,match:15,absent:23}});
const totals={declared_match:37,declared_mismatch:0,unresolved:1,host_unknown:0,direct_conflict:0,missing_direct_match:8};
assert.deepEqual(source_check.declarations,{symbol:totals,footprint:{...totals,declared_match:23,
  declared_mismatch:14,direct_conflict:14,missing_direct_match:23}});
const rows=pageSource.split(/\r?\n/u);
const header=n=>JSON.parse(rows[n-1].split('||')[0].replace(/^\uFEFF/u,''));
const body=n=>JSON.parse(rows[n-1].slice(rows[n-1].indexOf('||')+2,-1));
const {sample,...inventory}=source_check.unobserved;
assert.deepEqual(inventory,{net_flags:33,sheet_symbols:1,other_symbols:0,unresolved:0,
  global_name:{absent:13,null_value:13,empty:0,text:7,invalid:0},
  direct_vs_device:{match:0,mismatch:7,unknown:26},direct_vs_name:{match:7,mismatch:0,unknown:26},
  name_vs_device:{match:4,mismatch:7,unknown:22},conflicts:7,truncated:false});
assert.equal(sample.length,7);
for(const f of sample){
  const component=header(f.component_line).id,decl=body(f.device_meta_line).attributes;
  const net=f.component_line===3024?'+5V':'VCC';
  assert.deepEqual([decl.Symbol,decl['Global Net Name'],body(f.symbol_meta_line).docType,header(f.part_line).id],
    [body(f.symbol_line).value,net,18,body(f.component_line).partId]);
  for(const [n,key] of [[f.global_line,'Global Net Name'],[f.name_line,'Name']])
    assert.deepEqual([body(n).parentId,body(n).key,body(n).value],[component,key,'3V3']);
  assert.deepEqual(f.in_emitted_nets,{global:true,name:true,device:net==='+5V'});
}
assert.equal(sample.filter(f=>f.component_line===3024).length,1);
let source_trace,pin_trace;
for(const cli of [standard,portable]){
  const verify=(raw,hash,...args)=>spawnSync(process.execPath,[cli,'--require-page-source',hash,...args],
    {input:left+'\n'+raw,encoding:'utf8',windowsHide:true});
  const ok=verify(pageSource,source_sha256);
  assert.deepEqual([ok.status,ok.stdout,ok.stderr],[0,sourceLine+'\n','']);
  const old=spawnSync(process.execPath,[cli,'--require-page-source',source_sha256,'--trace-pins'],
    {input:legacy(left,'0.15.0')+'\n'+pageSource,encoding:'utf8',windowsHide:true});
  assert.deepEqual([old.status,digest(old.stdout)],[0,'ad857110c4d1085f07fdc2368af30a1eab79f5230e3ff349fe6976a734bac979']);
  const traced=verify(pageSource,source_sha256,'--trace');
  assert.deepEqual([traced.status,traced.stderr],[0,'']);
  const trace=JSON.parse(traced.stdout);
  assert.deepEqual([trace.kind,trace.canonical_receipt_sha256,trace.inheritance,trace.page_line,trace.locators.length],
    ['page-source-trace',r.page_sha256,'unknown',2648,38]);
  assert.deepEqual(trace.declarations,source_check.declarations);
  assert.equal(body(trace.page_line).uuid,page);
  for(const [i,t] of trace.locators.entries()){
    const c=observed[i];
    assert.deepEqual([t.unit_index,header(t.component_line).id,body(t.component_line).partId,
      body(t.designator_line).value,body(t.unique_id_line).value],[i+1,c.primitive_id,c.subpart_name,c.designator,c.unique_id]);
    assert.deepEqual(Object.values(t.host_vs_enet),Array(3).fill('equal-uuid'));
    for(const field of ['device','symbol','footprint']){
      const ref=t[field],key=field[0].toUpperCase()+field.slice(1);
      if(ref.attr_line){
        const attr=body(ref.attr_line);
        assert.deepEqual([attr.parentId,attr.key],[c.primitive_id,key]);
        if(ref.document_line)assert.equal(body(ref.document_line).uuid,attr.value);
      }
      if(ref.declared_document_line){
        assert.equal(body(ref.declared_document_line).uuid,body(t.device.meta_line).attributes[key]);
        if(field==='symbol')assert.equal(header(ref.part_line).id,c.subpart_name);
      }
    }
  }
  const selected=trace.locators.filter((_,i)=>['U1','H2'].includes(observed[i].designator))
    .map(t=>[t.component_line,t.symbol.part_line,t.footprint.declared_document_line,t.footprint.attr_line])
    .sort(([a],[b])=>a-b);
  assert.deepEqual(selected,[[2683,602,2070,null],[2694,603,2070,null],[2705,604,2070,null],[2716,605,2070,null],[3164,320,1335,null]]);
  const evidence={sha256:digest(traced.stdout),bytes:Buffer.byteLength(traced.stdout),selected,units:trace.locators.length};
  source_trace??=evidence;
  assert.deepEqual(evidence,source_trace);
  const detail=verify(pageSource,source_sha256,'--trace-pins');
  assert.deepEqual([detail.status,detail.stderr],[0,'']);
  const {pin_trace:groups,kind,...base}=JSON.parse(detail.stdout);
  assert.deepEqual({...base,kind:trace.kind},trace);
  assert.deepEqual([kind,groups.length],['page-source-pin-trace',38]);
  let selectedPins=0;
  for(const [i,g] of groups.entries()){
    const c=observed[i],ref=trace.locators[i].symbol;
    assert.deepEqual([g.unit_index,g.source,g.extra_pins,header(g.part_line).id,g.pins.length],
      [i+1,ref.attr_line?'direct':'declared',0,c.subpart_name,c.pins.length]);
    if(['U1','H2'].includes(c.designator))selectedPins+=g.pins.length;
    for(const [j,p] of g.pins.entries()){
      const host=c.pins[j],id=header(p.pin_line).id;
      assert.deepEqual([p.pin_index,p.number,p.name,header(p.pin_line).type,body(p.pin_line).partId,c.primitive_id+'-'+id],
        [j+1,'match','match','PIN',c.subpart_name,host.primitive_id]);
      for(const [n,key,value] of [[p.name_line,'Pin Name',host.name],[p.number_line,'Pin Number',host.number]]){
        const attr=body(n);
        assert.deepEqual([header(n).type,attr.parentId,attr.partId,attr.key,attr.value],['ATTR',id,c.subpart_name,key,value]);
      }
    }
  }
  const stats={sha256:digest(detail.stdout),bytes:Buffer.byteLength(detail.stdout),selectedPins,
    pins:groups.flatMap(g=>g.pins).length,direct_units:groups.filter(g=>g.source==='direct').length};
  assert.deepEqual([stats.selectedPins,stats.pins,stats.direct_units],[69,173,30]);
  pin_trace??=stats;
  assert.deepEqual(stats,pin_trace);
  const other=pageSource.replaceAll(page,'wrong-page');
  for(const error of [verify(pageSource+' ',source_sha256),verify(other,digest(other))])
    assert.deepEqual([error.status,error.stdout,JSON.parse(error.stderr)],[1,'',{state:'rejected',engineering_verified:false}]);
}
assert.deepEqual([brief.matched_components,brief.matched_units,brief.matched_pins,brief.multiple_pads,
  brief.schematic.matching_names,brief.pcb.pads.same_named,brief.pcb.pads.both_empty],[35,38,173,2,173,172,3]);
assert.deepEqual(brief.membership,r.membership);
const selected=check(left,right,standard,'--module','U1','H2');
const reversed=check(left,right,portable,'--module','H2','U1');
assert.deepEqual([selected.status,reversed.status,selected.stderr,reversed.stderr],[0,0,'','']);
assert.equal(selected.stdout,reversed.stdout);
const report=JSON.parse(selected.stdout),s=report.summary;
assert.deepEqual([report.kind,report.scope,report.engineering_gate,report.engineering_verified,
  report.design_wide_coverage,report.physical_mapping,report.common_revision,report.host_authenticated],
  ['page-board-module','emitted-only','blocked',false,'unverified','not-run','unknown',false]);
assert.deepEqual([report.page_sha256,report.board_sha256,report.schematic_enet_sha256,report.pcb_enet_sha256],
  [r.page_sha256,r.board_sha256,brief.schematic.sha256,brief.pcb.sha256]);
assert.deepEqual([s.components,s.units,s.pins,s.internal_nets,s.boundary_nets,s.boundary_pins,
  s.external_endpoints,s.empty_pins,s.conflict_nets,s.singleton_nets],[2,5,69,8,32,53,83,0,0,0]);
assert.deepEqual(report.components.map(c=>c.units.length).sort(),[1,4]);
assert.equal(report.nets.length,40);
for(const n of report.nets)assert.deepEqual(n.schematic,n.pcb);
const module_check={summary:s,sha256:digest(selected.stdout),bytes:Buffer.byteLength(selected.stdout)};
let reference_check;
if(withReference){
  const {line,sha256}=readReference();
  const run=(a,b,cli=portable)=>check(a,right+'\n'+b,cli,'--module-reference',sha256,'U1','H2');
  const verified=run(left,line);
  assert.equal(verified.status,0);
  assert.ok(verified.stdout===run(left,line,standard).stdout);
  assert.ok(isDeepStrictEqual(JSON.parse(verified.stdout),{...report,
    reference:{sha256,state:'matching-observations',producer_authenticated:false}}));
  // The union of pin numbers, both netlists, totals and per-unit sizes are unchanged.
  const wrong=JSON.parse(left);
  const [a,b]=wrong.receipt.items.map(i=>i.component).filter(c=>c.designator==='U1' && c.pins.length===4);
  [a.pins,b.pins]=[b.pins,a.pins];
  const swapped=JSON.stringify(wrong);
  const baseline=check(swapped,right,portable,'--module','U1','H2');
  assert.equal(baseline.status,0);
  assert.deepEqual(JSON.parse(baseline.stdout).summary,s);
  const manifestBytes=readManifest(),{profile}=JSON.parse(manifestBytes);
  const extraPage=addOtherPage(left,profile),extraBoard=addOtherPage(right,profile);
  // The module reference omits page membership. Only the pinned manifest rejects this pair.
  assert.equal(check(extraPage,extraBoard+'\n'+line,portable,'--module-reference',sha256,'U1','H2').status,0);
  const joint=(pageLine,boardLine,cli)=>check(pageLine,boardLine+'\n'+line+'\n'+manifestBytes,cli,
    '--manifest',manifest_sha256,'--module-reference',sha256,'U1','H2');
  const combined=joint(left,right,portable),dev=joint(left,right,standard);
  assert.ok([combined,dev].every(out=>out.status===0 && out.stderr==='') && combined.stdout===dev.stdout);
  const {manifest,...module}=JSON.parse(combined.stdout);
  assert.ok(isDeepStrictEqual(module,JSON.parse(verified.stdout)));
  assert.ok(isDeepStrictEqual(manifest,{sha256:manifest_sha256,state:'matching-declarations',board_pages:1,
    other_pages:1,simulations:2,unassigned_pcbs:2,board_id_observed:false,source_files_checked:false,producer_authenticated:false}));
  for(const failure of [run(swapped,line),run(left,line+' '),
    ...[standard,portable].flatMap(cli=>[joint(extraPage,extraBoard,cli),joint(swapped,right,cli)])]){
    assert.ok(failure.status===1 && failure.stdout==='' &&
      isDeepStrictEqual(JSON.parse(failure.stderr),{state:'rejected',engineering_verified:false}));
  }
  // Compare process costs for the two checks. Separate mode also emits a page/board summary.
  const separate=()=>[check(left,right+'\n'+manifestBytes,portable,'--manifest',manifest_sha256),run(left,line)];
  const together=()=>[joint(left,right,portable)];
  const expected=[separate(),[combined]];
  assert.ok(isDeepStrictEqual(JSON.parse(expected[0][0].stdout).manifest,manifest));
  const process_ms=compareProcesses(separate,together,expected,11);
  reference_check={sha256,bytes:Buffer.byteLength(line),stdout_sha256:digest(verified.stdout),
    joint:{manifest_sha256,stdout_sha256:digest(combined.stdout),bytes:Buffer.byteLength(combined.stdout),
      extra_page_rejected:true,swapped_units_rejected:true,process_ms},
    swapped_units_rejected:true,changed_bytes_rejected:true,independent_capture:false};
}
// One warm-up + eleven rounds per menu. Reuse the tabs, rotate order, exclude test assertions.
const menus=[
  ['private_page',pageTab,null,left],['private_pcb',pcbTab,null,right],['source',pageTab,null,sourceLine],
  ['local_page',pageTab,brief.schematic],['local_pcb',pcbTab,brief.pcb],['joint',simulatedTab(false,true)]
];
const menu_ms={};
for(let i=0;i<12;i++){
  for(let j=0;j<menus.length;j++){
    const [key,tab,expected,raw]=menus[(i+j)%menus.length];
    const {line,elapsed}=await tab(key==='joint'?brief:key==='source'?'source':!!expected);
    if(expected){
      const data=JSON.parse(line);
      assert.equal(data.source_sha256,expected.sha256);
      assert.deepEqual(data.summary,expected);
    }else if(key!=='joint')assert.ok(line===raw);
    const row=menu_ms[key]??={bytes:Buffer.byteLength(line),sha256:digest(line),samples:[]};
    assert.equal(digest(line),row.sha256);
    if(i)row.samples.push(elapsed);
  }
}
for(const row of Object.values(menu_ms))row.median=row.samples.toSorted((a,b)=>a-b)[5];
const times=[[],[],[],[]];
for(let i=0;i<12;i++){
  for(let j=0;j<times.length;j++){
    const k=(i+j)%times.length;
    const start=performance.now();
    const actual=check(left,right,k?portable:standard,...(k===2?['--summary']:k===3?['--module','U1','H2']:[]));
    const elapsed=performance.now()-start;
    assert.equal(actual.status,0);
    assert.ok(actual.stdout===(k===2?compact:k===3?selected:result).stdout && actual.stderr==='');
    if(i)times[k].push(elapsed);
  }
}
console.log(JSON.stringify({schema_version:1,kind:'m41-offline-browser-simulation',extension_sha256,probe_sha256,
  menu_ms,source_check,source_trace,pin_trace,legacy_fixture_sha256,previous_fixture_sha256,module_check,reference_check,
  portable_sha256:digest(readFileSync(portable)),summary_sha256:digest(compact.stdout),
  bytes:[Buffer.byteLength(result.stdout),Buffer.byteLength(compact.stdout)],summary:brief,
  process_ms:{order:['standard','portable','portable-summary','portable-module'],node:process.version,samples:times},
  simulated_tree:true,online_host_tested:false,engineering_verified:false,physical_mapping:r.physical_mapping,
  common_revision:r.common_revision,line_bytes:[Buffer.byteLength(left),Buffer.byteLength(right)],
  cli_sha256:createHash('sha256').update(result.stdout).digest('hex'),matched:r.matched.length,units:matched.length,
  matching_pin_names:names,marked:3,double_pad_numbers:2,pads:pins.flatMap(p=>p.pad_indices).length,membership:r.membership,rejected_cases:3}));
}
