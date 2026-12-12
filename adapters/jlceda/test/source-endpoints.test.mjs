import test from 'node:test';
import assert from 'node:assert/strict';
import {observeBundle} from '../build/source-bundle.js';
import {prepareSourceEndpoints} from '../build/source-endpoints.js';
import {validateEndpointResult} from '../build/endpoint-result.js';
import {observeSourceContacts} from '../build/source-contacts.js';
import {validateWireGeometry} from '../build/wire-geometry-result.js';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const row=(type,id,data)=>JSON.stringify({type,...(id?{id}:{}),ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
test('kernel transport rejects duplicate cross-category hits and malformed references',()=>{
 const request={pins:[{id:'p'}],segments:[{id:'s',group:'w'}]};
 const good={schema_version:2,kind:'exact-wire-endpoints',unit:'sch-raw-0.01inch',axis:'up',electrical_connectivity:'not-verified',rows:[{id:'p',point:[0,0],endpoint_hits:[{segment_id:'s',group:'w'}],interior_hits:[]}]};
 assert.equal(validateEndpointResult(good,request),1);
 for(const mutate of [r=>{r.extra=1;},r=>{r.rows[0].extra=1;},r=>{r.rows[0].interior_hits=[{segment_id:'s',group:'w'}];},r=>{r.rows[0].endpoint_hits[0].group='wrong';},r=>{r.rows[0].id='missing';},r=>{r.rows[0].point=[NaN,0];},r=>{r.rows[0].endpoint_hits[0].extra=1;},r=>{r.rows=[];}]){
  const bad=structuredClone(good);mutate(bad);assert.throws(()=>validateEndpointResult(bad,request));
 }
});
function fixture({rotation=90,mirror=false,axis,extra='',line={}}={}){
 const direction=axis===undefined?{}:{yAxisDirection:axis};
 return observeBundle('fixture.epru',Buffer.from(head('SYMBOL','sym')+row('PART','part',{})+row('PIN','pin',{partId:'part',x:2,y:3,...direction})+
 head('BOARD','b')+row('META','META',{title:'B'})+head('SCH','s')+row('META','META',{title:'S',board:'b'})+
 head('SCH_PAGE','p')+row('META','META',{title:'P',schematic:'s'})+row('COMPONENT','c',{partId:'part',x:10,y:20,rotation,isMirror:mirror,...direction})+
 row('ATTR','symbol',{parentId:'c',key:'Symbol',value:'sym'})+row('WIRE','w',{})+
 row('LINE','l',{lineGroup:'w',startX:13,startY:18,endX:14,endY:18,...direction,...line})+extra));
}
test('source request preserves axis basis and rotation without claiming net connectivity',()=>{
 const r=prepareSourceEndpoints(fixture(),'p');
 assert.equal(r.request.schema_version,4);assert.equal(r.request.pins[0].origin_axis,'down');
 assert.equal(r.request.pins[0].rotation,90);assert.equal(r.components[0].axis.basis,'absent-default-down');
 assert.equal(r.components[0].pins[0].source.document_uuid,'sym');
 assert.equal(r.summary.electrical_connectivity,'not-verified');
 assert.equal(prepareSourceEndpoints(fixture({axis:'up'}),'p').request.pins[0].local_axis,'up');
 assert.throws(()=>prepareSourceEndpoints(fixture(),'missing'));
});
test('actual endpoint CLI runs C++ and protects originals and existing outputs',async()=>{
 const repo=fileURLToPath(new URL('../../../',import.meta.url));
 const base=await mkdtemp(join(resolve(repo,'.runtime'),'endpoint-cli-test-'));
 try{
  const sources=join(base,'sources');await mkdir(sources);
  const input=join(sources,'source.epru'),output=join(base,'report.json');
  // Fresh serialization uses the original partial fixture bytes, not a report as source.
  const observed=fixture();
  const original=[];
  for(const d of observed.observation.documents){original.push(JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n');for(const a of d.atoms)original.push(JSON.stringify(a.shell)+'||'+JSON.stringify(a.data)+'|\n');}
  const bytes=original.join('');await writeFile(input,bytes);
  const cli=fileURLToPath(new URL('../build/source-endpoints-cli.js',import.meta.url));
  const kernel=resolve(repo,'.runtime/endpoint-k1-kernel/build/eda_endpoint_cli.exe');
  const args=['--input',input,'--page','p','--kernel',kernel,'--output',output];
  const run=(a)=>spawnSync(process.execPath,[cli,...a],{encoding:'utf8',env:process.env});
  const first=run(args);assert.equal(first.status,0,first.stderr);
  const report=JSON.parse(await readFile(output,'utf8'));
  assert.deepEqual(report.result.rows[0].point,[13,-18]);
  assert.equal(report.result.rows[0].endpoint_hits.length,1);
  assert.equal(report.electrical_connectivity,'not-verified');
  assert.equal(report.contacts.kind,'jlceda-source-wire-contact-candidates');
  assert.equal(report.contacts.summary.pin_wire_incidences,1);
  assert.equal(report.contacts.pins[0].contacts[0].source.atom_id,'w');
  assert.equal(report.result.schema_version,4);assert.deepEqual(report.contacts.groups[0].geometric_components,[['l']]);
  const saved=await readFile(output);assert.equal(run(args).status,1);
  assert.deepEqual(await readFile(output),saved);assert.equal(await readFile(input,'utf8'),bytes);
  const moduleOutput=join(base,'module.json');
  const moduleArgs=[...args.slice(0,-1),moduleOutput,'--components','["c"]'];
  const moduleRun=run(moduleArgs);assert.equal(moduleRun.status,0,moduleRun.stderr);
  assert.equal(JSON.parse(await readFile(moduleOutput,'utf8')).module.summary.selected_components,1);
  const invalidOutput=join(base,'invalid-module.json');
  assert.equal(run([...args.slice(0,-1),invalidOutput,'--components','["missing"]']).status,1);
  await assert.rejects(readFile(invalidOutput));
  for(const extra of [['--components','null'],['--components','["c","c"]'],['--components','{'],['--enet',input],['--enet-profile','observed-v2']]){
   assert.equal(run([...args.slice(0,-1),invalidOutput,...extra]).status,1);
   await assert.rejects(readFile(invalidOutput));
  }
  const enet=join(base,'export.enet');
  await writeFile(enet,JSON.stringify({version:'2.0.0',components:{},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
  const joinedOutput=join(base,'joined.json');
  const joined=run([...args.slice(0,-1),joinedOutput,'--components','["c"]','--enet',enet,'--enet-profile','strict-v1']);
  assert.equal(joined.status,0,joined.stderr);
  const joinedReport=JSON.parse(await readFile(joinedOutput,'utf8'));
  const projected=joinedReport.module_netlist;
  assert.equal(projected.summary.unresolved_components,1);assert.equal(projected.summary.mapped_components,0);
  assert.equal(joinedReport.module_ports.kind,'jlceda-module-port-candidates');
  assert.equal(joinedReport.module_ports.summary.nets,0);
  assert.equal(joinedReport.module_ports.generation.state,'not-ready');
  assert.ok(joinedReport.module_ports.generation.blockers.includes('unmapped-selected-components'));
  assert.equal(report.module_ports,undefined);
  const originalEnet=await readFile(enet);
  assert.equal(run([...args.slice(0,-1),enet,'--components','["c"]','--enet',enet,'--enet-profile','strict-v1']).status,1);
  assert.deepEqual(await readFile(enet),originalEnet);
  assert.equal(run([...args.slice(0,-1),join(sources,'bad.json')]).status,1);
 }finally{await rm(base,{recursive:true,force:true});}
});
test('wire geometry transport refuses incomplete partitions and forged crossing references',()=>{
 const request={segments:[{id:'a',group:'one'},{id:'b',group:'two'}],points:[]};
 const value={groups:[{group:'one',components:[['a']]},{group:'two',components:[['b']]}],cross_group_intersections:[{a_id:'a',a_group:'one',b_id:'b',b_group:'two',kind:'interior-crossing',bounds:[[0,0],[0,0]]}],electrical_connectivity:'not-verified'};
 validateWireGeometry(value,request);
 for(const mutate of [v=>{v.groups.pop();},v=>{v.groups[0].components=[['a'],['a']];},v=>{v.groups[0].components=[[]];},v=>{v.cross_group_intersections[0].a_id='missing';},v=>{v.cross_group_intersections[0].b_group='one';},v=>{v.cross_group_intersections[0].kind='junction';},v=>{v.cross_group_intersections.push({...v.cross_group_intersections[0]});},v=>{v.cross_group_intersections[0].bounds=[[1,0],[0,0]];}]){
  const bad=structuredClone(value);mutate(bad);assert.throws(()=>validateWireGeometry(bad,request));
 }
});
test('unsupported transforms and unknown instance attributes remain visible',()=>{
 for(const options of [{mirror:true},{rotation:45},{axis:null},{extra:row('ATTR','override',{parentId:'c-pin',key:'Pin Number',value:'2'})}]){
  const r=prepareSourceEndpoints(fixture(options),'p');assert.equal(r.request.pins.length,0);
  assert.equal(r.components.length,1);assert.ok(r.components[0].pins[0].issues.length);
 }
 for(const line of [{lineGroup:'missing'},{endY:19},{startX:1.5}]){
  const r=prepareSourceEndpoints(fixture({line}),'p');assert.equal(r.request.segments.length,0);assert.ok(r.lines[0].issues.length);
 }
});
test('exact instance NC claims preserve geometry and do not imply missing pins are NC',()=>{
 const extra=row('ATTR','nc',{parentId:'c-pin',key:'NO_CONNECT',value:'yes'});
 const r=prepareSourceEndpoints(fixture({extra}),'p');
 assert.equal(r.request.pins.length,1);assert.deepEqual(r.components[0].pins[0].issues,[]);
 assert.equal(r.components[0].pins[0].no_connect.instance_claims[0].value,'yes');
 assert.equal(r.components[0].pins[0].no_connect.instance_claims[0].source.document_uuid,'p');
 assert.equal(r.components[0].pins[0].no_connect.electrical_verification,'not-run');
 assert.deepEqual(prepareSourceEndpoints(fixture(),'p').components[0].pins[0].no_connect.instance_claims,[]);
 const duplicate=prepareSourceEndpoints(fixture({extra:extra+row('ATTR','nc2',{parentId:'c-pin',key:'NO_CONNECT',value:null})}),'p');
 assert.equal(duplicate.request.pins.length,1);assert.equal(duplicate.components[0].pins[0].no_connect.instance_claims.length,2);
 const orphan=prepareSourceEndpoints(fixture({extra:row('ATTR','bad',{parentId:'c-pin-other',key:'NO_CONNECT',value:'yes'})}),'p');
 assert.equal(orphan.request.pins.length,0);assert.equal(orphan.components[0].unresolved_instance_pin_attributes.length,1);
});
test('unknown overrides block only their exact pin while sibling NC stays observable',()=>{
 const r=fixture({extra:row('ATTR','override',{parentId:'c-pin',key:'Pin Number',value:'9'})+row('ATTR','nc',{parentId:'c-second',key:'NO_CONNECT',value:'yes'})});
 // Rebuild actual source fixture with a second template PIN before the BOARD section.
 let source='';for(const d of r.observation.documents){source+=JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n';for(const a of d.atoms)source+=JSON.stringify(a.shell)+'||'+JSON.stringify(a.data)+'|\n';if(d.doc_type==='SYMBOL')source+=row('PIN','second',{partId:'part',x:5,y:3});}
 const prepared=prepareSourceEndpoints(observeBundle('fixture.epru',Buffer.from(source)),'p');
 assert.deepEqual(prepared.request.pins.map(p=>p.id),[JSON.stringify(['c','second'])]);
 assert.equal(prepared.components[0].pins[0].issues.includes('uninterpreted-instance-pin-attributes'),true);
 assert.equal(prepared.components[0].pins[1].no_connect.instance_claims.length,1);
});
test('template and instance NC claims remain separate and other-part attributes do not block selected pins',()=>{
 const observed=fixture({extra:row('ATTR','other',{parentId:'c-otherpin',key:'Pin Number',value:'8'})});
 let source='';for(const d of observed.observation.documents){source+=JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n';for(const a of d.atoms)source+=JSON.stringify(a.shell)+'||'+JSON.stringify(a.data)+'|\n';if(d.doc_type==='SYMBOL')source+=row('ATTR','templnc',{parentId:'pin',key:'NO_CONNECT',value:false})+row('PART','otherpart',{})+row('PIN','otherpin',{partId:'otherpart',x:0,y:0});}
 const r=prepareSourceEndpoints(observeBundle('fixture.epru',Buffer.from(source)),'p');
 assert.equal(r.request.pins.length,1);assert.equal(r.components[0].other_part_pins.length,1);
 assert.equal(r.components[0].unresolved_instance_pin_attributes.length,0);
 const nc=r.components[0].pins[0].no_connect;
 assert.deepEqual(nc.instance_claims,[]);assert.equal(nc.template_claims[0].value,false);
 assert.equal(nc.template_claims[0].source.document_uuid,'sym');assert.equal(nc.template_claims[0].source.atom_id,'templnc');
});

test('zero-length wire members become separate point candidates with strict result references',()=>{
 const r=prepareSourceEndpoints(fixture({line:{endX:13}}),'p');
 assert.equal(r.request.segments.length,0);assert.equal(r.request.points.length,1);
 assert.equal(r.lines[0].geometry_kind,'point-carrier-candidate');assert.deepEqual(r.request.points[0].point,[13,18]);
 const result={schema_version:3,kind:'exact-wire-endpoints',unit:'sch-raw-0.01inch',axis:'up',electrical_connectivity:'not-verified',rows:[{id:r.request.pins[0].id,point:[13,-18],endpoint_hits:[],interior_hits:[],point_hits:[{point_id:'l',group:'w'}]}]};
 r.request.schema_version=3;assert.equal(validateEndpointResult(result,r.request),1);
 for(const mutate of [x=>{x.rows[0].point_hits[0].point_id='missing';},x=>{x.rows[0].point_hits.push({...x.rows[0].point_hits[0]});},x=>{delete x.rows[0].point_hits;},x=>{x.schema_version=2;}]){
  const bad=structuredClone(result);mutate(bad);assert.throws(()=>validateEndpointResult(bad,r.request));
 }
 assert.equal(prepareSourceEndpoints(fixture({line:{endX:13,lineGroup:'missing'}}),'p').request.points.length,0);
});
test('contact candidates deduplicate a WIRE without merging equal names or dropping NC conflicts',()=>{
 const extra=row('LINE','l2',{lineGroup:'w',startX:13,startY:18,endX:13,endY:17})+row('WIRE','w2',{})+
 row('LINE','l3',{lineGroup:'w2',startX:13,startY:18,endX:15,endY:18})+
 row('ATTR','n1',{parentId:'w',key:'NET',value:'GND'})+row('ATTR','n2',{parentId:'w2',key:'NET',value:'GND'})+
 row('ATTR','nc',{parentId:'c-pin',key:'NO_CONNECT',value:'yes'});
 const p=prepareSourceEndpoints(fixture({extra}),'p');
 const result={schema_version:3,kind:'exact-wire-endpoints',unit:'sch-raw-0.01inch',axis:'up',electrical_connectivity:'not-verified',rows:[{id:p.request.pins[0].id,point:[13,-18],endpoint_hits:[{segment_id:'l',group:'w'},{segment_id:'l2',group:'w'},{segment_id:'l3',group:'w2'}],interior_hits:[],point_hits:[]}]};
 p.request.schema_version=3;const r=observeSourceContacts(p,result);
 assert.equal(r.pins[0].contacts.length,2);assert.equal(r.pins[0].contacts[0].hits.length,2);
 assert.equal(r.summary.pin_wire_incidences,2);assert.equal(r.summary.nc_with_contact,1);
 assert.equal(r.groups.length,2);assert.equal(r.groups[0].pins.length,1);assert.deepEqual(r.same_name_groups[0].groups,['w','w2']);assert.equal(r.same_name_groups[0].merge,'not-applied');
 assert.equal(r.pins[0].contacts[0].hits[0].source.atom_id,'l');
});
test('contact grouping retains missing empty repeated conflicting and invalid net claims',()=>{
 for(const [values,state] of [[[],'missing'],[[''],'empty'],[['x','x'],'repeated-equal-claims'],[['x','y'],'conflicting-claims'],[[null],'invalid-claim']]){
  const extra=values.map((value,i)=>row('ATTR','n'+i,{parentId:'w',key:'NET',value})).join('');
  const p=prepareSourceEndpoints(fixture({extra}),'p');
  const result={schema_version:3,kind:'exact-wire-endpoints',unit:'sch-raw-0.01inch',axis:'up',electrical_connectivity:'not-verified',rows:[{id:p.request.pins[0].id,point:[13,-18],endpoint_hits:[],interior_hits:[],point_hits:[]}]};
  p.request.schema_version=3;const r=observeSourceContacts(p,result);assert.equal(r.groups[0].net.state,state);assert.equal(r.groups[0].net.value,null);assert.equal(r.groups[0].net.claims.length,values.length);
  assert.equal(r.pins[0].state,'no-geometric-contact');assert.equal(r.pins[0].nc_contact_observation,'no-declaration');
 }
 const p=prepareSourceEndpoints(fixture({mirror:true,line:{endY:19}}),'p');
 p.request.schema_version=3;const r=observeSourceContacts(p,{schema_version:3,kind:'exact-wire-endpoints',unit:'sch-raw-0.01inch',axis:'up',electrical_connectivity:'not-verified',rows:[]});
 assert.equal(r.pins[0].state,'unsupported-geometry');assert.equal(r.groups[0].coverage,'partial');assert.equal(r.summary.unsupported_pins,1);
});
test('label sources separate instance null/overrides and selected legacy template declarations',()=>{
 const observed=fixture({extra:row('ATTR','instance-name',{parentId:'c',key:'Global Net Name',value:null})});
 let source='';for(const d of observed.observation.documents){source+=JSON.stringify(d.shell)+'||'+JSON.stringify(d.header)+'|\n';for(const a of d.atoms)source+=JSON.stringify(a.shell)+'||'+JSON.stringify(a.data)+'|\n';if(d.doc_type==='SYMBOL')source+=
 row('ATTR','selected',{parentId:'part',key:'Name',value:'LOCAL'})+
 row('ATTR','legacy',{parentId:'',partId:'part',key:'Global Net Name',value:'GND'})+
 row('ATTR','other',{parentId:'',partId:'different',key:'Global Net Name',value:'OTHER'})+
 row('ATTR','root',{parentId:'$$root',key:'Global Net Name',value:'UNSCOPED'})+
 row('ATTR','conflict',{parentId:'part',partId:'different',key:'Global Net Name',value:'CONFLICT'});}
 const r=prepareSourceEndpoints(observeBundle('fixture.epru',Buffer.from(source)),'p');
 const labels=r.components[0].labels;
 assert.equal(labels.instance.find(x=>x.key==='Global Net Name').state,'unknown');
 assert.equal(labels.instance.find(x=>x.key==='Global Net Name').claims[0].value,null);
 assert.deepEqual(labels.template_claims.map(x=>x.target),['selected-part','legacy-selected-part-root','other-or-unresolved-target','unscoped-root','conflicting-target']);
 assert.equal(labels.template_claims[1].source.document_uuid,'sym');assert.equal(labels.template_claims[1].source.atom_id,'legacy');
 assert.equal(labels.effective_name,'not-resolved');assert.equal(labels.inheritance,'not-applied');
 const bad=structuredClone(r.request); // labels do not alter geometry inputs
 assert.equal(bad.pins.length,1);
 const unknownSource=source.replace('"partId":"part","x":10','"partId":"missing","x":10');
 const unknown=prepareSourceEndpoints(observeBundle('fixture.epru',Buffer.from(unknownSource)),'p');
 assert.equal(unknown.request.pins.length,0);
 assert.equal(unknown.components[0].labels.template_claims.some(x=>x.target==='selected-part'||x.target==='legacy-selected-part-root'),false);
});
