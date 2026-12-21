import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {observeProjectReadOnly} from '../build/source-project.js';
import {observeCorrespondence} from '../build/source-correspondence.js';
import {observePcbEnetProjection} from '../build/pcb-enet-projection.js';

const scope={board_uuid:'b',pcb_document_uuid:'c',project_uuid:'host'};
const row=(type,id,data)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',null,{docType,uuid,client:'fixture'});
const attr=(id,key,value)=>row('ATTR',id,{parentId:'pcb',key,value});
const declaration=(pad,number,net)=>row('PAD_NET',JSON.stringify(['PAD_NET','pcb',number,pad]),{padNet:net});
const deviceDoc=(reference='footprint')=>head('DEVICE','device')+row('META','META',{attributes:{Footprint:reference}});
function fixture({nets=['GND','GND'], extra='', extraPad='', library=true, number='01', net='GND',
  instanceFootprint=attr('fp','Footprint','footprint'),deviceLibrary=''}={}) {
  const manifest={format:'folder',profile:{boards:{b:{uuid:'b'},other:{uuid:'other'}},schematics:{},sheets:{},
    pcbs:{c:{uuid:'c',title:'Board',board:'b',parent_uuid:''}},panels:{}}};
  const pcb=(library ? head('FOOTPRINT','footprint')+row('PAD','p1',{num:number})+row('PAD','p2',{num:number})+extraPad : '')+
    deviceLibrary+head('PCB','c')+row('COMPONENT','pcb',{})+attr('uid','Unique ID','u/~')+instanceFootprint+
    attr('device','Device','device')+attr('des','Designator','U1')+
    nets.map((value,i)=>value===undefined?'':declaration('p'+(i+1),number,value)).join('')+extra;
  const files=new Map([['design.eprj3',Buffer.from(JSON.stringify(manifest))],['pcb/Board.epcb2',Buffer.from(pcb)]]);
  const enet={version:'2.0.0',projectId:'host',components:{'u/~':{props:{'Unique ID':'u/~',Designator:'U1',Device:'device',Footprint:'footprint'},
    pinInfoMap:{[number]:{number,name:'GND',net}}}},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}};
  const project=observeProjectReadOnly('design.eprj3',files,{project_uuid:'host'});
  const run=(given=scope, bytes=Buffer.from(JSON.stringify(enet)))=>observePcbEnetProjection(project,bytes,given);
  return {files,enet,project,run,endpoint:()=>run().components[0].endpoints[0]};
}

test('missing instance Footprint can follow exact same-file Device metadata with byte locators',()=>{
  const f=fixture({instanceFootprint:'',deviceLibrary:deviceDoc()});
  const c=f.run().components[0], candidate=c.source_candidates[0], trace=candidate.footprint_resolution;
  assert.equal(c.state,'identity-matched');
  assert.equal(c.endpoints[0].state,'exact-multiple-pads');
  assert.equal(candidate.identifiers.footprint.state,'missing');
  assert.equal(trace.state,'observed');
  assert.equal(trace.device_reference.claims[0].source.field,'/value');
  assert.equal(trace.device_document.document_uuid,'device');
  assert.equal(trace.device_document.record_type,'DOCHEAD');
  assert.equal(trace.metadata_footprint_reference.claims[0].source.field,'/attributes/Footprint');
  assert.equal(trace.footprint_document.document_uuid,'footprint');
  assert.deepEqual([...new Set([trace.device_document,trace.device_metadata[0],trace.footprint_document,
    c.endpoints[0].physical_pads[0].declarations[0].source].map(l=>l.sha256))],
    [createHash('sha256').update(f.files.get('pcb/Board.epcb2')).digest('hex')]);
  const unchanged=observeCorrespondence(f.project,'scoped-readonly').components[0];
  assert.deepEqual(unchanged.footprint,{state:'missing',reference:{state:'missing',value:null,claims:[]}});
  assert.equal(unchanged.pad_net_declarations[0].state,'unknown-footprint');
});

test('missing, invalid or duplicate Device and template evidence cannot be filled by ENET',()=>{
  const absent={instanceFootprint:''};
  const cases=[
    [{},'device-not-found'],
    [{deviceLibrary:head('SYMBOL','device')},'device-wrong-type'],
    [{deviceLibrary:head('DEVICE','device')},'missing-or-invalid-device-meta'],
    [{deviceLibrary:deviceDoc()+row('META','other',{attributes:{Footprint:'footprint'}})},'ambiguous-device-meta'],
    [{deviceLibrary:deviceDoc()+row('META','other',{attributes:{Footprint:'other'}})},'ambiguous-device-meta'],
    [{deviceLibrary:head('DEVICE','device')+row('META','META',{attributes:{}})},'footprint-missing'],
    [{deviceLibrary:deviceDoc(' ')},'footprint-unknown'],
    [{deviceLibrary:deviceDoc('unavailable')},'footprint-not-found'],
    [{deviceLibrary:deviceDoc('device')},'footprint-wrong-type'],
    [{deviceLibrary:deviceDoc(),extra:attr('device2','Device','device')},'device-ambiguous'],
  ];
  for(const [options,expected] of cases){
    const c=fixture({...absent,...options}).run().components[0];
    assert.equal(c.source_candidates[0].footprint_resolution.state,expected);
    assert.equal(c.endpoints[0].state,'identity-unresolved',expected);
    assert.equal(c.endpoints[0].agreed_declared_net,null,expected);
  }
  assert.throws(()=>fixture({...absent,deviceLibrary:deviceDoc()+head('DEVICE','device')}),/Repeated document UUID/u);
  assert.throws(()=>fixture({...absent,deviceLibrary:deviceDoc()+head('FOOTPRINT','footprint')}),/Repeated document UUID/u);
  const f=fixture({...absent,library:false,deviceLibrary:deviceDoc()});
  const manifest=JSON.parse(f.files.get('design.eprj3'));
  manifest.profile.pcbs.foreign={uuid:'foreign',title:'Foreign',board:'other',parent_uuid:''};
  f.files.set('design.eprj3',Buffer.from(JSON.stringify(manifest)));
  f.files.set('pcb/Foreign.epcb2',Buffer.from(head('FOOTPRINT','footprint')+row('PAD','p1',{num:'01'})+head('PCB','foreign')));
  const project=observeProjectReadOnly('design.eprj3',f.files,{project_uuid:'host'});
  const c=observePcbEnetProjection(project,Buffer.from(JSON.stringify(f.enet)),scope).components[0];
  assert.equal(c.source_candidates[0].footprint_resolution.state,'footprint-not-found');
  assert.equal(c.endpoints[0].state,'identity-unresolved');
});

test('explicit instance Footprint overrides DEVICE metadata; malformed and ambiguous instance claims do not inherit',()=>{
  const explicit=fixture({deviceLibrary:deviceDoc('unavailable')}).run().components[0];
  assert.equal(explicit.endpoints[0].state,'exact-multiple-pads');
  assert.equal(explicit.source_candidates[0].footprint_resolution,undefined);
  for(const value of [null,'',42]){
    const c=fixture({instanceFootprint:attr('fp','Footprint',value),deviceLibrary:deviceDoc()}).run().components[0];
    assert.equal(c.endpoints[0].state,'identity-unresolved');
    assert.equal(c.source_candidates[0].footprint_resolution,undefined);
  }
  const duplicated=fixture({extra:attr('fp2','Footprint','footprint'),deviceLibrary:deviceDoc()}).run().components[0];
  assert.equal(duplicated.endpoints[0].state,'identity-unresolved');
  assert.equal(duplicated.source_candidates[0].footprint_resolution,undefined);
});

test('inherited source footprint still rejects ENET footprint conflicts and wrong PAD_NET declarations',()=>{
  const options={instanceFootprint:'',deviceLibrary:deviceDoc()};
  const f=fixture(options);
  f.enet.components['u/~'].props.Footprint='other';
  assert.equal(f.run().components[0].state,'identity-conflict');
  assert.equal(f.endpoint().physical_pads.length,0);
  for(const endpoint of [fixture({...options,nets:['GND','VBUS']}).endpoint(),
    fixture({...options,nets:[undefined,'GND'],extra:declaration('p1','02','GND')}).endpoint(),
    fixture({...options,extra:declaration('not-a-template-pad','01','GND')}).endpoint()]){
    assert.equal(endpoint.state,'net-conflict');
    assert.equal(endpoint.agreed_declared_net,null);
  }
});

test('PCB needs no Symbol claim and retains every agreeing physical pad and its exact locator',()=>{
  const f=fixture(), bytes=Buffer.from('\uFEFF'+JSON.stringify(f.enet)+'\r\n'), result=f.run(scope,bytes);
  const endpoint=result.components[0].endpoints[0];
  assert.equal(result.components[0].state,'identity-matched');
  assert.equal(result.export.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal(endpoint.number,'01');
  assert.equal(endpoint.state,'exact-multiple-pads');
  assert.equal(endpoint.agreed_declared_net,'GND');
  assert.deepEqual(endpoint.physical_pads.map(p=>p.local_pad_id),['p1','p2']);
  for(const pad of endpoint.physical_pads) {
    assert.equal(pad.source.document_type,'FOOTPRINT');
    assert.equal(pad.declarations[0].source.document_uuid,'c');
    assert.equal(pad.declarations[0].source.field,'/padNet');
  }
  assert.equal(endpoint.export_endpoints[0].source.pointer,'/components/u~1~0/pinInfoMap/01');
  assert.equal(result.summary.exact_physical_pad_count,2);
  assert.equal(result.verification.native_pads,'not-run');
  assert.equal(result.verification.drc,'not-run');
});

test('a conflicting same-number pad cannot be discarded to obtain agreement',()=>{
  const endpoint=fixture({nets:['GND','VBUS']}).endpoint();
  assert.equal(endpoint.state,'net-conflict');
  assert.deepEqual(endpoint.physical_pads.map(p=>p.declarations[0].net_name),['GND','VBUS']);
  assert.equal(endpoint.agreed_declared_net,null);
});

test('missing declaration leaves the whole endpoint incomplete; an empty explicit net is not intentional NC',()=>{
  const missing=fixture({nets:['GND']}).endpoint();
  assert.equal(missing.state,'missing-declaration');
  assert.deepEqual(missing.physical_pads[1].declarations,[]);
  assert.equal(missing.agreed_declared_net,null);
  const empty=fixture({net:'',nets:['','']}).endpoint();
  assert.equal(empty.state,'exact-multiple-pads');
  assert.equal(empty.agreed_declared_net,'');
  assert.equal(empty.export_endpoints[0].connection_state,'unconnected-reported');
  assert.equal(empty.export_endpoints[0].intentional_nc,'unknown');
});

test('multiple declarations or conflicting number for one physical pad never select a net',()=>{
  const endpoint=fixture({extra:declaration('p1','09','GND')}).endpoint();
  assert.equal(endpoint.state,'net-conflict');
  assert.equal(endpoint.physical_pads[0].declarations.length,2);
  assert.equal(endpoint.agreed_declared_net,null);
});

test('strict export rejects duplicate logical keys and key/number mismatch without folding leading zero',()=>{
  const f=fixture();
  const pins=f.enet.components['u/~'].pinInfoMap;
  const original=JSON.stringify(f.enet);
  assert.throws(()=>f.run(scope,Buffer.from(original.replace('"01":{"number":"01"','"01":{"number":"01","name":"GND","net":"VBUS"},"01":{"number":"01"'))),/invalid-json/);
  pins.second={...pins['01']};
  assert.throws(()=>f.run(),/invalid-profile-data/);
  delete pins.second;
  pins['1']={...pins['01'],number:'1'};
  assert.deepEqual(f.run().components[0].endpoints.map(row=>[row.number,row.state]),[['01','exact-multiple-pads'],['1','export-only']]);
});

test('reject wrong scope and payload project; do not join conflicting or incomplete identity',()=>{
  const f=fixture();
  assert.throws(()=>f.run({...scope,pcb_document_uuid:'no-such-doc'}),/document/);
  assert.throws(()=>f.run({...scope,board_uuid:'other'}),/selected board/);
  assert.throws(()=>f.run({...scope,project_uuid:'other'}),/source project observation/);
  f.enet.projectId='other';
  assert.throws(()=>f.run(),/expected project/);
  f.enet.projectId='host';
  const props=f.enet.components['u/~'].props;
  props.Footprint='other-footprint';
  assert.equal(f.run().components[0].state,'identity-conflict');
  assert.equal(f.endpoint().physical_pads.length,0);
  delete props.Footprint;
  assert.equal(f.run().components[0].state,'identity-incomplete');
  assert.equal(f.endpoint().agreed_declared_net,null);
  props['Unique ID']='other';
  assert.throws(()=>f.run(),/invalid-profile-data/);
});

test('duplicate source component identities preserve both candidates and withhold endpoint joins',()=>{
  const extra=row('COMPONENT','second',{})+row('ATTR','otherUid',{parentId:'second',key:'Unique ID',value:'u/~'});
  const rowResult=fixture({extra}).run().components[0];
  assert.equal(rowResult.state,'ambiguous-source-id');
  assert.deepEqual(rowResult.source_candidates.map(c=>c.source.atom_id),['pcb','second']);
  assert.equal(rowResult.endpoints[0].state,'identity-unresolved');
  assert.equal(rowResult.endpoints[0].agreed_declared_net,null);
});

test('unresolved footprint leaves source pad coverage unknown rather than asserting a missing pad',()=>{
  const result=fixture({library:false}).run();
  const component=result.components[0];
  assert.equal(component.state,'identity-matched');
  assert.equal(component.footprint_state,'not-found');
  assert.equal(component.endpoints[0].state,'source-pad-coverage-unknown');
  assert.equal(component.endpoints[0].agreed_declared_net,null);
  assert.equal(result.summary.exact_physical_pad_count,0);
});

test('an unnumbered template pad prevents an apparently complete same-number group',()=>{
  const f=fixture({extraPad:row('PAD','unknown',{})});
  const component=f.run().components[0];
  assert.deepEqual(component.unnumbered_source_pads.map(p=>p.atom.id),['unknown']);
  assert.deepEqual(component.endpoints[0].physical_pads.map(p=>p.local_pad_id),['p1','p2']);
  assert.equal(component.endpoints[0].state,'source-pad-coverage-unknown');
  assert.equal(component.endpoints[0].agreed_declared_net,null);
});

test('D-only PCB projection CLI binds explicit project and document, and rejects without a report on mismatch',async t=>{
  if(process.platform!=='win32') return t.skip('Windows D-only CLI');
  const parent=await realpath(tmpdir());
  assert.match(parent,/^D:[\\/]/i);
  const root=await mkdtemp(join(parent,'pcb-enet-projection-'));
  t.after(async()=>{const actual=await realpath(root);assert.equal(dirname(actual),parent);assert.match(basename(actual),/^pcb-enet-projection-/u);await rm(actual,{recursive:true,force:true});});
  const project=join(root,'project');
  const f=fixture();
  for(const [path,bytes] of f.files){const target=join(project,path);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes);}
  const enet=join(root,'input.enet');await writeFile(enet,JSON.stringify(f.enet));
  const cli=fileURLToPath(new URL('../build/source-project-cli.js',import.meta.url));
  const args=['--manifest',join(project,'design.eprj3'),'--analysis','pcb-enet-projection','--enet',enet,'--board','b','--source-document','c'];
  const run=(options,output)=>spawnSync(process.execPath,[cli,...options,'--output',output],{encoding:'utf8',windowsHide:true});
  const output=join(root,'pass.json'),bad=join(root,'reject.json');
  const ok=run([...args,'--expected-project-id','host'],output);
  assert.equal(ok.status,0,ok.stderr);
  const report=JSON.parse(await readFile(output,'utf8'));
  assert.equal(report.summary.exact_physical_pad_count,2);
  assert.equal(report.verification.same_revision,'requires-independent-evidence');
  assert.match(run(args,bad).stderr,/Explicit expected project ID/u);
  assert.match(run([...args,'--expected-project-id','wrong'],bad).stderr,/PCB ENET project does not match/u);
  assert.match(run([...args.slice(0,-1),'wrong','--expected-project-id','host'],bad).stderr,/PCB document does not belong/u);
  await assert.rejects(readFile(bad),{code:'ENOENT'});
});
