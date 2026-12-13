import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyLibraryImportEvidence} from '../build/library-import-evidence.js';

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
 const libraries=side=>head('SYMBOL',mapping[1][side+'_uuid'])+row('PIN','pin',{partId:'Part.1',x:0,y:0})+
  row('ATTR','pin-num',{parentId:'pin',partId:'Part.1',key:'Pin Number',value:'1'})+
  row('ATTR','pin-name',{parentId:'pin',partId:'Part.1',key:'Pin Name',value:'1'})+
  head('FOOTPRINT',mapping[2][side+'_uuid'])+row('PAD','pad',{number:'1'});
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
 let extra='';
 const repack=()=>{
  const original=zip({'original.elibu':libraries('source'),'device2.json':JSON.stringify(metadata)});
  request.file.base64=original.toString('base64');request.file.sha256=sha(original);
  observation.archive_sha256=request.file.sha256;observation.identity_mapping_candidate.archive_sha256=request.file.sha256;
  const targetText=head('DEVICE',mapping[0].target_uuid)+row('META','META',targetMeta)+libraries('target')+
   head('SCH_PAGE',page.page_uuid)+row('COMPONENT',added.primitiveId,component)+
   Object.entries(targetAttrs).map(([key,value],i)=>row('ATTR','attr'+i,{parentId:added.primitiveId,key,value})).join('')+extra;
  const target=zip({'project.epru':targetText,'project2.json':JSON.stringify({title:'Target'})});
  observation.target_archive_observation={state:'value',archive_kind:'epro2',name:'target.epro2',size:target.length,base64:target.toString('base64')};
 };
 repack();return {request,observation,device,targetMeta,targetAttrs,component,repack,extra:v=>{extra=v;}};
}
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
