import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {mkdtemp,writeFile,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {OPERATIONS} from '../build/probe.js';
import {PROJECT_TREE_SOURCE} from '../build/project-tree.js';
import {LIBRARY_SOURCE,LIBRARY_DOCS,validateLibrary,checkLibraryRequest,observeLibrary} from '../build/library.js';

const request={session:'17',project_uuid:'project-1',device_uuid:'device-1',library_uuid:'device-lib',cli_version:'4.1.117.3627a1cf'};
function fixture(parts=['A','B']){
 const calls=[];
 const project={uuid:'project-1',itemType:'Project',name:'Synthetic',friendlyName:'Synthetic',data:[]};
 const device={uuid:'device-1',libraryUuid:'device-lib',association:{symbol:{uuid:'symbol-1',libraryUuid:'symbol-lib',type:2},footprint:{uuid:'footprint-1',libraryUuid:'footprint-lib'}},subPartNames:parts};
 const record=(op,fn)=>async(...args)=>{calls.push([op,...args]);return fn(...args);};
 const eda={dmt_Project:{getCurrentProjectInfo:record('project',()=>project),getReadyState:record('ready',()=> 'ready')},
 lib_Device:{get:record('device',()=>device)},lib_Symbol:{get:record('symbol',()=>({uuid:'symbol-1',libraryUuid:'symbol-lib'})),
 getGeometry:record('symbol-geometry',(_id,_lib,part)=>({uuid:'symbol-1',...(part?{subPartName:part}:{}),pins:[{pinId:'pin-1',pinNumber:'1',x:0,y:0,rotation:0}]}))},
 lib_Footprint:{get:record('footprint',()=>({uuid:'footprint-1',libraryUuid:'footprint-lib'})),getGeometry:record('footprint-geometry',()=>({uuid:'footprint-1',pads:[{padId:'pad-1',padNumber:'1',x:0,y:0,rotation:0}]}))}};
 return {eda,device,calls,project,run:()=>vm.runInNewContext(`(async()=>{${LIBRARY_SOURCE}})()`,{eda,__CLI__:{args:{project_uuid:request.project_uuid,device_uuid:request.device_uuid,library_uuid:request.library_uuid}}})};
}
test('cross-library links and every declared subpart are read explicitly; units stay distinct',async()=>{
 const f=fixture(),v=await f.run(),s=await validateLibrary(v,request);
 assert.equal(v.state,'captured');assert.equal(s.subpart_count,2);assert.equal(s.symbol_coordinate_unit,'10-mil');assert.equal(s.footprint_coordinate_unit,'mil');
 assert.deepEqual(f.calls.filter(c=>c[0]==='symbol-geometry'),[['symbol-geometry','symbol-1','symbol-lib','A'],['symbol-geometry','symbol-1','symbol-lib','B']]);
 assert.deepEqual(f.calls.find(c=>c[0]==='footprint'),['footprint','footprint-1','footprint-lib']);
 assert.equal(s.design_use,'not-authorized');assert.equal(s.physical_pin_correspondence,'not-proven');
});
test('undefined and thrown read failures retain distinct trace and stop dependent calls',async()=>{
 for(const thrown of [false,true]){
  const f=fixture();f.eda.lib_Symbol.getGeometry=async()=>{if(thrown)throw new Error('unavailable');return undefined;};
  const v=await f.run();assert.equal(v.state,'incomplete');assert.equal(v.reads.at(-1).state,thrown?'error':'undefined');
  assert.equal(f.calls.some(c=>c[0]==='footprint'),false);await assert.rejects(()=>validateLibrary(v,request));
 }
});
test('wrong identities, deprecated conflicts, invalid subparts and absent footprint never complete',async()=>{
 for(const mutate of [f=>f.device.uuid='wrong',f=>f.device.association.symbolUuid='wrong',f=>f.device.association.footprintUuid='wrong',f=>f.device.subPartNames=['A','A'],f=>delete f.device.association.footprint,f=>f.device.association.symbol.type=17]){
  const f=fixture();mutate(f);const v=await f.run();assert.equal(v.state,'incomplete');await assert.rejects(()=>validateLibrary(v,request));
 }
});
test('end-sample device and project changes remain incomplete with original before values',async()=>{
 for(const changed of ['device','project']){
  const f=fixture();let n=0;
  if(changed==='device')f.eda.lib_Device.get=async()=>{if(n++)f.device.association.symbol.uuid='changed';return f.device;};
  else f.eda.dmt_Project.getCurrentProjectInfo=async()=>{if(n++)f.project.name='changed';return f.project;};
  const v=await f.run();assert.equal(v.state,'incomplete');assert.match(v.error,/changed/);
  assert.equal(v.reads.find(r=>r.operation==='device-before').value.association.symbol.uuid,'symbol-1');
 }
});
test('trace truncation, operation tampering and malformed returned geometry fail full replay',async()=>{
 for(const mutate of [v=>v.reads.pop(),v=>v.reads[2].operation='forged',v=>v.reads.find(r=>r.operation==='symbol-geometry').value.pins[0].pinNumber=7,v=>v.reads.find(r=>r.operation==='footprint-geometry').value.pads.push({padId:'pad-1',padNumber:'2',x:0,y:0,rotation:0})]){
  const v=JSON.parse(JSON.stringify(await fixture().run()));mutate(v);await assert.rejects(()=>validateLibrary(v,request));
 }
 const f=fixture();f.eda.lib_Symbol.getGeometry=async()=>({uuid:'symbol-1',pins:[],x:NaN});const v=await f.run();assert.equal(v.state,'incomplete');assert.match(v.error,/numeric/);
});
test('single-part read omits subpart argument and duplicate numbers are disclosed',async()=>{
 const f=fixture([]),g=f.eda.lib_Footprint.getGeometry;
 f.eda.lib_Footprint.getGeometry=async()=>{const v=await g();v.pads.push({...v.pads[0],padId:'pad-2'});return v;};
 const v=await f.run(),s=await validateLibrary(v,request);
 assert.deepEqual(f.calls.find(c=>c[0]==='symbol-geometry'),['symbol-geometry','symbol-1','symbol-lib']);
 assert.ok(s.shortages.includes('empty-or-duplicate-number'));
});
test('request identities and disconnected preflight stop before library invocation',async()=>{
 assert.throws(()=>checkLibraryRequest({...request,device_uuid:'x\n'}));
 const calls=[];const runner=async(_b,args)=>{calls.push(args);return {transport:'spawn-error',exit_code:null,stdout:'',stderr:'',error:'synthetic unavailable',duration_ms:1};};
 const report=await observeLibrary(fileURLToPath(new URL('../build/library.js',import.meta.url)),request,100,runner);
 assert.equal(report.state,'incomplete');assert.equal(report.invocation,null);assert.equal(calls.some(c=>c[0]==='invoke'),false);
});
test('complete adapter uses fixed docs and one library invocation; timeout is never retried',async()=>{
 const value=JSON.parse(JSON.stringify(await fixture().run())),project=value.reads[0].value;
 const raw=v=>({transport:'completed',exit_code:0,stdout:JSON.stringify({ok:true,value:v}),stderr:'',error:null,duration_ms:1});
 for(const timeout of [false,true]){
  const calls=[];
  const runner=async(_b,args)=>{
   calls.push(args);
   const op=Object.entries(OPERATIONS).find(([,a])=>JSON.stringify(a)===JSON.stringify(args))?.[0];
   if(op==='version')return {...raw(null),stdout:'JLCEDA Pro '+request.cli_version};
   if(op==='doctor')return raw({connected:true,versionMatch:true});
   if(op==='sessions')return raw([{sessionId:'17'}]);
   if(op==='project')return raw({callPath:'dmt_Project',methods:[{name:'getCurrentProjectInfo'},{name:'getReadyState'}]});
   if(op==='schematic')return raw({callPath:'dmt_Schematic',methods:[]});
   if(op==='board')return raw({callPath:'dmt_Board',methods:[]});
   if(op)return raw({query:args.at(-1),total:0,matches:[]});
   if(args[0]==='invoke'&&args[4]===PROJECT_TREE_SOURCE)return raw({schema_version:1,project_uuid:request.project_uuid,ready_before:'ready',ready_after:'ready',before:project,after:project});
   if(args[0]==='invoke'){assert.equal(args[4],LIBRARY_SOURCE);return timeout?{...raw(value),transport:'timeout',exit_code:null}:raw(value);}
   const entry=LIBRARY_DOCS.find(([c,m])=>c===args[3]&&m===args[5]);assert.ok(entry);return raw({returns:{type:entry[2]},isAsync:true});
  };
  const report=await observeLibrary(fileURLToPath(new URL('../build/library.js',import.meta.url)),request,1000,runner);
  assert.equal(report.state,timeout?'incomplete':'observed',report.error);
  assert.deepEqual(Object.keys(report.tree_report.request).sort(),['cli_version','project_uuid','session']);
  if(!timeout){await mkdir('../../.runtime/r41-validation',{recursive:true});await writeFile('../../.runtime/r41-validation/node-synthetic-report.json',JSON.stringify(report,null,2)+'\n');}
  assert.equal(calls.filter(a=>a[0]==='invoke'&&a[4]===LIBRARY_SOURCE).length,1);
  if(timeout)assert.equal(report.summary,null);
 }
});
test('library CLI refuses overwrite, C output, injected code and invalid budget before invoking',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'library-cli-'));
 try{
  const bin=join(dir,'unused.exe'),out=join(dir,'existing.json');await writeFile(bin,'must never execute');await writeFile(out,'preserve');
  const base=['build/library-cli.js','--cli',bin,'--output',out,'--session',request.session,'--project-uuid',request.project_uuid,'--device-uuid',request.device_uuid,'--library-uuid',request.library_uuid,'--cli-version',request.cli_version];
  const existing=spawnSync(process.execPath,base,{encoding:'utf8'});assert.equal(existing.status,1);assert.match(existing.stderr,/EEXIST/);assert.equal(await readFile(out,'utf8'),'preserve');
  for(const extra of [['--code','return 1'],['--timeout-ms','1']]){
   const args=[...base];args[args.indexOf('--output')+1]=join(dir,'new.json');
   assert.equal(spawnSync(process.execPath,[...args,...extra],{encoding:'utf8'}).status,1);await assert.rejects(readFile(join(dir,'new.json')));
  }
  const args=[...base];args[args.indexOf('--output')+1]='C:/forbidden-project-output.json';
  const c=spawnSync(process.execPath,args,{encoding:'utf8'});assert.equal(c.status,1);assert.match(c.stderr,/D: path/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('compiled library template matches versioned independent consumer source',()=>{
 const t=JSON.parse(readFileSync('../../knowledge/config/jlceda-library-template-v1.json','utf8'));
 assert.equal(t.source,LIBRARY_SOURCE);
 assert.deepEqual(t.documentation,LIBRARY_DOCS.map(([c,m])=>['doc','api','--class-name',c,'--method-name',m]));
 assert.deepEqual(t.returns,LIBRARY_DOCS.map(v=>v[2]));
});
