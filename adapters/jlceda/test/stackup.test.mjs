import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile,writeFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {OPERATIONS} from '../build/probe.js';
import {PROJECT_TREE_SOURCE} from '../build/project-tree.js';
import {STACKUP_SOURCE,STACKUP_DOCS,STACKUP_RETURNS,checkStackRequest,validateStackup,observeStackup} from '../build/stackup.js';

const clone=v=>structuredClone(v);
const request={session:'17',project_uuid:'project-1',pcb_uuid:'pcb-1',cli_version:'4.1.117.3627a1cf'};
const project=()=>({itemType:'Project',uuid:'project-1',name:'Synthetic',friendlyName:'Synthetic',data:[{itemType:'PCB',uuid:'pcb-1',name:'PCB',parentProjectUuid:'project-1'}]});
const layer=(layerId,kind,zIndex,layerType=kind==='copper'?'SIGNAL':'DIELECTRIC')=>({layerId,layerName:String(layerId),layerType,kind,material:kind==='copper'?'Cu':'FR4',thickness:kind==='copper'?0.035:0.45,permittivity:kind==='copper'?0:4.2,lossTangent:0.02,isKeepIsland:false,zIndex});
function sample(){return {project:project(),project_ready:'ready',pcb:clone(project().data[0]),document_ready:'ready',
  layers:[{id:1,name:'Top',type:'SIGNAL',layerStatus:1},{id:15,name:'Hidden',type:'SIGNAL',layerStatus:2},{id:16,name:'Plane',type:'PLANE',layerStatus:1},{id:2,name:'Bottom',type:'SIGNAL',layerStatus:1},{id:17,name:'Unused',type:'SIGNAL',layerStatus:0}],
  stackup:{unit:'mm',totalThickness:1.6,layers:[layer(1,'copper',0),layer(101,'dielectric',1),layer(15,'copper',2),layer(102,'dielectric',3),layer(16,'copper',4,'PLANE'),layer(103,'dielectric',5),layer(2,'copper',6)]}};}
const payload=()=>({schema_version:1,project_uuid:'project-1',pcb_uuid:'pcb-1',before:sample(),after:sample()});
const raw=value=>({transport:'completed',exit_code:0,stdout:JSON.stringify({ok:true,value}),stderr:'',error:null,duration_ms:1});

test('stack template and documentation are exactly versioned; four layers includes hidden and plane',async()=>{
  const c=JSON.parse(await readFile('../../knowledge/config/jlceda-stackup-template-v1.json','utf8'));
  assert.equal(c.source,STACKUP_SOURCE);assert.deepEqual(c.documentation,STACKUP_DOCS);assert.deepEqual(c.returns,STACKUP_RETURNS);
  const summary=validateStackup(payload(),request);
  assert.equal(summary.copper_layer_count,4);assert.deepEqual(summary.active_copper_layer_ids,[1,15,16,2]);assert.equal(summary.material_properties,'unverified');
});

function runtime(current=sample()){
  const calls=[];const hit=(name,value)=>async()=>{calls.push(name);return value;};
  return {calls,context:{eda:{dmt_Project:{getCurrentProjectInfo:hit('project',current.project),getReadyState:hit('project-ready','ready')},
    dmt_Pcb:{getCurrentPcbInfo:hit('pcb',current.pcb)},dmt_EditorControl:{getDocumentReadyState:hit('doc-ready','ready')},
    pcb_Layer:{getAllLayers:hit('layers',current.layers),getStackup:hit('stack',current.stackup)}},__CLI__:{args:request}}};
}
const execute=context=>vm.runInNewContext(`(async()=>{${STACKUP_SOURCE}})()`,context);
test('fixed stack host performs reads and captures independent samples, no create/open/activate',async()=>{
  const r=runtime();const value=await execute(r.context);assert.equal(validateStackup(value,request).copper_layer_count,4);
  assert.deepEqual(r.calls,Array(2).fill(['project','project-ready','pcb','doc-ready','layers','stack','pcb','project','doc-ready','project-ready']).flat());
});
test('wrong focus, unloaded PCB, missing API or undefined data stops dependent sampling',async()=>{
  for(const change of [r=>r.context.eda.dmt_Pcb.getCurrentPcbInfo=async()=>({...sample().pcb,uuid:'other'}),r=>r.context.eda.dmt_EditorControl.getDocumentReadyState=async()=> 'notLoaded',r=>r.context.eda.pcb_Layer.getStackup=undefined,r=>r.context.eda.pcb_Layer.getAllLayers=async()=>undefined]){
    const r=runtime();change(r);await assert.rejects(execute(r.context));assert.equal(r.calls.filter(c=>c==='stack').length,0);
  }
});
test('focus switch during final layer sample and mutable stack changes are detected',async()=>{
  const r=runtime();let n=0;r.context.eda.dmt_Pcb.getCurrentPcbInfo=async()=>({...sample().pcb,uuid:++n===4?'other':'pcb-1'});await assert.rejects(execute(r.context));
  const s=sample(),q=runtime(s);n=0;q.context.eda.pcb_Layer.getStackup=async()=>{if(++n===2)s.stackup.totalThickness=2;return s.stackup;};
  const value=await execute(q.context);assert.equal(value.before.stackup.totalThickness,1.6);assert.throws(()=>validateStackup(value,request));
});
test('sample fence compares object keys canonically and rechecks project readiness',async()=>{
  const r=runtime();let n=0;r.context.eda.dmt_Pcb.getCurrentPcbInfo=async()=>++n%2===0?Object.fromEntries(Object.entries(sample().pcb).reverse()):sample().pcb;
  assert.equal(validateStackup(await execute(r.context),request).copper_layer_count,4);
  const q=runtime();n=0;q.context.eda.dmt_Project.getReadyState=async()=>++n===4?'loading':'ready';await assert.rejects(execute(q.context));
});
test('missing, duplicate, disabled, mismatched, reordered and non-copper reused layer rejected',()=>{
  for(const mutate of [s=>s.layers.pop(),s=>s.layers.push(clone(s.layers[0])),s=>s.layers[0].layerStatus=0,s=>s.layers[0].id=true,s=>s.layers[0].layerStatus=true,
    s=>s.stackup.layers[0].layerType='SILKSCREEN',s=>s.stackup.layers[1].layerId=1,s=>s.stackup.layers[1].zIndex=0,
    s=>s.stackup.layers.reverse(),s=>s.stackup.layers[0].thickness=-1,s=>s.stackup.unit=' ',s=>s.stackup.layers[0].isKeepIsland=0,
    s=>s.project.data=[],s=>s.pcb.name='Conflict',s=>{s.pcb.parentBoardName='B';s.project.data[0].parentBoardName='A';},s=>s.stackup.layers.splice(0,1)]){
    const v=payload();mutate(v.before);v.after=clone(v.before);
    // Removing the explicitly unused layer does not remove physical copper.
    if(v.before.layers.length===4 && !v.before.layers.some(x=>x.id===17))assert.equal(validateStackup(v,request).copper_layer_count,4);
    else assert.throws(()=>validateStackup(v,request));
  }
});
test('strict request and JSON number boundaries',()=>{
  for(const patch of [{pcb_uuid:1},{pcb_uuid:'pcb-1\n'},{session:'17\n'},{cli_version:'4.1'}])assert.throws(()=>checkStackRequest({...request,...patch}));
  for(const n of [1,1.0]){const v=payload();v.schema_version=n;assert.equal(validateStackup(v,request).copper_layer_count,4);}
  const v=payload();v.schema_version=true;assert.throws(()=>validateStackup(v,request));
  for(const unit of ['\ufeff',' \u3000\u2028']){const v=payload();v.before.stackup.unit=unit;v.after=clone(v.before);assert.throws(()=>validateStackup(v,request));}
  const u=payload();u.before.stackup.unit='\u0085';u.after=clone(u.before);assert.equal(validateStackup(u,request).unit,'\u0085');
});
function runner(change=()=>{}){
  const calls=[];
  const invoke=async(_binary,args)=>{
    calls.push([...args]);const op=Object.entries(OPERATIONS).find(([,v])=>JSON.stringify(v)===JSON.stringify(args))?.[0];
    let result;
    if(op){let value;
      if(op==='version')return {transport:'completed',exit_code:0,stdout:'JLCEDA Pro '+request.cli_version,stderr:'',error:null,duration_ms:1};
      if(op==='doctor')value={connected:true,versionMatch:true};
      else if(op==='sessions')value=[{sessionId:'17'}];
      else if(op==='project')value={callPath:'dmt_Project',methods:[{name:'getCurrentProjectInfo'},{name:'getReadyState'}]};
      else if(op==='schematic')value={callPath:'dmt_Schematic',methods:[]};
      else if(op==='board')value={callPath:'dmt_Board',methods:[]};
      else value={query:args.at(-1),total:0,matches:[]};result=raw(value);
    }else if(args[0]==='invoke'&&args[4]===PROJECT_TREE_SOURCE)result=raw({schema_version:1,project_uuid:'project-1',ready_before:'ready',ready_after:'ready',before:project(),after:project()});
    else if(args[0]==='invoke')result=raw(payload());
    else {const i=STACKUP_DOCS.findIndex(v=>JSON.stringify(v)===JSON.stringify(args));assert.notEqual(i,-1);result=raw({returns:{type:STACKUP_RETURNS[i]},isAsync:true});}
    return change(args,result)??result;
  };return {invoke,calls};
}
test('complete adapter preserves one fixed stack invocation; synthetic JSON is independently checked by CI',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'stackup-'));try{
    const bin=join(dir,'cli');await writeFile(bin,'synthetic');const r=runner();const report=await observeStackup(bin,request,1000,r.invoke);
    assert.equal(report.state,'observed',report.error);assert.equal(r.calls.filter(a=>a[0]==='invoke').length,2);
    assert.equal(report.summary.copper_layer_count,4);assert.deepEqual(Object.keys(report.tree_report.request).sort(),['cli_version','project_uuid','session']);
    const output=resolve('../../.runtime/jlceda-r3-ci');await mkdir(output,{recursive:true});await writeFile(join(output,'synthetic-stackup-report.json'),JSON.stringify(report,null,2)+'\n');
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('disconnect, failed API docs, focus mismatch and timeout fail closed without retries',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'stackup-fail-'));try{
    const bin=join(dir,'cli');await writeFile(bin,'synthetic');
    for(const kind of ['disconnect','docs','focus','timeout']){
      const r=runner((a,result)=>{
        if(kind==='disconnect'&&a[0]==='doctor')return raw({connected:false,versionMatch:true});
        if(kind==='docs'&&JSON.stringify(a)===JSON.stringify(STACKUP_DOCS[1]))return raw({returns:{type:'other'},isAsync:true});
        if(a[0]==='invoke'&&a[4]===STACKUP_SOURCE){if(kind==='timeout')return {...result,transport:'timeout',exit_code:null};if(kind==='focus'){const v=payload();v.before.pcb.uuid='other';return raw(v);}}
      });const report=await observeStackup(bin,request,1000,r.invoke);assert.equal(report.state,'incomplete');assert.equal(report.summary,null);
      if(['disconnect','docs'].includes(kind))assert.equal(report.invocation,null);
      if(kind==='timeout')assert.equal(report.invocation.value,null);
      assert.ok(r.calls.filter(a=>a[0]==='invoke'&&a[4]===STACKUP_SOURCE).length<=1);
    }
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('stackup CLI protects existing outputs and rejects invalid budgets or injected code before native calls',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'stackup-cli-'));try{
    const bin=join(dir,'unused-cli.exe'),output=join(dir,'existing.json');await writeFile(bin,'must not execute');await writeFile(output,'preserve');
    const base=['build/stackup-cli.js','--cli',bin,'--output',output,'--session','17','--project-uuid','project-1','--pcb-uuid','pcb-1','--cli-version',request.cli_version];
    const p=spawnSync(process.execPath,base,{encoding:'utf8'});assert.equal(p.status,1);assert.match(p.stderr,/EEXIST/);assert.equal(await readFile(output,'utf8'),'preserve');
    for(const extra of [['--timeout-ms','1'],['--code','return 1;']]){
      const args=[...base];args[args.indexOf('--output')+1]=join(dir,'fresh.json');const q=spawnSync(process.execPath,[...args,...extra],{encoding:'utf8'});assert.equal(q.status,1);await assert.rejects(readFile(join(dir,'fresh.json')));
    }
  }finally{await rm(dir,{recursive:true,force:true});}
});
