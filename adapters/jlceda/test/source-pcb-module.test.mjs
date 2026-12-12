import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {observeBundle} from '../build/source-bundle.js';
import {observeProject} from '../build/source-project.js';
import {extractPcbModule} from '../build/source-pcb-module.js';

const row=(type,id,data)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const head=(type,id)=>row('DOCHEAD',null,{docType:type,uuid:id,client:'fixture'});
const attr=(id,parent,key,value)=>row('ATTR',id,{parentId:parent,key,value});
const padNet=(c,n,p,net)=>row('PAD_NET',JSON.stringify(['PAD_NET',c,n,p]),{padNet:net});
function fixture({extra='',library='',fp='f',net='GND',number='01',declaration=true}={}){
 const libs=head('FOOTPRINT','f')+row('PAD','p1',{num:'01',centerX:2,centerY:-3,layerId:1,
  defaultPad:{padType:'RECT',width:4,height:5}})+row('PAD','p2',{num:'2',centerX:9,centerY:3})+library;
 const pcb=head('PCB','pcb')+row('META','meta',{title:'Board',board:'b',parent:''})+
  row('COMPONENT','a',{x:100,y:200,angle:90,layerId:2,locked:true,attrs:{'Unique ID':'a-uid'}})+
  attr('af','a','Footprint',fp)+attr('ad','a','Designator','U1')+
  (declaration?padNet('a',number,'p1',net):'')+padNet('a','2','p2','')+
  row('COMPONENT','b',{x:900,y:900,layerId:1})+attr('bf','b','Footprint','f')+padNet('b','01','p1','GND')+
  row('NET',JSON.stringify(['NET','GND']),{retLine:true})+
  row('LINE','near',{netName:'GND',startX:100,startY:200,endX:120,endY:200,layerId:1,width:6})+
  row('LINE','far',{netName:'GND',startX:900,startY:900,endX:999,endY:900,layerId:1,width:6})+
  row('VIA','v',{netName:'GND',centerX:900,centerY:900,viaDiameter:20,holeDiameter:10})+
  row('POUR','pour',{netName:'GND',layerId:1,path:[[0,0,'L',1000,1000]]})+
  row('LAYER',JSON.stringify(['LAYER',1]),{layerId:1,layerType:'TOP',use:true})+
  row('LAYER_PHYS',JSON.stringify(['LAYER_PHYS',1]),{thickness:0.7})+
  row('PRIMITIVE',JSON.stringify(['PRIMITIVE','ALL']),{display:true,pick:false})+
  row('POLY','outline',{netName:'',polyType:'BOARD_OUTLINE',path:['R',0,0,1000,1000]})+
  row('FUTURE_GEOMETRY','unknown',{netName:'OTHER',custom:[1,2]})+extra;
 const bytes=Buffer.from(head('BOARD','b')+row('META','board-meta',{title:'Board'})+libs+pcb);
 return {bytes,project:observeBundle('source.epru',bytes),libs,pcb};
}
const run=o=>extractPcbModule(fixture(o).project,'pcb',['a']);

test('PCB extraction preserves template geometry, instance transform, declarations and source locations',()=>{
 const r=run();assert.equal(r.components.length,1);assert.equal(r.components[0].component.id,'a');
 const p=r.components[0].pads.find(p=>p.atom.id==='p1');
 assert.equal(p.number.value,'01');assert.equal(p.atom.data.centerX,2);assert.equal(p.coordinate_frame,'footprint-local');
 assert.equal(p.world_geometry,'not-computed');assert.equal(p.state,'named-declaration');
 assert.equal(p.declarations[0].net_name,'GND');assert.equal(p.declarations[0].state,'exact-template-reference');
 assert.equal(r.components[0].transform.data.angle,90);assert.equal(r.components[0].transform.data.layerId,2);
 assert.equal(r.components[0].transform.application,'not-applied');assert.equal(r.library_documents.length,1);
 assert.equal(r.library_documents[0].document.doc_type,'FOOTPRINT');assert.ok(p.source.line>0);
 assert.match(p.source.sha256,/^[a-f0-9]{64}$/);assert.equal(p.source.document_uuid,'f');
 assert.equal(r.selection.binding_basis.kind,'bundle-metadata');
 assert.equal(r.selection.binding_basis.metadata.atom.data.board,'b');
 assert.equal(r.selection.binding_basis.metadata.source.atom_id,'meta');
 assert.equal(r.reuse.state,'source-only');assert.equal(r.reuse.copy_ready,false);
});

test('shared GND includes external members and far-away routes only as context, never ownership',()=>{
 const r=run(),n=r.net_context[0];assert.equal(n.name,'GND');assert.equal(n.external_declarations.length,1);
 assert.equal(n.external_declarations[0].component_id,'b');assert.equal(n.net_declarations.length,1);
 assert.deepEqual(n.atoms.map(a=>a.atom.id),['near','far','v','pour']);
 assert.equal(n.copy_policy,'context-only-do-not-copy-whole-net');assert.equal(n.boundary,'not-geometrically-resolved');
 assert.equal(r.board_context.find(a=>a.atom.type==='PRIMITIVE').atom.data.pick,false);
 assert.ok(r.remaining_board_atoms.some(a=>a.atom.id==='outline'));
 assert.ok(r.remaining_board_atoms.some(a=>a.atom.id==='unknown'));
});

test('empty and missing pad declarations remain unknown for NC and never contribute an empty net',()=>{
 const r=run({declaration:false});assert.equal(r.components[0].pads[0].state,'missing-declaration');
 assert.equal(r.components[0].pads[1].state,'empty-declaration');assert.deepEqual(r.net_context,[]);
 assert.equal(r.summary.named_pad_declarations,0);assert.equal(r.summary.unresolved,2);
});

test('exact local pad and leading-zero identity conflicts remain unresolved',()=>{
 const r=run({number:'1'});assert.equal(r.components[0].pads[0].state,'invalid-template-reference');
 assert.equal(r.components[0].pads[0].declarations[0].state,'pad-number-conflict');
 assert.ok(r.unresolved.some(x=>x.issue==='invalid-template-reference'));
 const orphan=run({extra:padNet('a','3','nonexistent','OUT')});
 assert.equal(orphan.components[0].unmatched_declarations.length,1);
 assert.ok(orphan.unresolved.some(x=>x.issue==='unmatched-pad-declaration'));
});

test('multiple declarations of one physical local pad are ambiguous even for equal net names',()=>{
 const r=run({extra:padNet('a','1','p1','GND')});
 assert.equal(r.components[0].pads[0].state,'ambiguous-declarations');
 assert.equal(r.components[0].pads[0].declarations.length,2);assert.equal(r.summary.named_pad_declarations,0);
});

test('repeated template pad numbers retain separate local pads and flag unresolved physical numbering',()=>{
 const r=run({library:row('PAD','p3',{num:'01',centerX:8,centerY:8}),extra:padNet('a','01','p3','GND')});
 assert.equal(r.summary.template_pads,3);
 assert.equal(r.unresolved.filter(x=>x.issue==='repeated-template-pad-number').length,2);
 assert.equal(r.reuse.copy_ready,false);
});

test('missing or ambiguous footprint claims never borrow defaults or infer zero pads as success',()=>{
 for(const options of [{fp:'absent'},{extra:attr('duplicate','a','Footprint','f')}]){
  const r=run(options);assert.deepEqual(r.components[0].pads,[]);assert.deepEqual(r.library_documents,[]);
  assert.ok(r.unresolved.some(x=>x.issue==='unresolved-footprint'));
  assert.equal(r.reuse.copy_ready,false);
 }
 const {bytes}=fixture();
 const lines=bytes.toString().split('\n').filter(line=>!line.startsWith('{"type":"PAD",'));
 const empty=extractPcbModule(observeBundle('source.epru',Buffer.from(lines.join('\n'))),'pcb',['a']);
 assert.ok(empty.unresolved.some(x=>x.issue==='no-observed-template-pads'));
});

test('future same-net atom is kept in context and tombstones/remaining atoms are accounted for',()=>{
 const deleted=JSON.stringify({type:'VIA',id:'gone',ticket:1})+'|||\n';
 const {project}=fixture({extra:row('FUTURE_COPPER','future',{netName:'GND',value:7})+deleted});
 const r=extractPcbModule(project,'pcb',['a']);assert.ok(r.net_context[0].atoms.some(a=>a.atom.id==='future'));
 assert.equal(r.tombstones[0].atom.id,'gone');
 const ids=new Set([...r.components.flatMap(c=>c.instance_atoms),...r.board_context,
  ...r.net_context.flatMap(n=>[...n.atoms,...n.net_declarations]),...r.remaining_board_atoms].map(a=>a.atom.id));
 assert.equal(ids.size,r.summary.active_board_atoms);
});

test('explicit selection rejects absent, duplicate, invalid IDs and non-PCB targets',()=>{
 const {project}=fixture();
 for(const ids of [null,[],['a','a'],['absent'],[1],[''],Array(2049).fill('a')])
  assert.throws(()=>extractPcbModule(project,'pcb',ids));
 for(const doc of ['b','f','missing'])assert.throws(()=>extractPcbModule(project,doc,['a']),/bound PCB/);
});

test('source observations are not mutated and returned raw data does not alias input',()=>{
 const {project}=fixture(),before=JSON.stringify(project);const r=extractPcbModule(project,'pcb',['a']);
 assert.equal(JSON.stringify(project),before);r.components[0].component.data.x=-999;
 r.library_documents[0].document.atoms[0].data.num='changed';
 r.net_context[0].atoms[0].atom.data.width=99;assert.equal(JSON.stringify(project),before);
});

test('folder-bound EPRJ3 source supports the same PCB selector and keeps file provenance',()=>{
 const {libs,pcb}=fixture();
 const manifest={format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{},sheets:{},
  pcbs:{pcb:{uuid:'pcb',title:'Board',board:'b',parent_uuid:''}},panels:{}}};
 const files=new Map([['design.eprj3',Buffer.from(JSON.stringify(manifest))],['pcb/Board.epcb2',Buffer.from(libs+pcb)]]);
 const p=observeProject('design.eprj3',files);
 const r=extractPcbModule(p,'pcb',['a']);assert.equal(r.selection.path,'pcb/Board.epcb2');
 assert.equal(r.components[0].pads[0].source.path,'pcb/Board.epcb2');
 assert.equal(r.selection.binding_basis.kind,'folder-manifest');
 assert.equal(r.selection.binding_basis.manifest.path,'design.eprj3');
 assert.equal(r.selection.binding_basis.pcb_entry.board,'b');
 manifest.profile.boards.b2={uuid:'b2'};manifest.profile.pcbs.pcb.board='b2';
 files.set('design.eprj3',Buffer.from(JSON.stringify(manifest)));
 const changed=extractPcbModule(observeProject('design.eprj3',files),'pcb',['a']);
 assert.equal(changed.selection.sha256,r.selection.sha256);
 assert.notEqual(changed.selection.binding_basis.manifest.sha256,r.selection.binding_basis.manifest.sha256);
 assert.equal(changed.selection.binding_basis.pcb_entry.board,'b2');
 assert.equal(changed.selection.board,'b2');
});

test('selecting both instances retains shared source footprint once and has no observed external pad members',()=>{
 const r=extractPcbModule(fixture().project,'pcb',['b','a']);
 assert.deepEqual(r.selection.component_ids,['a','b']);assert.equal(r.library_documents.length,1);
 assert.equal(r.net_context[0].external_declarations.length,0);assert.equal(r.reuse.copy_ready,false);
});

test('actual CLI writes a fresh private D report, refuses overwrite and rejects invalid selection without output',
 {skip:process.platform!=='win32'},async()=>{
 const dir=await mkdtemp(fileURLToPath(new URL('../../../.runtime/pcb-module-test-',import.meta.url)));
 try{
  await mkdir(join(dir,'input'));const input=join(dir,'input','source.epru'),output=join(dir,'report.json');
  await writeFile(input,fixture().bytes);
  const args=['build/source-pcb-module-cli.js','--input',input,'--pcb','pcb','--components','["a"]','--output',output];
  const invoke=a=>spawnSync(process.execPath,a,{encoding:'utf8',timeout:15000,windowsHide:true});
  const result=invoke(args);assert.equal(result.status,0,result.stderr);
  const bytes=await readFile(output);assert.equal(JSON.parse(bytes).summary.selected_components,1);
  assert.notEqual(invoke(args).status,0);assert.deepEqual(await readFile(output),bytes);
  const bad=[...args];bad[6]='["missing"]';bad[8]=join(dir,'bad.json');
  const invalid=invoke(bad);assert.notEqual(invalid.status,0);
  await assert.rejects(readFile(join(dir,'bad.json')),e=>e.code==='ENOENT');
  const overlap=[...args];overlap[8]=join(dir,'input','out.json');assert.notEqual(invoke(overlap).status,0);
  const cDrive=[...args];cDrive[8]='C:/project-forbidden.json';assert.notEqual(invoke(cDrive).status,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});
