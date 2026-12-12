import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {observeBundle} from '../build/source-bundle.js';
import {prepareSourceEndpoints} from '../build/source-endpoints.js';
import {extractSourceModule} from '../build/source-module.js';
const row=(type,id,data)=>JSON.stringify({type,...(id?{id}:{}),ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
function fixture({unsupported=false,embedded=false}={}){
 return observeBundle('module.epru',Buffer.from(head('SYMBOL','sym')+row('PART','part',{})+
  row('PIN','pin',{partId:'part',x:0,y:0})+row('ATTR','num',{parentId:'pin',key:'Pin Number',value:'1'})+
  head('BOARD','b')+row('META','META',{title:'B'})+head('SCH','s')+row('META','META',{title:'S',board:'b'})+
  head('SCH_PAGE','p')+row('META','META',{title:'P',schematic:'s'})+
  ['a','b'].map((id,i)=>row('COMPONENT',id,{partId:'part',x:i*10,y:0,rotation:0,isMirror:unsupported&&i===1,attrs:embedded?{Symbol:'sym'}:{}})+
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
 assert.deepEqual(value.component_atoms.map(x=>x.atom.id),['a','a-symbol','a-nc']);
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
