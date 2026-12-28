import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir,mkdtemp,readFile,writeFile,realpath,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,dirname,basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { observeSource } from '../build/source-snapshot.js';
import { observeBundle } from '../build/source-bundle.js';
import { observeCorrespondence } from '../build/source-correspondence.js';
import { observeNetlistBinding } from '../build/source-netlist.js';
import { readSourceInput,recheckSourceInput } from '../build/source-input.js';

// Partial parsing fixtures, not deliverable EDA designs.
const row=(type,id,data,extra={})=>JSON.stringify({type,...(id?{id}:{}),ticket:2,...extra})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
const attr=(id,parentId,key,value)=>row('ATTR',id,{parentId,key,value});
const meta=(type,id,data)=>head(type,id)+row('META','META',data);
function fixture({schBoard='b',pcbBoard='b',parent='',sheetParent='s',extra=''}={}) {
  return Buffer.from(head('SYMBOL','symbol')+row('PART','part',{}, {firstTicket:1})+row('PIN','pin',{partId:'part'})+
    attr('num','pin','Pin Number','01')+attr('name','pin','Pin Name','VDD')+
    head('FOOTPRINT','footprint')+row('PAD','pad',{num:'01'})+
    meta('BOARD','b',{title:'Board'})+meta('SCH','s',{title:'Schematics',board:schBoard})+
    meta('SCH_PAGE','p',{title:'Page',schematic:sheetParent})+row('COMPONENT','e0',{partId:'part'})+
    attr('uid','e0','Unique ID','link')+attr('sym','e0','Symbol','symbol')+attr('dev','e0','Device','device')+
    meta('PCB','c',{title:'Board',board:pcbBoard,parent})+row('COMPONENT','e0',{})+
    attr('uid','e0','Unique ID','link')+attr('fp','e0','Footprint','footprint')+attr('dev','e0','Device','device')+
    row('PAD_NET',JSON.stringify(['PAD_NET','e0','01','pad']),{padNet:'VDD'})+extra);
}
const enet=()=>Buffer.from(JSON.stringify({version:'2.0.0',components:{link:{props:{'Unique ID':'link',Device:'device',Symbol:'symbol',Footprint:'footprint'},
  pinInfoMap:{'01':{name:'VDD',number:'01',net:'VDD',props:{}}}}},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));

test('shared bundle libraries bind explicit board/schematic/page/PCB metadata without a manifest',()=>{
  const p=observeBundle('design.epru',fixture());assert.equal(p.summary.boards,1);assert.equal(p.bindings.length,3);
  assert.equal(p.bindings.find(b=>b.uuid==='p').parent,'s');assert.equal(p.bindings.find(b=>b.uuid==='p').board,'b');
  assert.equal(Object.hasOwn(p,'manifest'),false);assert.ok(p.bindings.every(b=>!Object.hasOwn(b,'observation')));
  const r=observeCorrespondence(p);assert.equal(r.summary.components,2);assert.equal(r.summary.identity_candidates,1);
  assert.equal(r.components[0].pins.pins[0].number.value,'01');assert.equal(r.components[1].pads.pads[0].number.value,'01');
  assert.ok(r.components.every(c=>c.source.path==='design.epru'));assert.equal(r.components[0].source.sha256,p.observation.source.sha256);
});

test('bundle joins ENET using the same guarded candidate logic and retains original line positions',()=>{
  const raw=fixture(),p=observeBundle('design.epru',raw),r=observeNetlistBinding(p,enet(),'b');
  assert.equal(r.summary.identity_candidates,1);assert.equal(r.summary.pin_number_candidates,1);assert.equal(r.summary.equal_pad_net_declarations,1);
  assert.ok(r.bindings[0].pin_candidates[0].source_pins[0].source.line>0);
  assert.equal(r.correspondence.project.observation.source.bytes,raw.length);assert.equal(r.summary.host_verification,'not-run');
});

test('observed ENET profile must be explicit and preserves absent metadata through bundle joins',()=>{
  const value=JSON.parse(enet());delete value.components.link.pinInfoMap['01'].props;
  const bytes=Buffer.from('\ufeff'+JSON.stringify(value)+'\r\n'),p=observeBundle('design.epru',fixture());
  assert.throws(()=>observeNetlistBinding(p,bytes,'b'),/ENET export rejected/);
  assert.throws(()=>observeNetlistBinding(p,bytes,'b','automatic'),/Unsupported ENET profile/);
  const report=observeNetlistBinding(p,bytes,'b','observed-v2');
  assert.equal(report.enet.schema_version,2);assert.equal(report.enet.source_text,bytes.toString());
  assert.equal(report.enet.graph.components[0].pins[0].props_state,'absent-in-source');
  assert.equal(report.enet.graph.components[0].pins[0].props,null);
  assert.equal(report.summary.equal_pad_net_declarations,1);assert.equal(report.summary.host_verification,'not-run');
  value.components.link.pinInfoMap['01'].props=null;
  assert.throws(()=>observeNetlistBinding(p,Buffer.from(JSON.stringify(value)),'b','observed-v2'),/ENET export rejected/);
  delete value.components.link.pinInfoMap['01'].props;value.components.link.props.Device='other';
  const conflict=observeNetlistBinding(p,Buffer.from(JSON.stringify(value)),'b','observed-v2');
  assert.equal(conflict.summary.identity_candidates,0);assert.equal(conflict.summary.conflicting_component_claims,1);
  assert.equal(conflict.summary.pin_number_candidates,0);assert.equal(conflict.summary.pad_number_candidates,0);
});

test('board, schematic, nested PCB and unsupported document references reject without guessed defaults',()=>{
  for(const options of [{schBoard:'missing'},{pcbBoard:'missing'},{sheetParent:'missing'},{parent:'nested'},{parent:null},
    {extra:meta('UNKNOWN','unknown',{title:'Unknown'})}]) assert.throws(()=>observeBundle('design.epru',fixture(options)));
  for(const path of ['../design.epru','folder/design.epru','design.eprj3']) assert.throws(()=>observeBundle(path,fixture()));
});

test('official project bundle panel stays in source observation without a board binding',()=>{
  const raw=fixture({extra:meta('PANEL','panel',{title:'Panel',zIndex:0})});
  const p=observeBundle('design.epru',raw);
  assert.equal(p.observation.documents.find(d=>d.uuid==='panel').doc_type,'PANEL');
  assert.equal(p.observation.source.bytes,raw.length);
  assert.equal(p.bindings.length,3);
  assert.ok(p.bindings.every(b=>b.uuid!=='panel'));
  assert.equal(observeNetlistBinding(p,enet(),'b').summary.identity_candidates,1);
});

test('missing, duplicate or empty primary metadata cannot silently exclude a document',()=>{
  const raw=fixture().toString();
  for(const changed of [raw.replace(row('META','META',{title:'Board'}),''),raw.replace('"title":"Page"','"title":""'),
    raw.replace(head('SCH','s'),row('META','other',{title:'Other'})+head('SCH','s'))]) assert.throws(()=>observeBundle('design.epru',Buffer.from(changed)));
});

test('firstTicket remains opaque metadata; it cannot select a repeated ID or allow collaboration state',()=>{
  const raw=head('PCB','board')+row('COMPONENT','e0',{}, {firstTicket:1});
  assert.equal(observeSource(Buffer.from(raw)).documents[0].atoms[0].shell.firstTicket,1);
  assert.throws(()=>observeSource(Buffer.from(raw+row('COMPONENT','e0',{}, {firstTicket:0}))),/Repeated atom ID/);
  for(const firstTicket of [null,true,-1,0.5,9007199254740992]) assert.throws(()=>observeSource(Buffer.from(head('PCB','b')+row('COMPONENT','c',{}, {firstTicket}))));
  for(const extra of [{pend:true},{revoke:true},{num:2}]) assert.throws(()=>observeSource(Buffer.from(head('PCB','b')+row('COMPONENT','c',{},extra))),/Unsupported shell state/);
});

test('D-only stable input detects changed bytes and validates budget before opening',async t=>{
  if(process.platform!=='win32') return t.skip('Windows D-only read helper');
  const parent=await realpath(tmpdir()),root=await mkdtemp(join(parent,'source-bundle-input-'));
  t.after(async()=>{assert.equal(dirname(await realpath(root)),parent);assert.ok(basename(root).startsWith('source-bundle-input-'));await rm(root,{recursive:true,force:true});});
  const path=join(root,'source.epru');await writeFile(path,'first');
  const original=await readSourceInput(path,64);await recheckSourceInput(original);
  await writeFile(path,'other');await assert.rejects(recheckSourceInput(original),/changed during observation/);
  for(const maximum of [0,-1,0.5,16*1024*1024+1]) await assert.rejects(readSourceInput(path,maximum),/byte limit/);
  await assert.rejects(readSourceInput('C:/must-not-read',64));
  const large=Buffer.alloc(2*65536+1);
  for(let i=0;i<large.length;i++) large[i]=i%251;
  await writeFile(path,large);
  const stable=await readSourceInput(path,large.length);
  assert.deepEqual(stable.bytes,large);
  assert.equal(stable.bytes.buffer.byteLength,large.length);
  await recheckSourceInput(stable);
  await assert.rejects(readSourceInput(path,large.length-1),/outside byte limit/);
  await writeFile(path,Buffer.alloc(0));
  await assert.rejects(readSourceInput(path,large.length),/outside byte limit/);
});

test('actual bundle CLI preserves input, enforces scope and refuses overwrite or unsupported source',async t=>{
  if(process.platform!=='win32') return t.skip('Windows D-only CLI');
  const parent=await realpath(tmpdir()),root=await mkdtemp(join(parent,'source-bundle-cli-'));
  t.after(async()=>{assert.equal(dirname(await realpath(root)),parent);assert.ok(basename(root).startsWith('source-bundle-cli-'));await rm(root,{recursive:true,force:true});});
  const sources=join(root,'sources'),reports=join(root,'reports');await mkdir(sources);await mkdir(reports);
  const input=join(sources,'design.epru'),exported=join(sources,'source.enet'),output=join(reports,'new.json');
  const raw=fixture();await writeFile(input,raw);await writeFile(exported,enet());
  const cli=fileURLToPath(new URL('../build/source-bundle-cli.js',import.meta.url));
  const run=args=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',windowsHide:true});
  const args=['--input',input,'--output',output,'--analysis','netlist','--enet',exported,'--board','b'];
  const r=run(args);assert.equal(r.status,0,r.stderr);const saved=await readFile(output);
  assert.equal(JSON.parse(saved).summary.equal_pad_net_declarations,1);assert.deepEqual(await readFile(input),raw);
  assert.equal(run(args).status,1);assert.deepEqual(await readFile(output),saved);
  assert.equal(run(['--input',input,'--output',join(sources,'bad.json')]).status,1);
  assert.equal(run(['--input','C:/must-not-read.epru','--output',join(reports,'bad.json')]).status,1);
  assert.equal(run(['--input',input,'--output',join(reports,'bad.json'),'--board','b']).status,1);
  for(const option of ['automatic','v2'])assert.equal(run([...args.slice(0,3),join(reports,'bad.json'),...args.slice(4),'--enet-profile',option]).status,1);
  assert.equal(run(['--input',input,'--output',join(reports,'bad.json'),'--enet-profile','observed-v2']).status,1);
  const missing=JSON.parse(enet());delete missing.components.link.pinInfoMap['01'].props;await writeFile(exported,JSON.stringify(missing));
  const v2output=join(reports,'v2.json'),v2args=[...args];v2args[3]=v2output;
  assert.equal(run(v2args).status,1);await assert.rejects(readFile(v2output));
  const v2=run([...v2args,'--enet-profile','observed-v2']);assert.equal(v2.status,0,v2.stderr);
  assert.equal(JSON.parse(await readFile(v2output)).enet.graph.summary.pin_props_absent_count,1);
  const devices=join(reports,'devices.json');
  const dr=run(['--input',input,'--output',devices,'--analysis','devices']);assert.equal(dr.status,0,dr.stderr);
  assert.equal(JSON.parse(await readFile(devices)).kind,'jlceda-source-device-observation');
  await writeFile(input,fixture({sheetParent:'missing'}));assert.equal(run(['--input',input,'--output',join(reports,'bad.json')]).status,1);
  await assert.rejects(readFile(join(reports,'bad.json')),e=>e.code==='ENOENT');
});
