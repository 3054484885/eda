import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyLibraryImportEvidence} from '../build/library-import-evidence.js';
import {observeBundle} from '../build/source-bundle.js';
import {sourceBindings} from '../build/source-context.js';
import {observeModulePackages} from '../build/source-module-package.js';
import {resolvePackageWitnesses} from '../build/source-package-witness.js';
import {compareBoundPackageLibrary} from '../build/source-package-library-binding.js';
import {observeProject} from '../build/source-project.js';
import {compileModuleLibraryClosure} from '../build/module-library-closure.js';

const sha=b=>createHash('sha256').update(b).digest('hex');
// Small stored ZIP fixture; actual production extraction is Python ZIP/CRC.
function zip(files){
 let offset=0;const chunks=[],directory=[];
 for(const [name,text] of Object.entries(files)){
  const n=Buffer.from(name),data=Buffer.from(text);let crc=0xffffffff;
  for(const byte of data){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}crc=(crc^0xffffffff)>>>0;
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);
  local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(n.length,26);
  chunks.push(local,n,data);
  const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);
  central.writeUInt32LE(crc,16);central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);
  central.writeUInt16LE(n.length,28);central.writeUInt32LE(offset,42);directory.push(central,n);offset+=30+n.length+data.length;
 }
 const tail=Buffer.alloc(22),dir=Buffer.concat(directory);tail.writeUInt32LE(0x06054b50);tail.writeUInt16LE(Object.keys(files).length,8);
 tail.writeUInt16LE(Object.keys(files).length,10);tail.writeUInt32LE(dir.length,12);tail.writeUInt32LE(offset,16);
 return Buffer.concat([...chunks,dir,tail]);
}
function fixture(){
 const mapping=['device','symbol','footprint'].map((kind,i)=>({kind,source_uuid:String(i+1).repeat(16),target_uuid:String(i+4).repeat(16)}));
 const page={project_uuid:'a'.repeat(64),page_uuid:'b'.repeat(16)},added={primitiveId:'instance',designator:'R1'};
 const attrs=side=>({Symbol:mapping[1][side+'_uuid'],Footprint:mapping[2][side+'_uuid'],Value:'10k',
  SymbolName:JSON.stringify({name:'Symbol',uuid:mapping[1][side+'_uuid'],source:''}),
  FootprintName:JSON.stringify({name:'Package',uuid:mapping[2][side+'_uuid'],source:''})});
 const device={uuid:mapping[0].source_uuid,version:'v1',display_title:'Part',attributes:attrs('source'),custom_tags:'[]',images:[],source:'original'};
 const metadata={devices:{[device.uuid]:device},symbols:{[mapping[1].source_uuid]:{uuid:mapping[1].source_uuid}},
  footprints:{[mapping[2].source_uuid]:{uuid:mapping[2].source_uuid}}};
 const row=(type,id,data)=>JSON.stringify({type,ticket:1,...(id?{id}:{})})+'||'+JSON.stringify(data)+'|\n';
 const head=(type,uuid)=>row('DOCHEAD',null,{docType:type,uuid,client:'local',version:'v1',editVersion:'test',user:{}});
 const libraries=side=>head('SYMBOL',mapping[1][side+'_uuid'])+row('PART','Part.1',{})+row('PIN','pin',{partId:'Part.1',x:0,y:0})+
  row('ATTR','pin-num',{parentId:'pin',partId:'Part.1',key:'Pin Number',value:'1'})+
  row('ATTR','pin-name',{parentId:'pin',partId:'Part.1',key:'Pin Name',value:'1'})+
  head('FOOTPRINT',mapping[2][side+'_uuid'])+row('PAD','pad',{num:'1'});
 const targetMeta={attributes:attrs('target'),title:'Part',source:'original',tags:[],images:[]};
 const targetAttrs={Device:mapping[0].target_uuid,Symbol:mapping[1].target_uuid,Footprint:null,'Unique ID':'new',Designator:'R1'};
 const component={x:100,y:-50,rotation:0,isMirror:false,partId:'Part.1'};
 const request={schema_version:1,kind:'owned-library-file-placement-request',page,context:{schematicName:'S',pageName:'P'},
  file:{name:'part.elibz2'},expected:{deviceUuid:device.uuid,name:'Part',symbolUuid:mapping[1].source_uuid,footprintUuid:mapping[2].source_uuid,
   properties:{Value:'10k',SymbolName:device.attributes.SymbolName,FootprintName:device.attributes.FootprintName},
   pins:[{pinNumber:'1',pinName:'1',dx:0,dy:0}]},x:100,y:50};
 const doc={uuid:page.page_uuid,parentProjectUuid:page.project_uuid,documentType:1,tabId:'tab'};
 const before={after:doc,components:[],netlist:JSON.stringify({components:{}})};
 const props={Device:mapping[0].target_uuid,Symbol:mapping[1].target_uuid,Footprint:mapping[2].target_uuid,
  'Unique ID':'new',Designator:'R1',Value:'10k'};
 const source={...added,subPartName:'Part.1',x:100,y:50,rotation:0,mirror:false,properties:props,
  pins:[{pinNumber:'1',pinName:'1',x:100,y:50}]};
 const observation={schema_version:1,kind:'owned-library-file-placement',before,old_wires:[],add:{ok:true,value:added},
  immediate:{after:doc,components:[{...added,uniqueId:'new',x:100,y:50,rotation:0,mirror:false,
   component:{uuid:mapping[0].target_uuid,name:'Part'},symbol:{uuid:mapping[1].target_uuid,name:'Symbol'},
   footprint:{uuid:mapping[2].target_uuid,name:'Package'}}],netlist:JSON.stringify({components:{new:{props:{...props,FootprintName:'Package'},
    pinInfoMap:{'1':{number:'1',name:'1',net:''}}}}})},
  verification_observations:[{source,wires:[]}],identity_mapping_candidate:{target_project_uuid:page.project_uuid,primitive_id:added.primitiveId,mapping}};
 let extra='',targetText='';
 const repack=()=>{
  const original=zip({'original.elibu':libraries('source'),'device2.json':JSON.stringify(metadata)});
  request.file.base64=original.toString('base64');request.file.sha256=sha(original);
  observation.archive_sha256=request.file.sha256;observation.identity_mapping_candidate.archive_sha256=request.file.sha256;
  targetText=head('DEVICE',mapping[0].target_uuid)+row('META','META',targetMeta)+libraries('target')+
   head('BOARD','c'.repeat(16))+row('META','META',{title:'Board'})+
   head('SCH','d'.repeat(16))+row('META','META',{title:'S',board:'c'.repeat(16)})+
   head('SCH_PAGE',page.page_uuid)+row('META','META',{title:'P',schematic:'d'.repeat(16)})+row('COMPONENT',added.primitiveId,component)+
   Object.entries(targetAttrs).map(([key,value],i)=>row('ATTR','attr'+i,{parentId:added.primitiveId,key,value})).join('')+extra;
  const target=zip({'project.epru':targetText,'project2.json':JSON.stringify({title:'Target'})});
  observation.target_archive_observation={state:'value',archive_kind:'epro2',name:'target.epro2',size:target.length,base64:target.toString('base64')};
 };
 repack();return {request,observation,device,targetMeta,targetAttrs,component,repack,targetText:()=>targetText,extra:v=>{extra=v;}};
}

test('recorded import witness resolves only effective package; original null and source bytes stay unchanged',()=>{
 const f=fixture(),project=observeBundle('target.epru',Buffer.from(f.targetText()));
 const binding=sourceBindings(project).find(b=>b.uuid===f.request.page.page_uuid);
 const before=structuredClone(project);
 const raw=observeModulePackages(project,binding,f.request.page.page_uuid,['instance']).components[0];
 assert.equal(raw.state,'unresolved-footprint-reference');assert.equal(raw.pads.length,0);
 const pack=observeModulePackages(project,binding,f.request.page.page_uuid,['instance'],[{request:f.request,observation:f.observation}]).components[0];
 assert.equal(pack.state,'package-candidate');assert.equal(pack.basis,'recorded-import-witness');
 assert.equal(pack.library_comparisons.footprint.instance.claims[0].value,null);
 assert.equal(pack.pads.length,1);assert.equal(pack.number_coverage.state,'one-to-one-declaration-candidate');
 assert.equal(pack.effective_reference_witness.freshness,'not-verified');
 assert.equal(pack.effective_reference_witness.save_authorized,false);
 assert.equal(pack.effective_reference_witness.scope,'exact-exported-epru-selected-instance');
 assert.equal(pack.effective_reference_witness.project_identity,'not-verified');
 assert.equal(pack.effective_reference_witness.host_observation_authenticity,'not-verified');
 assert.equal(pack.effective_reference_witness.report_origin,'caller-supplied-record-recomputed');
 assert.deepEqual(project,before);
});

function folderProject(text,pageUuid,{includeLibraries=false,edit=(type,data)=>data}={}){
 const row=(type,id,data)=>JSON.stringify({type,ticket:1,...(id?{id}:{})})+'||'+JSON.stringify(data)+'|\n';
 const rows=text.split('\n'),pageRows=[];let active=false,library=false;
 for(const line of rows){if(!line)continue;const separator=line.indexOf('||');
  if(separator<0)throw Error('Invalid EPRU row in fixture');
  const shell=JSON.parse(line.slice(0,separator)),data=JSON.parse(line.slice(separator+2).replace(/\|$/,''));
  if(shell.type==='DOCHEAD'){
   if(active)break;
   active=data.docType==='SCH_PAGE'&&data.uuid===pageUuid;
   library=['DEVICE','SYMBOL','FOOTPRINT'].includes(data.docType);
  }
  if(active||(includeLibraries&&library))pageRows.push(row(shell.type,shell.id,edit(shell.type,data)));
 }
 if(!pageRows.length)throw Error('Selected page absent from EPRU fixture');
 const manifest={format:'folder',profile:{boards:{board:{uuid:'board'}},schematics:{sch:{uuid:'sch',name:'Main',board:'board'}},
  sheets:{[pageUuid]:{uuid:pageUuid,title:'Page',schematic_uuid:'sch'}},pcbs:{},panels:{},blockSymbols:{},simSchematics:{},simulations:{}}};
 const files=new Map([['Generated.eprj3',Buffer.from(JSON.stringify(manifest))],
  ['sch/Main/Main.ecfg',Buffer.from(row('DOCHEAD',null,{docType:'SCH',uuid:'sch',client:'c'})+row('META','META',{board:'board'}))],
  ['sch/Main/Page.esch2',Buffer.from(pageRows.join(''))]]);
 return observeProject('Generated.eprj3',files);
}

test('matching instance declarations cannot transfer archive evidence to an EPRJ3 folder',()=>{
 const f=fixture(),project=folderProject(f.targetText(),f.request.page.page_uuid);
 const binding=sourceBindings(project).find(b=>b.uuid===f.request.page.page_uuid),input={request:f.request,observation:f.observation};
 assert.ok(binding);
 assert.throws(()=>resolvePackageWitnesses(binding,f.request.page.page_uuid,['instance'],[input]),/requires selected local DEVICE document/);
});

test('folder witness binds all three libraries and normalizes the supported symbol axis',()=>{
 const f=fixture(),page=f.request.page.page_uuid,input={request:f.request,observation:f.observation};
 const original=f.targetText();
 const target=original.replace('"partId":"Part.1","x":0,"y":0','"partId":"Part.1","x":0,"y":0,"yAxisDirection":"up"');
 assert.notEqual(target,original);
 const find=p=>sourceBindings(p).find(b=>b.uuid===page);
 const project=folderProject(target,page,{includeLibraries:true});
 const [pack]=observeModulePackages(project,find(project),page,['instance'],[input]).components;
 assert.equal(pack.state,'package-candidate');
 assert.equal(pack.effective_reference_witness.scope,'folder-selected-instance-and-library-declarations');
 assert.equal(pack.physical_mapping,'not-verified');
 for(const [text,expected] of [
  [original.replace('"num":"1"','"num":"2"'),/FOOTPRINT declarations differ/],
  [original.replace('"title":"Part"','"title":"Different"'),/DEVICE declarations differ/],
  [target.replace('"y":0,"yAxisDirection":"up"','"y":5,"yAxisDirection":"up"'),/SYMBOL declarations differ/],
  [target.replace('"yAxisDirection":"up"','"yAxisDirection":"other"'),/Unsupported library axis/],
 ]){
  assert.notEqual(text,target);
  const changed=folderProject(text,page,{includeLibraries:true});
  assert.throws(()=>resolvePackageWitnesses(find(changed),page,['instance'],[input]),expected);
 }
 const overridden=folderProject(target,page,{includeLibraries:true,edit:(type,data)=>type==='COMPONENT'?{...data,attrs:{Footprint:'changed'}}:data});
 assert.throws(()=>resolvePackageWitnesses(find(overridden),page,['instance'],[input]),/selected instance declarations differ/);
});

test('different EPRU bytes reject witness even if selected instance attributes are unchanged',()=>{
 const f=fixture();
 const text=f.targetText().replace('"num":"1"','"num":"2"');
 assert.notEqual(text,f.targetText());
 const binding=sourceBindings(observeBundle('target.epru',Buffer.from(text))).find(b=>b.uuid===f.request.page.page_uuid);
 assert.throws(()=>resolvePackageWitnesses(binding,f.request.page.page_uuid,['instance'],[{request:f.request,observation:f.observation}]),/exported EPRU bytes differ/);
});

test('package witness rejects wrong page/selection, duplicates and forged verification summaries',()=>{
 const f=fixture(),project=observeBundle('target.epru',Buffer.from(f.targetText()));
 const binding=sourceBindings(project).find(b=>b.uuid===f.request.page.page_uuid);
 const input={request:f.request,observation:f.observation};
 assert.throws(()=>resolvePackageWitnesses(binding,'other',['instance'],[input]),/page/);
 assert.throws(()=>resolvePackageWitnesses(binding,f.request.page.page_uuid,['other'],[input]),/instance/);
 assert.throws(()=>resolvePackageWitnesses(binding,f.request.page.page_uuid,['instance'],[input,input]),/instance/);
 assert.throws(()=>resolvePackageWitnesses(binding,f.request.page.page_uuid,['instance'],[{request:f.request,observation:{status:'immediate-remapped-import-evidence-matched'}}]));
 assert.throws(()=>resolvePackageWitnesses(binding,f.request.page.page_uuid,['instance'],Array(33).fill(input)),/32/);
});
test('owner binds original ZIP bytes, mapped content, actual instance and full pins without altering request',()=>{
 const f=fixture(),original=structuredClone(f.request),observed=structuredClone(f.observation);
 const result=verifyLibraryImportEvidence(f.request,f.observation);
 assert.equal(result.status,'immediate-remapped-import-evidence-matched');assert.equal(result.save_authorized,false);
 assert.equal(result.engineering_verified,false);assert.equal(result.primitive_id,'instance');
 assert.deepEqual(f.request,original);assert.deepEqual(f.observation,observed);assert.match(result.target_archive_sha256,/^[a-f0-9]{64}$/);
});
test('unrelated archives, mapping, page and instance references cannot authorize remapped identity',()=>{
 for(const change of [f=>f.observation.archive_sha256='0'.repeat(64),
  f=>f.observation.identity_mapping_candidate.target_project_uuid='0'.repeat(64),
  f=>f.observation.identity_mapping_candidate.primitive_id='other',
  f=>f.observation.identity_mapping_candidate.mapping[1].source_uuid='9'.repeat(16),
  f=>{f.targetAttrs.Device='9'.repeat(16);f.repack();},
  f=>{f.component.y=50;f.repack();},f=>{f.targetAttrs.Designator='R2';f.repack();},
  f=>{f.targetMeta.attributes.Value='1k';f.repack();},
  f=>{f.targetAttrs.Value='1k';f.repack();},
  f=>{f.request.expected.properties.Value='different';}]){
  const f=fixture();change(f);assert.throws(()=>verifyLibraryImportEvidence(f.request,f.observation));
 }
});
test('content presence does not conceal changed baseline, missing pin, occupied network or corrupt archive',()=>{
 for(const change of [f=>f.observation.verification_observations[0].source.pins=[],
  f=>f.observation.verification_observations[0].wires=[{id:'unexpected'}],
  f=>{const n=JSON.parse(f.observation.immediate.netlist);n.components.new.pinInfoMap['1'].net='VCC';f.observation.immediate.netlist=JSON.stringify(n);},
  f=>{f.observation.target_archive_observation.base64=Buffer.from('PK\x03\x04invalid').toString('base64');f.observation.target_archive_observation.size=11;},
  f=>{f.observation.verification_observations.push(structuredClone(f.observation.verification_observations[0]));},
  f=>{f.extra('{"type":"ATTR","ticket":1,"id":"duplicate"}||{"parentId":"instance","key":"Device","value":"4444444444444444"}|\n');f.repack();}]){
  const f=fixture();change(f);assert.throws(()=>verifyLibraryImportEvidence(f.request,f.observation));
 }
});
test('simultaneous truncation of request, Source and netlist cannot hide an original symbol pin',()=>{
 const f=fixture();f.request.expected.pins=[{pinNumber:'2',pinName:'2',dx:0,dy:0}];
 f.observation.verification_observations[0].source.pins=[{pinNumber:'2',pinName:'2',x:100,y:50}];
 const n=JSON.parse(f.observation.immediate.netlist);n.components.new.pinInfoMap={'2':{number:'2',name:'2',net:''}};
 f.observation.immediate.netlist=JSON.stringify(n);
 assert.throws(()=>verifyLibraryImportEvidence(f.request,f.observation),/every original symbol pin/);
});
test('omitting a requested property cannot conceal wrong inherited Source and netlist values',()=>{
 const f=fixture();delete f.request.expected.properties.Value;
 f.observation.verification_observations[0].source.properties.Value='1k';
 const n=JSON.parse(f.observation.immediate.netlist);n.components.new.props.Value='1k';
 f.observation.immediate.netlist=JSON.stringify(n);
 assert.throws(()=>verifyLibraryImportEvidence(f.request,f.observation),/template property mismatch/);
});


test('folder axis conversion compares nonzero, paired-null and malformed coordinates on both sides',()=>{
 const f=fixture(),page=f.request.page.page_uuid,input={request:f.request,observation:f.observation};
 const target=f.targetText().replace('"partId":"Part.1","x":0,"y":0','"partId":"Part.1","x":0,"y":9');
 // PIN geometry is part of the original library comparison, so test the folder
 // projection independently of the separate original import verifier.
 const verified=verifyLibraryImportEvidence(input.request,input.observation);
 const symbolize=(x,y)=>{const item=verified.libraries.find(l=>l.binding.docType==='SYMBOL');
  return {...verified,libraries:verified.libraries.map(l=>l!==item?l:{...l,target:{...l.target,rows:l.target.rows.map(r=>
   r.type==='PIN'?{...r,data:{...r.data,y:9}}:r.id==='pin-name'?{...r,data:{...r.data,x,y}}:r)}})};};
 const find=p=>sourceBindings(p).find(b=>b.uuid===page).observation.documents;
 const local=(x,y,axis='up',pinY=-9)=>find(folderProject(target,page,{includeLibraries:true,edit:(type,data)=>{
  if(type==='PIN')return {...data,y:pinY,yAxisDirection:axis};
  if(type==='ATTR'&&data.key==='Pin Name')return {...data,x,y,yAxisDirection:axis};
  return data;
 }}));
 assert.doesNotThrow(()=>compareBoundPackageLibrary(local(2,-4),symbolize(2,4)));
 assert.doesNotThrow(()=>compareBoundPackageLibrary(local(null,null),symbolize(null,null)));
 assert.throws(()=>compareBoundPackageLibrary(local(2,-4,'up',9),symbolize(2,4)),/SYMBOL declarations differ/);
 for(const [x,y,archiveY] of [[null,4,-4],[2,null,null],[undefined,4,-4]]){
  assert.throws(()=>compareBoundPackageLibrary(local(x,y),symbolize(x,archiveY)),/Unsupported library axis coordinate/);
 }
});
test('module library closure consumes independently recomputed package witness without promoting authority',()=>{
 const f=fixture(),project=observeBundle('target.epru',Buffer.from(f.targetText()));
 const binding=sourceBindings(project).find(b=>b.uuid===f.request.page.page_uuid);
 const inputs=[{request:f.request,observation:f.observation}];
 const observed=observeModulePackages(project,binding,f.request.page.page_uuid,['instance'],inputs);
 const component=observed.components[0];
 const modulePackage={schema_version:1,kind:'jlceda-module-evidence-package',state:'candidate',review_state:'candidate-unreviewed',
  source_snapshot:{snapshot_id:'fixture-snapshot',root_sha256:sha(Buffer.from(f.targetText())),revision:'fixture-revision'},
  source_page:{page_uuid:f.request.page.page_uuid},
  module:{candidate_id:'fixture-module',components:[{component_id:'instance',source:component.component_source}],conflicts:[],unknowns:[]}};
 const componentObservation={component_id:'instance',observations:[{source_snapshot:modulePackage.source_snapshot}],
  device:{source_uuid:component.device.uuid,target_uuid:component.device.uuid,source_revision:'source-v1',target_revision:'target-v1'},
  symbol:{source_uuid:'source-symbol',target_uuid:'target-symbol',source_revision:'source-v1',target_revision:'target-v1'},
  footprint:{source_uuid:component.reference??'source-footprint',target_uuid:component.reference??'target-footprint',source_revision:'source-v1',target_revision:'target-v1'},
  model3d:{source_uuid:'source-model',target_uuid:'target-model',source_revision:'source-v1',target_revision:'target-v1'},
  pins:component.pins,pads:component.pads,pin_pad:component.number_candidates.map(row=>({pin:row.number,pad:row.number,state:'candidate'})),
  revision:{source:'source-v1',target:'target-v1'},uuid_remap:{state:'candidate'}};
 const result=compileModuleLibraryClosure({module_package:modulePackage,component_observations:[componentObservation],witness_context:{
  project,binding,page_uuid:f.request.page.page_uuid,package_witnesses:inputs}});
 const recomputed=result.components[0].recomputed_package_observation;
 assert.deepEqual(recomputed,component);
 assert.equal(recomputed.effective_reference_witness.report_origin,'caller-supplied-record-recomputed');
 assert.equal(recomputed.effective_reference_witness.save_authorized,false);
 assert.equal(recomputed.effective_reference_witness.freshness,'not-verified');
 assert.ok(['unknown','blocked'].includes(result.state));
 assert.ok(result.blockers.length>0);
 assert.equal(result.engineering_verified,undefined);
 assert.equal(result.assessments.engineering_verification,'not-run');
 assert.equal(recomputed.host_verification,'not-run');
});

test('M4.1-B rejects caller component claims that differ from recomputed source evidence',()=>{
 const buildInput=()=>{
  const f=fixture(),project=observeBundle('target.epru',Buffer.from(f.targetText()));
  const binding=sourceBindings(project).find(b=>b.uuid===f.request.page.page_uuid);
  const inputs=[{request:f.request,observation:f.observation}];
  const component=observeModulePackages(project,binding,f.request.page.page_uuid,['instance'],inputs).components[0];
  const modulePackage={schema_version:1,kind:'jlceda-module-evidence-package',state:'candidate',review_state:'candidate-unreviewed',
   source_snapshot:{snapshot_id:'fixture-snapshot',root_sha256:sha(Buffer.from(f.targetText())),revision:'fixture-revision'},
   source_page:{page_uuid:f.request.page.page_uuid},
   module:{candidate_id:'fixture-module',components:[{component_id:'instance',source:component.component_source}],conflicts:[],unknowns:[]}};
  const identity=(source_uuid,target_uuid)=>({source_uuid,target_uuid,source_revision:'source-v1',target_revision:'target-v1'});
  const claim={component_id:'instance',observations:[{source_snapshot:modulePackage.source_snapshot}],
   device:identity(component.device.uuid,component.device.uuid),
   symbol:identity(component.library_comparisons.symbol.instance.value,'target-symbol'),
   footprint:identity(component.library_comparisons.footprint.instance.value,'target-footprint'),
   model3d:identity('source-model','target-model'),pins:component.pins,pads:component.pads,
   pin_pad:component.number_candidates.map(row=>({pin:row.number,pad:row.number,state:'candidate'})),
   revision:{source:'source-v1',target:'target-v1'},uuid_remap:{state:'verified',mapping:[]}};
  const context={project,binding,page_uuid:f.request.page.page_uuid,package_witnesses:inputs};
  return {modulePackage,claim,context};
 };
 for(const key of ['line','document_uuid','document_type','atom_id']){
  const {modulePackage,claim,context}=buildInput();
  const row=modulePackage.module.components[0];
  row.source={...row.source,[key]:key==='line'?row.source.line+1:'forged'};
  const result=compileModuleLibraryClosure({module_package:modulePackage,component_observations:[claim],witness_context:context});
  assert.equal(result.state,'blocked');
  assert.equal(result.components[0].recomputed_package_observation,null);
  assert.ok(result.blockers.some(row=>row.path==='/module_package/module/components/source'));
 }
 {
  const {modulePackage,claim,context}=buildInput();
  const actual=compileModuleLibraryClosure({module_package:modulePackage,component_observations:[claim],witness_context:context});
  const detached={...context,binding:{...context.binding,observation:{...context.binding.observation,documents:[]}}};
  const recomputed=compileModuleLibraryClosure({module_package:modulePackage,component_observations:[claim],witness_context:detached});
  assert.ok(actual.components[0].recomputed_package_observation);
  assert.deepEqual(recomputed,actual,'the supplied binding cannot replace the project-owned documents');
 }
 const cases=[
  ['device',claim=>{claim.device.source_uuid='forged-device';},'/device/source_uuid'],
  ['symbol',claim=>{claim.symbol.source_uuid='forged-symbol';},'/symbol/source_uuid'],
  ['footprint',claim=>{claim.footprint.source_uuid='forged-footprint';},'/footprint/source_uuid'],
  ['revision',claim=>{claim.revision.source='forged-revision';},'/revision/source'],
  ['pins',claim=>{claim.pins[0]={...claim.pins[0],number:'forged-pin'};},'/pins'],
  ['pads',claim=>{claim.pads[0]={...claim.pads[0],number:'forged-pad'};},'/pads'],
 ];
 for(const [label,mutate,path] of cases){
  const {modulePackage,claim,context}=buildInput();mutate(claim);
  const result=compileModuleLibraryClosure({module_package:modulePackage,component_observations:[claim],witness_context:context});
  assert.ok(result.components[0].blockers.some(blocker=>blocker.path===path),`${label} tampering should identify ${path}`);
  assert.ok(['blocked','unknown'].includes(result.state));
  assert.equal(result.assessments.engineering_verification,'not-run');
  assert.equal(result.engineering_verified,undefined);
 }
});
