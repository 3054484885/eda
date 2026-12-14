import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {observeBundle} from '../build/source-bundle.js';
import {prepareSourceEndpoints} from '../build/source-endpoints.js';
import {discoverSourceModuleCandidates} from '../build/source-module-candidates.js';

const row=(type,id,data)=>JSON.stringify({type,...(id?{id}:{}),ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
function fixture({disjoint=false,unsupported=false,sameWire=false,crossing=false,zeroPin=false}={}){
 let source=head('SYMBOL','sym')+row('PART','part',{})+row('PIN','pin',{partId:'part',x:0,y:0})+
 row('ATTR','num',{parentId:'pin',key:'Pin Number',value:'1'})+
 (!disjoint&&!sameWire&&!crossing?row('PIN','pin2',{partId:'part',x:0,y:5})+row('ATTR','num2',{parentId:'pin2',key:'Pin Number',value:'2'}):'')+
 head('BOARD','b')+row('META','bm',{title:'B'})+
 head('SCH','s')+row('META','sm',{title:'S',board:'b'})+head('SCH_PAGE','p')+row('META','pm',{title:'P',schematic:'s'});
 for(const [i,id] of ['a','b','c','d','isolated',...(crossing?['ambiguous']:[])].entries()){
 const [x,y]=crossing?[[0,0],[20,0],[10,-10],[10,10],[40,0],[10,0]][i]:[i*10,0];
 source+=row('COMPONENT',id,{partId:'part',x,y,rotation:0,isMirror:unsupported&&id==='d'})+
 row('ATTR',id+'-symbol',{parentId:id,key:'Symbol',value:'sym'});
 }
 const wire=(id,a,b)=>row('WIRE',id,{})+row('ATTR',id+'-net',{parentId:id,key:'NET',value:'SAME'})+row('LINE',id+'-line',{lineGroup:id,startX:a,startY:0,endX:b,endY:0});
 if(crossing)source+=wire('ab',0,20)+row('WIRE','cd',{})+row('LINE','cd-line',{lineGroup:'cd',startX:10,startY:-10,endX:10,endY:10});
 else if(sameWire)source+=wire('ab',0,10)+row('LINE','ab-second',{lineGroup:'ab',startX:20,startY:0,endX:30,endY:0});
 else {source+=wire('ab',0,10)+wire('cd',20,30);if(!disjoint)source+=row('WIRE','bc',{})+row('LINE','bc-line',{lineGroup:'bc',startX:10,startY:5,endX:20,endY:5});}
 if(zeroPin)source+=row('COMPONENT','zero',{partId:'missing',x:70,y:0,rotation:0});
 return observeBundle('candidate.epru',Buffer.from(source));
}
function run(project){
 const preparation=prepareSourceEndpoints(project,'p');
 const call=spawnSync(fileURLToPath(new URL('../../../.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe',import.meta.url)),[],{input:JSON.stringify(preparation.request),encoding:'utf8',windowsHide:true});
 assert.equal(call.status,0,call.stderr);return JSON.parse(call.stdout);
}
test('disjoint source-contact regions stay separate despite identical NET names',()=>{
 const project=fixture({disjoint:true}),before=JSON.stringify(project),result=run(project),value=discoverSourceModuleCandidates(project,'p',result);
 assert.deepEqual(value.candidates.map(c=>c.selection.component_ids),[['a','b'],['c','d']]);
 assert.deepEqual(value.isolated_components.map(c=>c.component_id),['isolated']);
 assert.ok(value.candidates.every(c=>c.assessment.functional_recognition==='not-run'&&c.assessment.electrical_closure==='not-verified'));
 assert.ok(value.candidates.every(c=>c.same_name_context.length===1));
 assert.equal(JSON.stringify(project),before);
});
test('one-hop neighborhoods retain full external peers and overlap without claiming closure',()=>{
 const project=fixture(),result=run(project),value=discoverSourceModuleCandidates(project,'p',result);
 const candidate=value.candidates.find(c=>JSON.stringify(c.selection.component_ids)==='["a","b"]');
 assert.ok(candidate);assert.equal(candidate.groups.find(g=>g.id==='bc').boundary,'observed-external-contact');
 assert.deepEqual(candidate.groups.find(g=>g.id==='bc').external_pins.map(p=>p.component_id),['c']);
 assert.equal(candidate.groups.find(g=>g.id==='bc').copy_policy,'context-only-do-not-copy-whole-wire');
 assert.ok(value.candidates.some(c=>c.selection.component_ids.length===4));
 assert.deepEqual(discoverSourceModuleCandidates(project,'p',result),value);
 candidate.components[0].source.path='changed';assert.notEqual(project.bindings[0].path,'changed');
});
test('unsupported geometry remains explicit and malformed native results reject',()=>{
 const project=fixture({unsupported:true}),result=run(project),value=discoverSourceModuleCandidates(project,'p',result);
 assert.ok(value.unresolved_page_components.some(c=>c.component_id==='d'));
 assert.ok(value.isolated_components.some(c=>c.component_id==='d'));
 assert.throws(()=>discoverSourceModuleCandidates(project,'p',{...result,rows:[]}));
 assert.throws(()=>discoverSourceModuleCandidates(project,'missing',result));
});

test('disconnected geometry sharing one WIRE never forms a graph bridge',()=>{
 const project=fixture({sameWire:true,zeroPin:true}),result=run(project),value=discoverSourceModuleCandidates(project,'p',result);
 assert.deepEqual(value.candidates.map(c=>c.selection.component_ids),[['a','b'],['c','d']]);
 for(const candidate of value.candidates){
  assert.equal(candidate.groups.length,1);
  const group=candidate.groups[0];assert.equal(group.contact_regions.length,2);
  assert.equal(group.external_pins.length,2);assert.equal(group.geometric_components.length,2);
  assert.ok(group.source.sha256);assert.equal(candidate.pin_observations.length,2);
  assert.match(candidate.candidate_id,/^[a-f0-9]{64}$/);
 }
 assert.ok(value.isolated_components.some(c=>c.component_id==='zero'));
 const forged=structuredClone(result);forged.wire_geometry.groups[0].components[0].push('invented');
 assert.throws(()=>discoverSourceModuleCandidates(project,'p',forged));
 const missing=structuredClone(result);delete missing.wire_geometry;
 assert.throws(()=>discoverSourceModuleCandidates(project,'p',missing));
});

test('crossings and multi-WIRE pin observations remain context without creating edges',()=>{
 const project=fixture({crossing:true}),result=run(project),value=discoverSourceModuleCandidates(project,'p',result);
 assert.deepEqual(value.candidates.map(c=>c.selection.component_ids),[['a','b'],['c','d']]);
 assert.ok(value.isolated_components.some(c=>c.component_id==='ambiguous'));
 assert.ok(value.candidates.every(c=>c.crossing_context.length===1));
 assert.ok(value.candidates.every(c=>c.groups.some(g=>g.external_pins.some(p=>p.component_id==='ambiguous'))));
});
