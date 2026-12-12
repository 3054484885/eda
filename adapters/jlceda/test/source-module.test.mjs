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
const row=(type,id,data)=>JSON.stringify({type,...(id?{id}:{}),ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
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
 const binding=sourceBindings(project).find(b=>b.uuid==='p');
 for(const selection of [[],['a','a'],['absent']])assert.throws(()=>observeModulePackages(project,binding,'p',selection));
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
 }
 const project=withDevice({secondMeta:true}),deps=extractSourceModule(project,'p',run(project),['a']).library_dependencies;
 assert.equal(deps.edges.length,4);assert.equal(deps.issues[0].state,'ambiguous-device-metadata');
 assert.equal(deps.summary.unresolved_edges,2);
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
