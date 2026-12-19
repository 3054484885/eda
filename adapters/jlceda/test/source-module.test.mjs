import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {observeBundle} from '../build/source-bundle.js';
import {prepareSourceEndpoints} from '../build/source-endpoints.js';
import {extractSourceModule} from '../build/source-module.js';
import {bindSourceModuleNetlist} from '../build/source-module-netlist.js';
import {observeLibraryDependencies} from '../build/source-library-dependencies.js';
import {sourceBindings} from '../build/source-context.js';
import {observeModulePackages} from '../build/source-module-package.js';
import {prepareModulePorts} from '../build/source-module-ports.js';
import {reviewDiscoveredModuleNetlists} from '../build/source-module-discovery-netlist.js';
import {compileModuleConnectivity as compile} from '../build/module-connectivity.js';
import {compileLibraryModule} from '../build/module-library.js';
import {mkdtemp,writeFile,readFile,rm,access,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const row=(type,id,data)=>JSON.stringify({type,...(id?{id}:{}),ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
const compileModuleConnectivity=(o,b)=>compile(o,b,{projectId:'synthetic-target-project',documentId:'synthetic-target-page'});
function targetBindings(value){
 return value.selections.map((s,i)=>({sourceComponentId:s.component_id,id:'target-'+s.component_id,ref:'U'+(i+1),
  deviceUuid:'2'.repeat(32),libraryUuid:'1'.repeat(32),evidence:'synthetic fixture, not a host observation',
  pins:value.pin_mappings.filter(p=>p.component_id===s.component_id).map(p=>({sourcePinId:p.pin_id,number:p.export_pin.number,name:p.export_pin.name}))}));
}

test('module compiler preserves exact subnet, target identity and external boundary without mutating source',()=>{
 const project=fixture(),value=bindSourceModuleNetlist(project,'p',run(project),['a'],exportBytes({net:' VCC '}));
 // An exact source/export name conflict must fail; equal-spelled sources are required.
 assert.throws(()=>compileModuleConnectivity(value,targetBindings(value)),/conflicting/);
 const good=bindSourceModuleNetlist(project,'p',run(project),['a'],exportBytes());
 const bindings=targetBindings(good),before=JSON.stringify({good,bindings});
 const out=compileModuleConnectivity(good,bindings);
 assert.equal(out.connectivity.schemaVersion,'1.4');
 assert.equal(out.connectivity.components[0].device.deviceUuid,'2'.repeat(32));
 assert.equal(out.connectivity.components[0].id,'target-a');
 assert.equal(out.connectivity.connections.length,1);
 assert.equal(out.connectivity.connections[0].componentId,'target-a');
 assert.equal(out.connectivity.connections[0].netId,out.connectivity.nets[0].id);
 assert.equal(out.provenance.boundary_ports[0].external_pins[0].component_id,'uid-b');
 assert.equal(out.generation.state,'offline-candidate');
 assert.ok(out.generation.blockers.includes('export-freshness-not-verified'));
 assert.ok(out.generation.blockers.includes('host-measured-geometry-required'));
 assert.equal(JSON.stringify({good,bindings}),before);
 out.provenance.bindings[0].pins[0].name='changed';
 out.provenance.source_pins[0].source.path='changed';
 assert.equal(JSON.stringify({good,bindings}),before);
});

test('compiler preserves project-local 16-hex device identity through fresh Source binding bridge',async()=>{
 const {prepareModuleSourcePlan}=await import('../build/module-source-plan.js');
 const {createRequire}=await import('node:module');
 const {planOwnedSourceModule}=createRequire(import.meta.url)('../build/owned-module-plan.cjs');
 const project=fixture(),value=bindSourceModuleNetlist(project,'p',run(project),['a','b'],exportBytes());
 const bindings=targetBindings(value),projectId='a'.repeat(64),pageId='page';
 bindings.forEach(b=>b.deviceUuid='ad1e30211713f032');
 const candidate=compile(value,bindings,{projectId,documentId:pageId});
 const context={projectId,pageId,schematicName:'S',pageName:'P'};
 const source=bindings.map((b,i)=>({primitiveId:'primitive'+i,designator:b.ref,
  properties:{Device:b.deviceUuid,'Unique ID':'target'+i},pins:b.pins.map(p=>({pinNumber:p.number,x:i*100,y:0}))}));
 const before={after:{uuid:pageId,parentProjectUuid:projectId},components:bindings.map((b,i)=>({uniqueId:'target'+i,
  designator:b.ref,component:{uuid:b.deviceUuid,libraryUuid:b.libraryUuid}}))};
 const netId=candidate.connectivity.nets[0].id;
 const request={candidate,context,routes:[{netId,from:{componentId:bindings[0].id,pin:'1'},
  to:{componentId:bindings[1].id,pin:'1'},points:[[0,0],[100,0]]}]};
 const api={sch_SourcePrimitiveComponent:{get:async r=>({ok:true,value:source.find(s=>s.designator===r.designator)})}};
 const plan=await planOwnedSourceModule(api,before,request,prepareModuleSourcePlan);
 assert.equal(plan.connections[0].from.device,'ad1e30211713f032');
 assert.equal(plan.connections[0].to.uniqueId,'target1');
 before.components[0].component.libraryUuid='f'.repeat(32);
 await assert.rejects(planOwnedSourceModule(api,before,request,prepareModuleSourcePlan),/library or instance/);
});

test('module compiler refuses incomplete, duplicate or unproved physical pin bindings',()=>{
 const project=fixture(),value=bindSourceModuleNetlist(project,'p',run(project),['a','b'],exportBytes());
 const edits=[
  b=>b.pop(),b=>b.push(b[0]),b=>b[1].id=b[0].id,b=>b[1].ref=b[0].ref,
  b=>b[1].sourceComponentId=b[0].sourceComponentId,b=>b[0].sourceComponentId='missing',
  b=>b[0].pins=[],b=>b[0].pins.push(b[0].pins[0]),b=>b[0].pins[0].sourcePinId='absent',
  b=>b[0].pins[0].number='01',b=>b[0].pins[0].name='different',
  b=>b[0].deviceUuid='source-id',b=>b[0].evidence='',b=>b[0].silentlyIgnored=true,
  b=>b[0].pins[0].disposition='nc',b=>b[0].pins[0].evidence='no disposition',
 ];
 for(const edit of edits){const bindings=targetBindings(value);edit(bindings);assert.throws(()=>compileModuleConnectivity(value,bindings));}
 const incomplete=bindSourceModuleNetlist(project,'p',run(project),['a'],exportBytes({number:'01'}));
 assert.throws(()=>compileModuleConnectivity(incomplete,[targetBindings(value)[0]]),/incomplete/);
 for(const context of [null,{}, {projectId:'p'}, {projectId:'',documentId:'d'},
  {projectId:'p',documentId:'\n'}, {projectId:'p',documentId:'d',extra:true}])
  assert.throws(()=>compile(value,targetBindings(value),context));
 const target=compile(value,targetBindings(value),{projectId:'new-project',documentId:'new-document'});
 assert.equal(target.connectivity.projectId,'new-project');assert.equal(target.connectivity.documentId,'new-document');
});

test('unconnected exports require explicit candidate disposition and never silently become NC',()=>{
 const project=fixture(),value=bindSourceModuleNetlist(project,'p',run(project),['a'],exportBytes({net:''}));
 const bindings=targetBindings(value);
 assert.throws(()=>compileModuleConnectivity(value,bindings),/Unknown NC/);
 bindings[0].pins[0].disposition='unconnected';
 assert.throws(()=>compileModuleConnectivity(value,bindings),/evidence/);
 bindings[0].pins[0].evidence='synthetic unresolved pin intentionally left open in candidate';
 const out=compileModuleConnectivity(value,bindings);
 assert.equal(out.connectivity.components[0].pins[0].connectionState,'unconnected');
 assert.equal(out.connectivity.components[0].pins[0].noConnected,undefined);
 assert.deepEqual(out.connectivity.connections,[]);
 bindings[0].pins[0].disposition='nc';
 const nc=compileModuleConnectivity(value,bindings);
 assert.equal(nc.connectivity.components[0].pins[0].noConnected,true);
 assert.equal(nc.provenance.bindings[0].pins[0].evidence,bindings[0].pins[0].evidence);
 assert.equal(nc.generation.host_write,'not-authorized-by-this-result');
});

const composeBinary='D:/easyeda-agent/bin/easyeda.exe';
const composeAvailable=process.platform==='win32'&&await access(composeBinary).then(()=>true,()=>false);
test('compiled source subnet feeds actual lib-layout and compose offline with explicitly synthetic geometry',
 {skip:!composeAvailable},async(t)=>{
 assert.equal(createHash('sha256').update(await readFile(composeBinary)).digest('hex'),
  'c46fc5475a307eacdeb5d48bc64bf3d489fe1f08b4c7aa1fee3be0967c762492');
 const project=fixture(),value=bindSourceModuleNetlist(project,'p',run(project),['a','b'],exportBytes());
 const candidate=compileModuleConnectivity(value,targetBindings(value));
 const netId=candidate.connectivity.nets[0].id;
 const directory=await mkdtemp(fileURLToPath(new URL('../../../.runtime/module-compose-test-',import.meta.url)));
 try{
  const input={schemaVersion:1,connectivity:{...candidate.connectivity,modules:[{id:'selected',name:'synthetic selected module',
   coreComponents:['target-a'],peripheralComponents:['target-b']}]},
   sheet:{minX:-1000,minY:-1000,maxX:1000,maxY:1000},keepouts:[],
   measurements:[{designator:'U1',x:100,y:100,rotation:0,mirror:false,bbox:{minX:80,minY:80,maxX:120,maxY:120},
    pins:[{number:'1',name:'P',net:'VCC',x:130,y:100}]},
    {designator:'U2',x:300,y:100,rotation:0,mirror:false,bbox:{minX:280,minY:80,maxX:320,maxY:120},
    pins:[{number:'1',name:'P',net:'VCC',x:270,y:100}]}],
   layoutModules:[{id:'selected',title:'SYNTHETIC',coreComponentId:'target-a',netPolicies:{[netId]:'direct'}}]};
  await writeFile(join(directory,'input.json'),JSON.stringify(input),{flag:'wx'});
  const invoke=(args)=>spawnSync(composeBinary,args,{cwd:directory,encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:4*1024*1024,
   env:{...process.env,EASYEDA_NO_AUTOSTART:'1',EASYEDA_AUDIT_DIR:join(directory,'audit'),EASYEDA_WORKFLOW_DIR:join(directory,'workflow')}});
  const layout=invoke(['sch','lib-layout','--from','input.json','--out','compose.json']);
  assert.equal(layout.status,0,layout.stdout+'\n'+layout.stderr);
  const composed=JSON.parse(await readFile(join(directory,'compose.json'),'utf8'));
  assert.deepEqual(composed.connectivity.connections,candidate.connectivity.connections);
  assert.ok(composed.modules[0].wires.length>0);
  const plan=invoke(['sch','compose','--from','compose.json','--out','plan.json']);
  assert.equal(plan.status,0,plan.stdout+'\n'+plan.stderr);
  const result=JSON.parse(await readFile(join(directory,'plan.json'),'utf8'));
  assert.deepEqual(result.connectivity.connections,candidate.connectivity.connections);
  assert.equal(result.connectivity.projectId,'synthetic-target-project');
  assert.equal(result.connectivity.documentId,'synthetic-target-page');
  assert.deepEqual(result.connectivity.components.map(c=>c.device),candidate.connectivity.components.map(c=>c.device));
  assert.equal(result.layout.frames.length,1);assert.equal(result.layout.placements.length,2);
  assert.ok(result.layout.wires.length>0);
  if(process.env.EDA_KEEP_MODULE_COMPOSE==='1'){
   const receipt={state:'offline-synthetic-only',cli_sha256:createHash('sha256').update(await readFile(composeBinary)).digest('hex'),
    components:result.layout.placements.length,frames:result.layout.frames.length,wires:result.layout.wires.length,
    connections:result.connectivity.connections,host_write:'not-run',files:{}};
   for(const file of ['input.json','compose.json','plan.json'])receipt.files[file]=createHash('sha256').update(await readFile(join(directory,file))).digest('hex');
   await writeFile(join(directory,'receipt.json'),JSON.stringify(receipt,null,2),{flag:'wx'});
   t.diagnostic('Retained synthetic native compose evidence: '+directory);
  }
 }finally{if(process.env.EDA_KEEP_MODULE_COMPOSE!=='1')await rm(directory,{recursive:true,force:true});}
});

test('CLI compiles fresh in-process source projection and rejects malformed target binding file before output',async()=>{
 const project=fixture(),value=bindSourceModuleNetlist(project,'p',run(project),['a'],exportBytes());
 let source='';for(const d of project.observation.documents){source+=JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n';
  for(const a of d.atoms)source+=JSON.stringify(a.shell)+'||'+JSON.stringify(a.data)+'|\n';}
 const directory=await mkdtemp(fileURLToPath(new URL('../../../.runtime/module-connectivity-cli-',import.meta.url)));
 try{
  await mkdir(join(directory,'source'));
  const input=join(directory,'source','fixture.epru'),enet=join(directory,'source','fixture.enet'),targets=join(directory,'targets.json');
  await writeFile(input,source);await writeFile(enet,exportBytes());
  const target={schema_version:1,projectId:'fixture-project',documentId:'fixture-page',bindings:targetBindings(value)};
  await writeFile(targets,JSON.stringify(target));
  const args=[fileURLToPath(new URL('../build/source-endpoints-cli.js',import.meta.url)),
   '--input',input,'--page','p','--kernel',fileURLToPath(new URL('../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe',import.meta.url)),
   '--enet',enet,'--enet-profile','strict-v1','--components','["a"]','--target-bindings',targets];
  let call=spawnSync(process.execPath,[...args,'--output',join(directory,'report.json')],{cwd:directory,encoding:'utf8',windowsHide:true,timeout:20000});
  assert.equal(call.status,0,call.stderr);
  const out=JSON.parse(await readFile(join(directory,'report.json'),'utf8'));
  assert.equal(out.module_connectivity.connectivity.components[0].id,'target-a');
  assert.equal(out.module_connectivity.connectivity.documentId,'fixture-page');
  assert.equal(out.module_connectivity.binding_source.sha256,createHash('sha256').update(await readFile(targets)).digest('hex'));
  target.bindings[0].pins[0].number='01';await writeFile(targets,JSON.stringify(target));
  call=spawnSync(process.execPath,[...args,'--output',join(directory,'rejected.json')],{cwd:directory,encoding:'utf8',windowsHide:true,timeout:20000});
  assert.notEqual(call.status,0);assert.match(call.stderr,/identity disagrees/);
  await assert.rejects(access(join(directory,'rejected.json')));
  assert.throws(()=>compile(value,target.bindings,{}),/binding fields/);
 }finally{await rm(directory,{recursive:true,force:true});}
});

function sourceText(documents){
 let source='';for(const d of documents){source+=JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n';
  for(const a of d.atoms)source+=JSON.stringify(a.shell)+'||'+JSON.stringify(a.data)+'|\n';}
 return source;
}

test('discovered candidates project all selected pins and preserve unresolved export identity',()=>{
 const project=fixture(),result=run(project),before=JSON.stringify(project);
 const reviewed=reviewDiscoveredModuleNetlists(project,'p',result,exportBytes(),'strict-v1');
 assert.equal(reviewed.candidates.length,1);
 assert.deepEqual(reviewed.candidates[0].selection.component_ids,['a','b']);
 assert.equal(reviewed.candidates[0].netlist.summary.mapped_pins,2);
 assert.equal(reviewed.candidates[0].assessment.reuse,'not-ready');
 assert.ok(reviewed.candidates[0].ports.generation.blockers.includes('export-freshness-not-verified'));
 const other=JSON.parse(exportBytes().toString());other.components['uid-b'].props.Device='different';
 const rejected=reviewDiscoveredModuleNetlists(project,'p',result,Buffer.from(JSON.stringify(other)),'strict-v1');
 assert.equal(rejected.candidates[0].netlist.summary.unresolved_components,1);
 assert.ok(rejected.candidates[0].ports.generation.blockers.includes('unmapped-selected-components'));
 assert.throws(()=>reviewDiscoveredModuleNetlists(project,'p',{...result,rows:[]},exportBytes(),'strict-v1'));
 assert.throws(()=>reviewDiscoveredModuleNetlists(project,'p',result,Buffer.from('{}'),'strict-v1'));
 assert.equal(JSON.stringify(project),before);
});

test('CLI discovery reviews an export without hand selection and refuses automatic target binding',async()=>{
 const project=fixture(),directory=await mkdtemp(fileURLToPath(new URL('../../../.runtime/discovery-enet-',import.meta.url)));
 try{
  await mkdir(join(directory,'source'));
  const input=join(directory,'source','fixture.epru'),enet=join(directory,'source','fixture.enet');
  await writeFile(input,sourceText(project.observation.documents));await writeFile(enet,exportBytes());
  const args=[fileURLToPath(new URL('../build/source-endpoints-cli.js',import.meta.url)),'--input',input,'--page','p',
   '--kernel',fileURLToPath(new URL('../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe',import.meta.url)),
   '--discover-modules','source-contact-v1','--enet',enet,'--enet-profile','strict-v1'];
  const output=join(directory,'report.json');
  const call=spawnSync(process.execPath,[...args,'--output',output],{cwd:directory,encoding:'utf8',windowsHide:true,timeout:20000});
  assert.equal(call.status,0,call.stderr);
  const report=JSON.parse(await readFile(output,'utf8'));
  assert.equal(report.discovery_export_review.candidates.length,1);
  assert.equal(report.module_connectivity,undefined);assert.equal(report.module,undefined);
  const rejected=spawnSync(process.execPath,[...args,'--output',join(directory,'bad.json'),'--target-bindings',join(directory,'missing.json')],
   {cwd:directory,encoding:'utf8',windowsHide:true,timeout:20000});
  assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/explicit component selection/);
  await assert.rejects(access(join(directory,'bad.json')));
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('empty discovery still validates exports and oversized review refuses without truncation',()=>{
 const empty=observeBundle('empty.epru',Buffer.from(alterSource(fixture(),(d,a,data)=>{
  if(a.type==='LINE'){data.startX+=1000;data.endX+=1000;}return data;
 })));
 assert.equal(reviewDiscoveredModuleNetlists(empty,'p',run(empty),exportBytes(),'strict-v1').candidates.length,0);
 assert.throws(()=>reviewDiscoveredModuleNetlists(empty,'p',run(empty),Buffer.from('{}'),'strict-v1'));
 let source=sourceText(fixture().observation.documents);
 for(let i=0;i<33;i++){
  for(const suffix of ['a','b'])source+=row('COMPONENT',`extra-${i}-${suffix}`,{partId:'part',x:i*30,y:suffix==='a'?100:110,rotation:0,isMirror:false})+
   row('ATTR',`sym-${i}-${suffix}`,{parentId:`extra-${i}-${suffix}`,key:'Symbol',value:'sym'});
  source+=row('WIRE',`w-${i}`,{})+row('LINE',`line-${i}`,{lineGroup:`w-${i}`,startX:i*30,startY:100,endX:i*30,endY:110});
 }
 const oversized=observeBundle('oversized.epru',Buffer.from(source));
 assert.throws(()=>reviewDiscoveredModuleNetlists(oversized,'p',run(oversized),exportBytes(),'strict-v1'),/32 candidates/);
});
test('module endpoint CLI consumes a complete EPRJ3 folder using the same source and C++ pipeline',async()=>{
 const project=fixture(),documents=project.observation.documents;
 const sch=documents.find(d=>d.doc_type==='SCH'),page=documents.find(d=>d.doc_type==='SCH_PAGE'),symbol=documents.find(d=>d.doc_type==='SYMBOL');
 const directory=await mkdtemp(fileURLToPath(new URL('../../../.runtime/module-folder-cli-',import.meta.url)));
 const root=join(directory,'complete-project'),schDir=join(root,'sch','Schematic1'),report=join(directory,'report.json');
 try{
  await mkdir(schDir,{recursive:true});
  const manifest={format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{s:{uuid:'s',name:'Schematic1',board:'b'}},
   sheets:{p:{uuid:'p',title:'P1',schematic_uuid:'s'}},pcbs:{},panels:{}}};
  await writeFile(join(root,'Folder.eprj3'),JSON.stringify(manifest));
  await writeFile(join(schDir,'Schematic1.ecfg'),sourceText([sch]));
  await writeFile(join(schDir,'P1.esch2'),sourceText([symbol,page]));
  const cli=fileURLToPath(new URL('../build/source-endpoints-cli.js',import.meta.url));
  const kernel=fileURLToPath(new URL('../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe',import.meta.url));
  const call=spawnSync(process.execPath,[cli,'--input',root,'--page','p','--kernel',kernel,'--components','["a"]','--discover-modules','source-contact-v1','--output',report],
   {cwd:directory,encoding:'utf8',windowsHide:true,timeout:30000});
  assert.equal(call.status,0,call.stdout+'\n'+call.stderr);
  const out=JSON.parse(await readFile(report,'utf8'));
  assert.equal(out.module.selection.component_ids[0],'a');
  assert.equal(out.module_candidates.kind,'jlceda-source-module-candidate-discovery');
  assert.equal(out.module_candidates.summary.functional_recognition,'not-run');
  assert.ok(out.module_candidates.candidates.length>0);
  assert.equal(out.module.assessment.electrical_closure,'not-verified');
  assert.equal(out.electrical_connectivity,'not-verified');
  assert.equal(out.host_verification,'not-run');
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('folder CLI rejects missing, duplicate and unsupported EPRJ3 roots and outputs inside source',async()=>{
 const directory=await mkdtemp(fileURLToPath(new URL('../../../.runtime/module-folder-reject-',import.meta.url)));
 const cli=fileURLToPath(new URL('../build/source-endpoints-cli.js',import.meta.url));
 const kernel=fileURLToPath(new URL('../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe',import.meta.url));
 const invoke=(root,output)=>spawnSync(process.execPath,[cli,'--input',root,'--page','p','--kernel',kernel,'--output',output],
  {cwd:directory,encoding:'utf8',windowsHide:true,timeout:20000});
 try{
  const missing=join(directory,'missing');await mkdir(missing);
  assert.notEqual(invoke(missing,join(directory,'missing-report.json')).status,0);
  const duplicate=join(directory,'duplicate');await mkdir(duplicate);
  await writeFile(join(duplicate,'a.eprj3'),'{}');await writeFile(join(duplicate,'b.eprj3'),'{}');
  const duplicateResult=invoke(duplicate,join(directory,'duplicate-report.json'));
  assert.notEqual(duplicateResult.status,0);assert.match(duplicateResult.stderr,/exactly one/);
  const project=fixture(),documents=project.observation.documents,sch=documents.find(d=>d.doc_type==='SCH'),page=documents.find(d=>d.doc_type==='SCH_PAGE'),symbol=documents.find(d=>d.doc_type==='SYMBOL');
  const root=join(directory,'valid');await mkdir(join(root,'sch','Schematic1'),{recursive:true});
  await writeFile(join(root,'valid.eprj3'),JSON.stringify({format:'folder',profile:{boards:{b:{uuid:'b'}},
   schematics:{s:{uuid:'s',name:'Schematic1',board:'b'}},sheets:{p:{uuid:'p',title:'P1',schematic_uuid:'s'}},pcbs:{},panels:{}}}));
  await writeFile(join(root,'sch','Schematic1','Schematic1.ecfg'),sourceText([sch]));
  await writeFile(join(root,'sch','Schematic1','P1.esch2'),sourceText([symbol,page]));
  const internal=invoke(root,join(root,'report.json'));
  assert.notEqual(internal.status,0);assert.match(internal.stderr,/Output overlaps source/);
  await writeFile(join(root,'unmapped.esch2'),'unsupported design source');
  const unsafe=invoke(root,join(directory,'unsafe-report.json'));
  assert.notEqual(unsafe.status,0);assert.match(unsafe.stderr,/Unmapped project design file/);
 }finally{await rm(directory,{recursive:true,force:true});}
});
function fixture({unsupported=false,embedded=false}={}){
 return observeBundle('module.epru',Buffer.from(head('SYMBOL','sym')+row('PART','part',{})+
  row('PIN','pin',{partId:'part',x:0,y:0})+row('ATTR','num',{parentId:'pin',key:'Pin Number',value:'1'})+
  head('BOARD','b')+row('META','META',{title:'B'})+head('SCH','s')+row('META','META',{title:'S',board:'b'})+
  head('SCH_PAGE','p')+row('META','META',{title:'P',schematic:'s'})+
  ['a','b'].map((id,i)=>row('COMPONENT',id,{partId:'part',x:i*10,y:0,rotation:0,isMirror:unsupported&&i===1,attrs:embedded?{Symbol:'sym'}:{}})+
   row('ATTR',id+'-uid',{parentId:id,key:'Unique ID',value:'uid-'+id})+row('ATTR',id+'-device',{parentId:id,key:'Device',value:'device'})+
   (embedded?'':row('ATTR',id+'-symbol',{parentId:id,key:'Symbol',value:'sym'}))).join('')+
  row('ATTR','a-nc',{parentId:'a-pin',key:'NO_CONNECT',value:false})+
  row('WIRE','w',{})+row('ATTR','net',{parentId:'w',key:'NET',value:'VCC'})+
  row('LINE','l',{lineGroup:'w',startX:0,startY:0,endX:10,endY:0})+
  row('WIRE','cross',{})+row('LINE','x',{lineGroup:'cross',startX:5,startY:-5,endX:5,endY:5})+
  row('TEXT','note',{text:'context only'})));
}
function run(project){
 const preparation=prepareSourceEndpoints(project,'p');
 const exe=fileURLToPath(new URL('../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe',import.meta.url));
 const result=spawnSync(exe,[],{input:JSON.stringify(preparation.request),encoding:'utf8',windowsHide:true});
 assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
test('selected atoms preserve source geometry and shared WIRE stays context with external peers',()=>{
 const project=fixture(),before=JSON.stringify(project),result=run(project);
 const value=extractSourceModule(project,'p',result,['a']);
 assert.equal(value.summary.selected_components,1);assert.equal(value.summary.selected_pins,1);
 assert.equal(value.wire_context[0].boundary,'observed-external-contact');
 assert.equal(value.wire_context[0].external_peers[0].component_id,'b');
 assert.equal(value.wire_context[0].copy_policy,'context-only-do-not-copy-whole-wire');
 assert.deepEqual(value.wire_context[0].atoms.map(x=>x.atom.id),['w','net','l']);
 assert.deepEqual(value.component_atoms.map(x=>x.atom.id),['a','a-uid','a-device','a-symbol','a-nc']);
 assert.equal(value.components[0].atom.data.x,0);assert.equal(value.library_documents[0].document.uuid,'sym');
 assert.equal(value.potential_boundary_intersections.length,1);
 assert.equal(value.assessment.electrical_closure,'not-verified');
 assert.ok(value.unassigned_page_atoms.some(x=>x.source.atom_id==='note'));
 assert.equal(JSON.stringify(project),before);
 const both=extractSourceModule(project,'p',result,['b','a']);
 assert.deepEqual(both.selection.component_ids,['a','b']);
 assert.equal(both.wire_context[0].boundary,'no-observed-external-contact');
 assert.equal(both.wire_context[0].copy_policy,'context-only-do-not-copy-whole-wire');
});
function exportBytes({net='VCC',symbol='sym',number='1',observed=false}={}){
 const components=Object.fromEntries(['a','b'].map(id=>['uid-'+id,{props:{'Unique ID':'uid-'+id,Symbol:symbol,Device:'device'},
  pinInfoMap:{[number]:{number,name:'P',net,...(observed?{}:{props:{}})}}}]));
 return Buffer.from(JSON.stringify({version:'2.0.0',components,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
}
function moduleLookup(){
 const project=fixture(),endpoints=run(project),box={minX:-10,minY:-10,maxX:10,maxY:10};
 const device={uuid:'d'.repeat(32),libraryUuid:'a'.repeat(32),libraryType:'3',name:'Example',subPartNames:[],
  property:{supplier:'LCSC',supplierId:'C123',manufacturerId:'Example'},association:{symbol:{type:2,uuid:'sym2',libraryUuid:'lib2'}}};
 const pin={pinId:'target-pin',pinNumber:'1',pinName:'P',x:0,y:0,rotation:0,length:5,side:'left',direction:'Passive'};
 const calls=[];
 const api={lib_Device:{getByLcscIds:async ids=>{calls.push(ids);return [device];},get:async()=>device},
  lib_Symbol:{getGeometry:async()=>({uuid:'sym2',bodyBBox:box,fullBBox:box,pins:[pin],textAnchors:[]}),getDocumentSource:async()=>'symbol'}};
 const targets=['b','a'].map((sourceComponentId,i)=>({sourceComponentId,id:'new-'+sourceComponentId,ref:'U'+(i+1)}));
 const invoke=(opts={},profile='strict-v1')=>{
  const enet=JSON.parse(exportBytes(opts));
  for(const c of Object.values(enet.components))Object.assign(c.props,{Supplier:'LCSC','Supplier Part':'C123','Manufacturer Part':'Example'});
  return compileLibraryModule(project,'p',endpoints,Buffer.from(JSON.stringify(enet)),targets,{projectId:'dst',documentId:'sch'},api,profile);
 };
 return {invoke,targets,calls,pin};
}
test('library module joins reversed placements by ID with one lookup and explicit export profile',async()=>{
 const f=moduleLookup();
 const pending=f.invoke({observed:true},'observed-v2');f.targets[0].id='changed';
 const {candidate,inputs,links}=await pending;
 assert.deepEqual(f.calls,[['C123']]);assert.equal(candidate.connectivity.connections.length,2);
 assert.equal(candidate.connectivity.components[0].device.deviceUuid,'d'.repeat(32));
 assert.equal(inputs.components.length,2);assert.equal(links.length,2);
 assert.equal(links[0].targetComponentId,'new-b');
 assert.deepEqual(links.map(l=>JSON.parse(l.sourcePinId)),[['b','pin'],['a','pin']]);
 assert.equal(links[0].exportPin.pointer,'/components/uid-b/pinInfoMap/1');assert.equal(links[0].targetPinId,'target-pin');
});
test('library module rejects caller UUID, source disagreement and wrong target pin',async()=>{
 const f=moduleLookup();f.targets[0].deviceUuid='d'.repeat(32);
 await assert.rejects(f.invoke(),/placements/);delete f.targets[0].deviceUuid;
 await assert.rejects(f.invoke({net:'OTHER'}),/conflicting/);
 await assert.rejects(f.invoke({observed:true}),/ENET export rejected/);
 assert.equal(f.calls.length,0);f.pin.pinName='Q';
 await assert.rejects(f.invoke(),/No complete library match/);
});
test('module export projection preserves all boundary peers and compares exact wire names',()=>{
 const project=fixture(),result=run(project),before=JSON.stringify(project);
 const value=bindSourceModuleNetlist(project,'p',result,['a'],exportBytes());
 assert.equal(value.summary.mapped_components,1);assert.equal(value.summary.mapped_pins,1);
 assert.equal(value.export_subgraph.components[0].id,'uid-a');
 assert.equal(value.export_subgraph.nets[0].external_pins[0].component_id,'uid-b');
 assert.equal(value.export_subgraph.external_components[0].id,'uid-b');
 assert.equal(value.export_subgraph.nets[0].boundary,'boundary-export');
 assert.equal(value.pin_mappings[0].contacts[0].comparison,'equal-name-claims');
 assert.equal(value.summary.equal_name_claims,1);assert.equal(value.summary.unknown_wire_names,0);
 assert.equal(value.assessment.physical_mapping,'not-verified');assert.equal(JSON.stringify(project),before);
 const all=bindSourceModuleNetlist(project,'p',result,['a','b'],exportBytes());
 assert.equal(all.export_subgraph.nets[0].boundary,'internal-export');
 assert.equal(all.export_subgraph.external_components.length,0);
 const disagreement=bindSourceModuleNetlist(project,'p',result,['a'],exportBytes({net:' VCC '}));
 assert.equal(disagreement.summary.name_disagreements,1);
 const empty=bindSourceModuleNetlist(project,'p',result,['a'],exportBytes({net:''}));
 assert.equal(empty.export_subgraph.nets.length,0);assert.equal(empty.export_subgraph.unconnected_pins.length,1);
 assert.equal(empty.pin_mappings[0].export_pin.intentional_nc,'unknown');
 const ports=prepareModulePorts(value);
 assert.equal(ports.summary.boundary_ports,1);assert.equal(ports.nets[0].direction,'unknown');
 assert.equal(ports.nets[0].source_coverage,'all-export-selected-pins-mapped');
 assert.equal(ports.nets[0].selected_pins[0].source_pin.component_id,'a');
 assert.equal(ports.nets[0].external_pins[0].component_id,'uid-b');
 assert.equal(ports.generation.state,'not-ready');
 assert.equal(prepareModulePorts(all).summary.internal_nets,1);
 const open=prepareModulePorts(empty);assert.equal(open.unconnected_pins[0].intentional_nc,'unknown');
 assert.ok(open.generation.blockers.includes('unresolved-nc-intent'));
 assert.equal(prepareModulePorts(disagreement).nets[0].name,' VCC ');
 assert.ok(prepareModulePorts(disagreement).generation.blockers.includes('source-export-name-disagreement'));
});
test('conflicting identities and differing pin numbers never project a false source pin',()=>{
 const project=fixture(),result=run(project);
 const conflict=bindSourceModuleNetlist(project,'p',result,['a'],exportBytes({symbol:'other'}));
 assert.equal(conflict.summary.unresolved_components,1);assert.equal(conflict.export_subgraph.components.length,0);
 assert.equal(conflict.pin_mappings[0].export_pin,null);
 const leading=bindSourceModuleNetlist(project,'p',result,['a'],exportBytes({number:'01'}));
 assert.equal(leading.summary.mapped_components,1);assert.equal(leading.summary.mapped_pins,0);
 assert.equal(leading.pin_mappings[0].export_pin,null);
 assert.equal(prepareModulePorts(leading).summary.partially_mapped_nets,1);
 assert.ok(prepareModulePorts(leading).generation.blockers.includes('unmapped-source-pins'));
 assert.ok(prepareModulePorts(conflict).generation.blockers.includes('unmapped-selected-components'));
 assert.throws(()=>bindSourceModuleNetlist(project,'p',result,['a'],exportBytes({observed:true})));
 assert.equal(bindSourceModuleNetlist(project,'p',result,['a'],exportBytes({observed:true}),'observed-v2').summary.mapped_pins,1);
});
test('unknown, duplicate, empty selections and mismatched kernel references fail',()=>{
 const project=fixture(),result=run(project);
 for(const selection of [[],['a','a'],['missing'],['a',null],null,'a'])assert.throws(()=>extractSourceModule(project,'p',result,selection));
 const bad=structuredClone(result);bad.rows[0].endpoint_hits[0].group='wrong';
 assert.throws(()=>extractSourceModule(project,'p',bad,['a']));
 assert.throws(()=>extractSourceModule(project,'wrong',result,['a']));
});
test('unobservable external pin does not turn absence into electrical closure',()=>{
 const project=fixture({unsupported:true}),value=extractSourceModule(project,'p',run(project),['a']);
 assert.equal(value.wire_context[0].external_peers.length,0);
 assert.equal(value.summary.unresolved_page_pins,1);
 assert.equal(value.unresolved_page_pins[0].component_id,'b');
 assert.equal(value.assessment.electrical_closure,'not-verified');
 const external=extractSourceModule(project,'p',run(project),['b']);
 assert.equal(external.summary.selected_unsupported_pins,1);assert.equal(external.wire_context.length,0);
});
test('embedded source library references retain full document without applying inheritance',()=>{
 const project=fixture({embedded:true}),value=extractSourceModule(project,'p',run(project),['a']);
 assert.equal(value.library_documents.length,1);
 assert.equal(value.library_documents[0].dependency_closure,'not-verified');
 assert.equal(value.components[0].atom.data.attrs.Symbol,'sym');
 assert.equal(value.library_claims.find(x=>x.key==='Symbol').claims[0].source.field,'/attrs/Symbol');
});
test('conflicting independent and embedded library references both remain visible',()=>{
 const initial=fixture();let bytes='';
 for(const d of initial.observation.documents){bytes+=JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n';
  for(const a of d.atoms){const data=structuredClone(a.data);if(a.type==='COMPONENT'&&a.id==='a')data.attrs={Symbol:'other'};
   bytes+=JSON.stringify(a.shell)+'||'+JSON.stringify(data)+'|\n';}}
 bytes+=head('SYMBOL','other')+row('PART','part',{});
 const project=observeBundle('conflict.epru',Buffer.from(bytes));
 const value=extractSourceModule(project,'p',run(project),['a']);
 const claims=value.library_claims.find(x=>x.key==='Symbol');
 assert.equal(claims.state,'ambiguous');assert.equal(claims.precedence,'not-applied');
 assert.deepEqual(claims.claims.map(c=>c.value),['sym','other']);
 assert.deepEqual(value.library_documents.map(d=>d.document.uuid),['sym','other']);
 assert.equal(value.summary.selected_unsupported_pins,0); // No PIN list exists when the part binding is unresolved.
 assert.equal(value.components[0].issues.includes('unresolved-symbol-part'),true);
 assert.equal(value.summary.selected_unresolved_components,1);
 assert.equal(value.unresolved_page_components[0].selected,true);
});
function withDevice({footprint='foot',secondMeta=false}={}){
 const initial=fixture();let bytes='';
 for(const d of initial.observation.documents){bytes+=JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n';
  for(const a of d.atoms)bytes+=JSON.stringify(a.shell)+'||'+JSON.stringify(a.data)+'|\n';}
 bytes+=head('DEVICE','device')+row('META','meta',{attributes:{Symbol:'sym',Footprint:footprint}});
 if(secondMeta)bytes+=row('META','meta2',{attributes:{Symbol:'absent',Footprint:null}});
 bytes+=head('FOOTPRINT','foot')+row('PAD','pad',{num:'1'});
 return observeBundle('device.epru',Buffer.from(bytes));
}
function withDeviceVariants(){
 let bytes=alterSource(withDevice(),(d,a,data)=>{
  if(a.type==='ATTR'&&a.id==='b-device')data.value='device-b';
  return data;
 });
 bytes+=head('DEVICE','device-b')+row('META','meta-b',{attributes:{Symbol:'sym-b',Footprint:'foot-b'}})+
  head('SYMBOL','sym-b')+row('PART','part-b',{})+head('FOOTPRINT','foot-b')+row('PAD','pad-b',{num:'1'});
 return observeBundle('device-variants.epru',Buffer.from(bytes));
}
test('source module adapts only selected DEVICE roots and keeps target resolution unknown',()=>{
 const project=withDeviceVariants(),result=run(project);
 const selectedA=extractSourceModule(project,'p',result,['a']);
 assert.deepEqual(selectedA.library_dependencies.roots,['device']);
 assert.ok(!selectedA.library_dependencies.documents.some(x=>x.document.uuid==='device-b'));
 assert.deepEqual([...new Set(selectedA.library_dependency_projection.inputs.map(x=>x.owner.id))],['device']);
 assert.equal(selectedA.library_dependencies.issues.length,0);
 assert.equal(selectedA.library_dependency_projection.observations.length,2);
 for(const observation of selectedA.library_dependency_projection.observations){
  assert.equal(observation.resolution.state,'unknown');
  assert.equal(observation.resolution.target,null);
  assert.equal(observation.target_namespace,null);
  assert.equal(observation.coverage.absent_authorized,false);
 }
 const selectedB=extractSourceModule(project,'p',result,['b']);
 assert.deepEqual(selectedB.library_dependencies.roots,['device-b']);
 assert.deepEqual([...new Set(selectedB.library_dependency_projection.inputs.map(x=>x.owner.id))],['device-b']);
 assert.ok(!selectedB.library_dependencies.documents.some(x=>x.document.uuid==='device'));
 const both=extractSourceModule(project,'p',result,['a','b']);
 assert.deepEqual(both.library_dependencies.roots,['device','device-b']);
 assert.deepEqual([...new Set(both.library_dependency_projection.inputs.map(x=>x.owner.id))],['device','device-b']);
});
test('source module with no observed DEVICE root does not invent dependency or absence',()=>{
 const project=fixture(),value=extractSourceModule(project,'p',run(project),['a']);
 assert.deepEqual(value.library_dependency_projection.inputs,[]);
 assert.deepEqual(value.library_dependency_projection.observations,[]);
 assert.deepEqual(value.library_dependencies.roots,[]);
 assert.equal(value.library_dependencies.summary.edges,0);
});
test('DEVICE dependencies retain indirect footprint without applying it to the instance',()=>{
 const project=withDevice(),value=extractSourceModule(project,'p',run(project),['a']);
 assert.equal(value.library_documents.length,2);
 const deps=value.library_dependencies;
 assert.deepEqual(deps.documents.map(d=>d.document.uuid),['sym','device','foot']);
 assert.equal(deps.summary.edges,2);assert.equal(deps.summary.unresolved_edges,0);
 assert.equal(deps.inheritance,'not-applied');assert.equal(deps.closure,'not-verified');
 assert.equal(value.library_claims.find(c=>c.key==='Footprint').state,'missing');
 assert.equal(deps.edges.find(e=>e.key==='Footprint').source.field,'/attributes/Footprint');
 const pack=value.package_candidates.components[0];
 assert.equal(pack.state,'package-candidate');assert.equal(pack.basis,'device-library-candidate');
 assert.equal(pack.number_candidates[0].state,'equal-number-declarations');
 assert.equal(pack.physical_mapping,'not-verified');assert.equal(pack.inheritance,'not-applied');
 assert.equal(pack.number_coverage.state,'one-to-one-declaration-candidate');
 assert.deepEqual(pack.number_coverage.blockers,[]);
});
function alterSource(project,transform){
 let bytes='';for(const d of project.observation.documents){bytes+=JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n';
  for(const a of d.atoms){const data=transform(d,a,structuredClone(a.data));bytes+=JSON.stringify(a.shell)+'||'+JSON.stringify(data)+'|\n';}}
 return bytes;
}
test('package candidates preserve duplicate pad numbers and unknown values without verified mapping',()=>{
 const project=withDevice();let bytes=alterSource(project,(d,a,data)=>data);
 bytes+=row('PAD','second',{num:'1'})+row('PAD','unknown',{num:null});
 const duplicate=observeBundle('duplicate.epru',Buffer.from(bytes));
 const pack=extractSourceModule(duplicate,'p',run(duplicate),['a']).package_candidates.components[0];
 assert.equal(pack.number_candidates[0].state,'ambiguous-number');
 assert.equal(pack.unknown_pad_numbers.length,1);assert.equal(pack.physical_mapping,'not-verified');
 assert.equal(pack.number_coverage.state,'incomplete');
 assert.ok(pack.number_coverage.blockers.includes('ambiguous-number'));
 assert.ok(pack.number_coverage.blockers.includes('unknown-pad-numbers'));
 const binding=sourceBindings(project).find(b=>b.uuid==='p');
 for(const selection of [[],['a','a'],['absent']])assert.throws(()=>observeModulePackages(project,binding,'p',selection));
});

test('package coverage distinguishes missing, extra, unknown and empty pad declarations',()=>{
 const project=withDevice();
 for(const [label,transform,expected] of [
  ['missing',(d,a,data)=>{if(a.type==='PAD')data.num='2';return data;},['pin-only','pad-only']],
  ['unknown',(d,a,data)=>{if(a.type==='PAD')data.num=null;return data;},['pin-only','unknown-pad-numbers']],
 ]){
  const changed=observeBundle(label+'.epru',Buffer.from(alterSource(project,transform)));
  const netlist=bindSourceModuleNetlist(changed,'p',run(changed),['a'],exportBytes());
  const coverage=netlist.module.package_candidates.components[0].number_coverage;
  for(const blocker of expected)assert.ok(coverage.blockers.includes(blocker));
  assert.ok(prepareModulePorts(netlist).generation.blockers.includes('incomplete-pin-pad-declarations'));
 }
 const empty=observeBundle('empty-pad.epru',Buffer.from(alterSource(project,(d,a,data)=>data)
  .split('\n').filter(line=>!line.includes('"type":"PAD"')).join('\n')));
 const coverage=extractSourceModule(empty,'p',run(empty),['a']).package_candidates.components[0].number_coverage;
 assert.ok(coverage.blockers.includes('empty-pad-inventory'));assert.ok(coverage.blockers.includes('pin-only'));
});
test('null instance footprint never inherits library; conflicting symbol and pin controls block candidate status',()=>{
 for(const [extra,state] of [[row('ATTR','fp-a',{parentId:'a',key:'Footprint',value:null}),'unresolved-footprint-reference'],
  [row('ATTR','fp-a',{parentId:'a',key:'Footprint',value:'sym'}),'conflicting-library-declarations']]){
  const project=withDevice();let bytes=alterSource(project,(d,a,data)=>data);
  // Insert page-owned override before the DEVICE document.
  bytes=bytes.replace(head('DEVICE','device'),extra+head('DEVICE','device'));
  const changed=observeBundle('override.epru',Buffer.from(bytes));
  assert.equal(extractSourceModule(changed,'p',run(changed),['a']).package_candidates.components[0].state,state);
 }
 const controlled=observeBundle('control.epru',Buffer.from(alterSource(withDevice(),(d,a,data)=>{
  if(d.doc_type==='SCH_PAGE'&&a.type==='COMPONENT'&&a.id==='a')data.pinMap={};return data;
 })));
 assert.equal(extractSourceModule(controlled,'p',run(controlled),['a']).package_candidates.components[0].state,'uninterpreted-instance-controls');
 const conflict=observeBundle('symbol-conflict.epru',Buffer.from(alterSource(withDevice(),(d,a,data)=>{
  if(d.doc_type==='DEVICE'&&a.type==='META')data.attributes.Symbol='different';return data;
 })));
 assert.equal(extractSourceModule(conflict,'p',run(conflict),['a']).package_candidates.components[0].state,'conflicting-library-declarations');
});
test('missing, wrong-type, empty and invalid DEVICE targets remain explicit',()=>{
 for(const [footprint,state] of [['absent','missing-document'],['sym','wrong-document-type'],['','empty-reference'],[null,'invalid-reference']]){
  const project=withDevice({footprint}),deps=extractSourceModule(project,'p',run(project),['a']).library_dependencies;
  assert.equal(deps.edges.find(e=>e.key==='Footprint').state,state);
  assert.equal(deps.summary.unresolved_edges,1);
  const value=extractSourceModule(project,'p',run(project),['a']);
  const baseline=extractSourceModule(withDevice({footprint}), 'p', run(withDevice({footprint})), ['a']);
  assert.deepEqual(value.library_claims,baseline.library_claims,
   'a broken DEVICE dependency does not rewrite component-level library claims');
 }
 const project=withDevice({secondMeta:true}),value=extractSourceModule(project,'p',run(project),['a']);
 const deps=value.library_dependencies;
 assert.equal(deps.edges.length,4);assert.equal(deps.issues[0].state,'ambiguous-device-metadata');
 assert.equal(deps.summary.unresolved_edges,2);
 const singleMeta=withDevice(),singleValue=extractSourceModule(singleMeta,'p',run(singleMeta),['a']);
 const normalizeClaims=claims=>JSON.parse(JSON.stringify(claims,(key,item)=>key==='sha256'?undefined:item));
 assert.deepEqual(normalizeClaims(value.library_claims),normalizeClaims(singleValue.library_claims),
  'ambiguous DEVICE metadata does not upgrade or erase component-level library claims');
});
test('missing META, invalid attributes and absent keys cannot become a complete dependency claim',()=>{
 for(const [suffix,state] of [['','missing-device-metadata'],[row('META','m',{attributes:null}),'invalid-device-attributes'],[row('META','m',{attributes:{}}),'missing-Symbol']]){
  const initial=fixture();let bytes='';
  for(const d of initial.observation.documents){bytes+=JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n';
   for(const a of d.atoms)bytes+=JSON.stringify(a.shell)+'||'+JSON.stringify(a.data)+'|\n';}
  const project=observeBundle('missing.epru',Buffer.from(bytes+head('DEVICE','device')+suffix));
  const binding=sourceBindings(project).find(b=>b.uuid==='p');
  const deps=observeLibraryDependencies(binding,['device']);
  assert.ok(deps.issues.some(i=>i.state===state));assert.equal(deps.edges.length,0);
  assert.equal(deps.closure,'not-verified');
  assert.throws(()=>observeLibraryDependencies(binding,['unknown']));
 }
});

test('ports retain extra unconnected export pins and explicit name or instance control conflicts',()=>{
 const project=fixture(),result=run(project);
 const exported=JSON.parse(exportBytes().toString());
 exported.components['uid-a'].pinInfoMap['2']={number:'2',name:'EXTRA',net:'',props:{}};
 const extra=prepareModulePorts(bindSourceModuleNetlist(project,'p',result,['a'],Buffer.from(JSON.stringify(exported))));
 assert.equal(extra.summary.unmapped_unconnected_export_pins,1);
 assert.equal(extra.unconnected_pins[0].mapping_state,'unmapped-source-pin');
 assert.equal(extra.unconnected_pins[0].intentional_nc,'unknown');
 assert.ok(extra.generation.blockers.includes('unmapped-export-pins'));
 assert.ok(extra.generation.blockers.includes('unresolved-nc-intent'));
 const source=alterSource(project,(d,a,data)=>data).replace(head('BOARD','b'),
  row('ATTR','pin-name',{parentId:'pin',key:'Pin Name',value:'OTHER'})+head('BOARD','b'));
 const disagreement=observeBundle('pin-name.epru',Buffer.from(source));
 const names=prepareModulePorts(bindSourceModuleNetlist(disagreement,'p',run(disagreement),['a'],exportBytes()));
 assert.ok(names.generation.blockers.includes('source-export-pin-name-disagreement'));
 for(const [kind,blocker] of [['control','uninterpreted-instance-controls'],['conflict','conflicting-library-declarations']]){
  const changed=observeBundle(kind+'.epru',Buffer.from(alterSource(withDevice(),(d,a,data)=>{
   if(kind==='control'&&d.doc_type==='SCH_PAGE'&&a.type==='COMPONENT'&&a.id==='a')data.pinMap={};
   if(kind==='conflict'&&d.doc_type==='DEVICE'&&a.type==='META')data.attributes.Symbol='different';
   return data;
  })));
  const ports=prepareModulePorts(bindSourceModuleNetlist(changed,'p',run(changed),['a'],exportBytes()));
  assert.ok(ports.generation.blockers.includes(blocker));
 }
});
