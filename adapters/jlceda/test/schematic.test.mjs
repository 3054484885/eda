import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile,writeFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {OPERATIONS} from '../build/probe.js';
import {PROJECT_TREE_SOURCE} from '../build/project-tree.js';
import {SCHEMATIC_SOURCE,SCHEMATIC_DOCS,SCHEMATIC_RETURNS,SCHEMATIC_ASYNC,checkSchematicRequest,validateSchematic,observeSchematic,observeGeneratedSchematic} from '../build/schematic.js';

const clone=v=>structuredClone(v);
const request={session:'17',project_uuid:'project-1',page_uuid:'page-1',cli_version:'4.1.117.3627a1cf'};
const page=(uuid='page-1')=>({itemType:'Schematic Page',uuid,name:uuid,parentSchematicUuid:'sch-1'});
const project=()=>({itemType:'Project',uuid:'project-1',name:'Synthetic',friendlyName:'Synthetic',data:[{itemType:'Schematic',uuid:'sch-1',name:'Power',parentProjectUuid:'project-1',page:[page(),page('page-2')]}]});
const pin=(id,number,no_connected=null)=>({primitive_id:id,number,name:'pin-'+number,no_connected});
const component=()=>({primitive_id:'part-1',component_type:'part',designator:'U1',name:null,unique_id:null,manufacturer_id:null,sub_part:'A',symbol:{libraryUuid:'lib',uuid:'symbol'},footprint:null,pins:[pin('pin-a','1'),pin('pin-b','1',true),pin('pin-c','',false)]});
const sample=()=>({project:project(),project_ready:'ready',page:page(),document_ready:'ready',components:[component()],netlist_text:'{"components":[]}'});
const payload=()=>({schema_version:1,project_uuid:'project-1',page_uuid:'page-1',before:sample(),after:sample()});
const raw=value=>({transport:'completed',exit_code:0,stdout:JSON.stringify({ok:true,value}),stderr:'',error:null,duration_ms:1});
const execute=context=>vm.runInNewContext(`(async()=>{${SCHEMATIC_SOURCE}})()`,context);

function runtime(s=sample()) {
  const calls=[];const hit=(name,value)=>async()=>{calls.push(name);return value;};
  const getters=(data,map)=>Object.fromEntries(Object.entries(map).map(([method,field])=>[method,()=>{calls.push(method);return data[field]===null?undefined:data[field];}]));
  const parts=s.components.map(c=>({...getters(c,{getState_PrimitiveId:'primitive_id',getState_ComponentType:'component_type',getState_Designator:'designator',getState_Name:'name',getState_UniqueId:'unique_id',getState_ManufacturerId:'manufacturer_id',getState_SubPartName:'sub_part',getState_Symbol:'symbol',getState_Footprint:'footprint'}),
    getAllPins:async()=>{calls.push('pins');return c.pins.map(p=>getters(p,{getState_PrimitiveId:'primitive_id',getState_PinNumber:'number',getState_PinName:'name',getState_NoConnected:'no_connected'}));}}));
  return {calls,parts,context:{eda:{dmt_Project:{getCurrentProjectInfo:hit('project',s.project),getReadyState:hit('project-ready','ready')},
    dmt_Schematic:{getCurrentSchematicPageInfo:hit('page',s.page)},dmt_EditorControl:{getDocumentReadyState:hit('doc-ready','ready')},
    sch_PrimitiveComponent:{getAll:async(type,all)=>{calls.push('components');assert.equal(type,'part');assert.equal(all,false);return parts;}},
    sch_Netlist:{getNetlist:async type=>{calls.push('netlist');assert.equal(type,'JLCEDA');return s.netlist_text;}}},__CLI__:{args:request}}};
}

test('schematic compiled template and exact sync/async method documentation are versioned',async()=>{
  const t=JSON.parse(await readFile('../../knowledge/config/jlceda-schematic-template-v1.json','utf8'));
  assert.equal(t.source,SCHEMATIC_SOURCE);assert.deepEqual(t.documentation,SCHEMATIC_DOCS);assert.deepEqual(t.returns,SCHEMATIC_RETURNS);assert.deepEqual(t.async,SCHEMATIC_ASYNC);
});
test('fixed current-page read projects instance getters and unknown NC without opening pages',async()=>{
  const r=runtime(),v=await execute(r.context),s=validateSchematic(v,request);
  assert.deepEqual(JSON.parse(JSON.stringify(v)),payload());assert.equal(s.component_count,1);assert.equal(s.pin_count,3);assert.equal(s.unknown_no_connected_count,1);assert.equal(s.empty_pin_number_count,1);
  assert.deepEqual(s.expected_page_uuids,['page-1','page-2']);assert.deepEqual(s.unobserved_page_uuids,['page-2']);assert.equal(s.physical_pin_coverage,'not-established');assert.equal(s.network_verification,'not-run');
  assert.equal(r.calls.filter(x=>x==='components').length,4);assert.equal(r.calls.filter(x=>x==='pins').length,4);assert.equal(r.calls.filter(x=>x==='project').length,4);assert.equal(r.calls.filter(x=>x==='page').length,4);
});
test('empty current-page inventory and absent optional metadata remain explicit, netlist is opaque',async()=>{
  const s=sample();s.components=[];s.netlist_text='';const v=await execute(runtime(s).context);assert.equal(validateSchematic(v,request).netlist_state,'unavailable');assert.equal(validateSchematic(v,request).whole_project_coverage,'not-established');
  const q=payload();q.before.netlist_text='not a JSON netlist';q.after=clone(q.before);assert.equal(validateSchematic(q,request).netlist_state,'captured-unparsed');
});
test('missing instances/getters/required data, raw pin objects and wrong focus fail closed',async()=>{
  for(const mutate of [r=>r.parts[0].getState_Name=undefined,r=>r.parts[0].getState_Name=()=>NaN,r=>r.parts[0].getState_Footprint=()=>Infinity,
    r=>r.parts[0].getState_PrimitiveId=()=>undefined,r=>r.parts[0].getAllPins=undefined,
    r=>r.parts[0].getAllPins=async()=>[pin('p','1')],r=>r.parts[0].getAllPins=async()=>undefined,
    r=>r.context.eda.dmt_Schematic.getCurrentSchematicPageInfo=async()=>page('other'),r=>r.context.eda.dmt_EditorControl.getDocumentReadyState=async()=> 'loading',
    r=>r.context.eda.sch_PrimitiveComponent.getAll=async()=>undefined,r=>r.context.eda.sch_Netlist.getNetlist=async()=>undefined]) {
    const r=runtime();mutate(r);await assert.rejects(execute(r.context));
  }
});
test('final focus/readiness fences and copied mutable library metadata detect changing samples',async()=>{
  const r=runtime();let n=0;r.context.eda.dmt_Schematic.getCurrentSchematicPageInfo=async()=>++n===4?page('other'):page();await assert.rejects(execute(r.context));
  const q=runtime();n=0;q.context.eda.dmt_Project.getReadyState=async()=>++n===4?'loading':'ready';await assert.rejects(execute(q.context));
  const s=sample(),p=runtime(s);n=0;p.context.eda.sch_Netlist.getNetlist=async()=>{if(++n===1)s.components[0].symbol.uuid='changed';return s.netlist_text;};
  await assert.rejects(execute(p.context),/Component inventory changed during netlist export/);
});
test('netlist-triggered persistent designator or unique-ID changes fail before a second export',async()=>{
  for(const field of ['designator','unique_id']){
    const s=sample(),r=runtime(s);let exports=0;const logs=[];
    r.context.console={log:(...args)=>logs.push(args)};
    r.context.eda.sch_Netlist.getNetlist=async()=>{exports++;s.components[0][field]='changed';return s.netlist_text;};
    await assert.rejects(execute(r.context),/Component inventory changed during netlist export; no retry/);
    assert.equal(exports,1);assert.equal(r.calls.filter(x=>x==='components').length,2);
    assert.equal(logs[0][0],'SCHEMATIC_INVENTORY_CHANGED_DURING_NETLIST');
    const evidence=JSON.parse(logs[0][1]);assert.notEqual(evidence.before[0][field],evidence.after[0][field]);
  }
});
test('post-export read obtains new component instances instead of reusing stale getters',async()=>{
  const before=runtime(),changed=sample();changed.components[0].designator='U9';const fresh=runtime(changed);let calls=0,exports=0;
  before.context.console={log:()=>{}};
  before.context.eda.sch_PrimitiveComponent.getAll=async()=>++calls===1?before.parts:fresh.parts;
  before.context.eda.sch_Netlist.getNetlist=async()=>{exports++;return sample().netlist_text;};
  await assert.rejects(execute(before.context),/Component inventory changed during netlist export/);
  assert.equal(calls,2);assert.equal(exports,1);
});

test('export-only changes in component or pin enumeration order do not imply identity changes',async()=>{
  const s=sample(),second=component();second.primitive_id='part-2';second.designator='U2';s.components.push(second);
  const r=runtime(s);let calls=0;
  r.context.eda.sch_PrimitiveComponent.getAll=async()=>++calls%2===0?[...r.parts].reverse():r.parts;
  r.context.eda.sch_Netlist.getNetlist=async()=>{for(const c of s.components)c.pins.reverse();return s.netlist_text;};
  const value=await execute(r.context);assert.equal(validateSchematic(value,request).component_count,2);
  assert.equal(calls,4);
});

test('same designator and stacked pin numbers are preserved; pin IDs scoped to component',()=>{
  const v=payload(),c=component();c.primitive_id='part-2';v.before.components.push(c);v.after=clone(v.before);const s=validateSchematic(v,request);
  assert.equal(s.component_count,2);assert.equal(s.pin_count,6);assert.equal(s.unknown_no_connected_count,2);
});
test('tree membership, parent/name, duplicate identity, pin types and library ambiguity reject',()=>{
  for(const mutate of [s=>s.page.uuid='other',s=>s.page.name='conflict',s=>s.page.parentSchematicUuid='other',s=>s.project.data=[],s=>s.components.push(clone(s.components[0])),
    s=>s.components[0].pins.push(clone(s.components[0].pins[0])),s=>s.components[0].pins[0].no_connected=0,s=>s.components[0].pins[0].number=1,
    s=>s.components[0].symbol.uuid='',s=>s.components[0].symbol.unknown='extra',s=>s.components[0].manufacturer_id=7,s=>s.components[0].component_type='netflag',
    s=>s.components[0].pins[0].name=null,s=>s.components[0].extra='uncontracted',s=>delete s.components[0].footprint]) {
    const v=payload();mutate(v.before);v.after=clone(v.before);assert.throws(()=>validateSchematic(v,request));
  }
  const v=payload();v.schema_version=true;assert.throws(()=>validateSchematic(v,request));
  for(const patch of [{page_uuid:1},{page_uuid:'page-1\n'},{session:'17\n'},{cli_version:'4.1'}])assert.throws(()=>checkSchematicRequest({...request,...patch}));
});

function runner(change=()=>{}) {
  const calls=[];
  const invoke=async(_binary,args)=>{
    calls.push([...args]);const op=Object.entries(OPERATIONS).find(([,v])=>JSON.stringify(v)===JSON.stringify(args))?.[0];let result;
    if(op){let value;if(op==='version')return {transport:'completed',exit_code:0,stdout:'JLCEDA Pro '+request.cli_version,stderr:'',error:null,duration_ms:1};
      if(op==='doctor')value={connected:true,versionMatch:true};else if(op==='sessions')value=[{sessionId:'17'}];
      else if(op==='project')value={callPath:'dmt_Project',methods:[{name:'getCurrentProjectInfo'},{name:'getReadyState'}]};
      else if(op==='schematic')value={callPath:'dmt_Schematic',methods:[]};else if(op==='board')value={callPath:'dmt_Board',methods:[]};
      else value={query:args.at(-1),total:0,matches:[]};result=raw(value);
    }else if(args[0]==='invoke'&&args[4]===PROJECT_TREE_SOURCE)result=raw({schema_version:1,project_uuid:'project-1',ready_before:'ready',ready_after:'ready',before:project(),after:project()});
    else if(args[0]==='invoke')result=raw(payload());
    else {const i=SCHEMATIC_DOCS.findIndex(v=>JSON.stringify(v)===JSON.stringify(args));assert.notEqual(i,-1);result=raw({returns:{type:SCHEMATIC_RETURNS[i]},isAsync:SCHEMATIC_ASYNC[i]});}
    return change(args,result)??result;
  };return {invoke,calls};
}
test('complete adapter emits independently consumable serialized JSON with fixed docs and one read',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'schematic-'));try{
    const bin=join(dir,'cli');await writeFile(bin,'synthetic');const r=runner(),report=await observeSchematic(bin,request,1000,r.invoke);
    assert.equal(report.state,'observed',report.error);assert.equal(report.summary.pin_count,3);assert.equal(r.calls.filter(a=>a[0]==='invoke').length,2);
    assert.deepEqual(Object.keys(report.tree_report.request).sort(),['cli_version','project_uuid','session']);
    const output=resolve('../../.runtime/jlceda-r4-ci');await mkdir(output,{recursive:true});await writeFile(join(output,'synthetic-schematic-report.json'),JSON.stringify(report,null,2)+'\n');
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('disconnect, wrong doc async/signature, changed focus, malformed transport and timeout do not retry',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'schematic-fail-'));try{
    const bin=join(dir,'cli');await writeFile(bin,'synthetic');
    for(const kind of ['disconnect','docs','async','focus','transport','timeout']){
      const r=runner((a,result)=>{
        if(kind==='disconnect'&&a[0]==='doctor')return raw({connected:false,versionMatch:true});
        if(kind==='docs'&&JSON.stringify(a)===JSON.stringify(SCHEMATIC_DOCS[1]))return raw({returns:{type:'other'},isAsync:true});
        if(kind==='async'&&JSON.stringify(a)===JSON.stringify(SCHEMATIC_DOCS[5]))return raw({returns:{type:SCHEMATIC_RETURNS[5]},isAsync:true});
        if(a[0]==='invoke'&&a[4]===SCHEMATIC_SOURCE){if(kind==='timeout')return {...result,transport:'timeout',exit_code:null};if(kind==='transport')return {...result,stdout:'not-json'};
          if(kind==='focus'){const v=payload();v.before.page.uuid='other';return raw(v);}}
      });const report=await observeSchematic(bin,request,1000,r.invoke);assert.equal(report.state,'incomplete');assert.equal(report.summary,null);
      if(['disconnect','docs','async'].includes(kind))assert.equal(report.invocation,null);if(['timeout','transport'].includes(kind))assert.equal(report.invocation.value,null);
      assert.ok(r.calls.filter(a=>a[0]==='invoke'&&a[4]===SCHEMATIC_SOURCE).length<=1);
    }
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('schematic CLI preserves existing output and rejects bad budget, identity or arbitrary source',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'schematic-cli-'));try{
    const bin=join(dir,'unused.exe'),output=join(dir,'existing.json');await writeFile(bin,'must not execute');await writeFile(output,'preserve');
    const base=['build/schematic-cli.js','--cli',bin,'--output',output,'--session','17','--project-uuid','project-1','--page-uuid','page-1','--cli-version',request.cli_version];
    const p=spawnSync(process.execPath,base,{encoding:'utf8'});assert.equal(p.status,1);assert.match(p.stderr,/EEXIST/);assert.equal(await readFile(output,'utf8'),'preserve');
    const invalidPlan=join(dir,'invalid-plan.json');await writeFile(invalidPlan,'{}');
    for(const extra of [['--timeout-ms','1'],['--code','return 1;'],['--page-uuid','other'],['--plan',invalidPlan]]){
      const args=[...base];args[args.indexOf('--output')+1]=join(dir,'fresh.json');const q=spawnSync(process.execPath,[...args,...extra],{encoding:'utf8'});assert.equal(q.status,1);await assert.rejects(readFile(join(dir,'fresh.json')));
    }
  }finally{await rm(dir,{recursive:true,force:true});}
});


test('plan-aware host consumer retains raw export, rejects stable divergence and never retries failures',async()=>{
 const plan=JSON.parse(await readFile('../../examples/jlceda/schematic-source-v1.json','utf8'));
 const {generateSchematicSource}=await import('../build/schematic-source.js');
 const atoms=generateSchematicSource(plan).atoms,components={};
 for(const c of plan.components){
  const parent=atoms.find(a=>a.type==='ATTR'&&a.data.key==='Designator'&&a.data.value===c.designator).data.parentId;
  const props=Object.fromEntries(atoms.filter(a=>a.type==='ATTR'&&a.data.parentId===parent).map(a=>[a.data.key,a.data.value]));
  components[props['Unique ID']]={props,pinInfoMap:Object.fromEntries(plan.symbols.find(s=>s.id===c.symbol).pins.map(p=>[p.number,{name:p.name,number:p.number,net:plan.nets.find(n=>n.pins.some(ep=>ep.component===c.id&&ep.pin===p.number)).name,props:{}}]))};
 }
 const dir=await mkdtemp(join(tmpdir(),'schematic-plan-'));
 try{
  const bin=join(dir,'cli');await writeFile(bin,'synthetic');
  for(const mode of ['match','different','unavailable','timeout']){
   const data=clone(components);if(mode==='different')Object.values(data)[0].props.Designator='changed';
   const text=mode==='unavailable'?'':JSON.stringify({version:'2.0.0',components:data,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});
   const r=runner((a,result)=>{if(a[0]==='invoke'&&a[4]===SCHEMATIC_SOURCE){if(mode==='timeout')return {...result,transport:'timeout',exit_code:null};const v=payload();v.before.netlist_text=text;v.after=clone(v.before);return raw(v);}});
   const report=await observeGeneratedSchematic(bin,request,plan,1000,r.invoke);
   assert.equal(report.state,{match:'matching-candidate',different:'different',unavailable:'not-comparable',timeout:'incomplete'}[mode]);
   assert.equal(r.calls.filter(a=>a[0]==='invoke'&&a[4]===SCHEMATIC_SOURCE).length,1);
   if(mode==='timeout')assert.equal(report.comparison,null);
   else assert.equal(report.observation.invocation.value.before.netlist_text,text);
   assert.equal(report.persistence_verification,'not-run');
  }
  const r=runner();await assert.rejects(observeGeneratedSchematic(bin,request,{},1000,r.invoke));assert.equal(r.calls.length,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});


test('observed local symbol and explicit unassigned footprint remain raw metadata, not physical coverage',()=>{
 const v=payload();v.before.components[0].symbol.libraryUuid='';v.before.components[0].footprint={uuid:''};v.after=clone(v.before);
 assert.equal(validateSchematic(v,request).physical_pin_coverage,'not-established');
 for(const footprint of [{uuid:'other'},{},{uuid:'',libraryUuid:''},{uuid:'',extra:1}]){
  const q=clone(v);q.before.components[0].footprint=footprint;q.after=clone(q.before);assert.throws(()=>validateSchematic(q,request));
 }
 const q=clone(v);q.before.components[0].symbol={uuid:''};q.after=clone(q.before);assert.throws(()=>validateSchematic(q,request));
});
