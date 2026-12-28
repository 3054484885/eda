import test from 'node:test';
import assert from 'node:assert/strict';
import { observeProject,safeSegment } from '../build/source-project.js';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir,mkdtemp,readFile,writeFile,realpath,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,dirname,basename } from 'node:path';
import { fileURLToPath } from 'node:url';
const row=(type,id,data)=>JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const source=(docType,uuid,extra='')=>Buffer.from(row('DOCHEAD',null,{docType,uuid,client:'c'})+extra);
function fixture() {
  const manifest={format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{s:{uuid:'s',name:'Main',board:'b'}},
    sheets:{p:{uuid:'p',title:'Page',schematic_uuid:'s'}},pcbs:{c:{uuid:'c',title:'Board',board:'b',parent_uuid:''}},
    panels:{n:{uuid:'n',title:'Panel'}},blockSymbols:{},simSchematics:{},simulations:{}}};
  const files=new Map([
    ['design.eprj3',Buffer.from(JSON.stringify(manifest))],
    ['sch/Main/Main.ecfg',source('SCH','s',row('META','META',{board:'b'}))],
    ['sch/Main/Page.esch2',source('SCH_PAGE','p')],['pcb/Board.epcb2',source('PCB','c')],
    ['panel/Panel.epan2',source('PANEL','n')],['notes.md',Buffer.from('data')]]);
  return {manifest,files};
}
function changed(fn) {const {manifest,files}=fixture();fn(manifest,files);files.set('design.eprj3',Buffer.from(JSON.stringify(manifest)));return files;}
test('binds complete profile including schematic config, page, board and panel; preserves auxiliary inventory',()=>{
  const r=observeProject('design.eprj3',fixture().files);
  assert.equal(r.bindings.length,4);assert.equal(r.bindings.find(b=>b.uuid==='p').parent,'s');
  assert.deepEqual(r.auxiliary_files,['notes.md']);assert.equal(r.summary.files,6);
  assert.equal(r.summary.connectivity,'not-inferred');assert.equal(r.summary.host_verification,'not-run');
});
test('observeProject emits revision witness and preserves manifest/DOCHEAD tuple differences as blockers',()=>{
  const {manifest,files}=fixture();
  manifest.profile.schematics.s.version=7;
  manifest.profile.schematics.s.updateTime=101;
  manifest.profile.sheets.p.version=8;
  manifest.profile.sheets.p.updateTime=102;
  manifest.profile.pcbs.c.version=9;
  manifest.profile.pcbs.c.updateTime=103;
  const withRevision=(docType,uuid,revision,extra='')=>Buffer.from(row('DOCHEAD',null,{docType,uuid,client:'c',...revision})+extra);
  files.set('sch/Main/Main.ecfg',withRevision('SCH','s',{version:7,updateTime:101},row('META','META',{board:'b'})));
  files.set('sch/Main/Page.esch2',withRevision('SCH_PAGE','p',{version:8,updateTime:102}));
  files.set('pcb/Board.epcb2',withRevision('PCB','c',{version:9,updateTime:103}));
  const report=observeProject('design.eprj3',files);
  assert.ok(report.revision_witness);
  assert.equal(report.revision_witness.state,'blocked');
  assert.ok(report.revision_witness.blockers.some(item=>item.code==='revision-witness-missing'));
  assert.equal(report.revision_witness.inputs.length,11);
  assert.ok(report.revision_witness.inputs.every(input=>input.observation?.documents?.[0]?.uuid===input.uuid));

  manifest.profile.pcbs.c.updateTime=999;
  files.set('design.eprj3',Buffer.from(JSON.stringify(manifest)));
  const mismatch=observeProject('design.eprj3',files);
  assert.ok(mismatch.revision_witness.issues.some(item=>item.code==='revision-field-mismatch'));
  assert.equal(mismatch.summary.host_verification,'not-run');
  assert.equal(mismatch.summary.electrical_verification,'not-run');
});
test('rejects missing source, UUID/type mismatch and source board mismatch',()=>{
  for(const fn of [(_m,f)=>f.delete('pcb/Board.epcb2'),(_m,f)=>f.set('pcb/Board.epcb2',source('PCB','wrong')),
    (_m,f)=>f.set('pcb/Board.epcb2',source('SCH_PAGE','c')),
    (_m,f)=>f.set('sch/Main/Main.ecfg',source('SCH','s',row('META','META',{board:'other'})))])
    assert.throws(()=>observeProject('design.eprj3',changed(fn)));
});
test('rejects traversal, Windows aliases, duplicate mapped paths and broken membership',()=>{
  for(const v of ['../x','a/b','a\\b','C:bad','NUL','com1.txt','a.','a ','']) assert.throws(()=>safeSegment(v));
  for(const fn of [m=>m.profile.schematics.s.name='../bad',m=>m.profile.pcbs.c.board='missing',
    m=>m.profile.sheets.p.schematic_uuid='missing',m=>m.profile.pcbs.c.uuid='wrong',
    m=>m.profile.sheets.q={uuid:'q',title:'page',schematic_uuid:'s'},m=>m.profile.pcbs.s={uuid:'s',title:'Other',board:'b'}])
    assert.throws(()=>observeProject('design.eprj3',changed(fn)));
});
test('rejects omitted design data, unsupported categories and case-ambiguous files',()=>{
  for(const fn of [(_m,f)=>f.set('pcb/extra.epcb2',source('PCB','extra')),m=>m.profile.simulations.x={},
    m=>m.profile.pcbs.c.parent_uuid='parent',(_m,f)=>f.set('Notes.md',Buffer.from('other'))])
    assert.throws(()=>observeProject('design.eprj3',changed(fn)));
});
test('strict manifest parsing rejects escaped duplicate keys and unsafe numbers',()=>{
  for(const bytes of [Buffer.from('{"format":"folder","format":"folder"}'),Buffer.from('{"x":9007199254740992}'),Buffer.from([255]),
    Buffer.concat([fixture().files.get('design.eprj3'),Buffer.from(',"extra":true')])]) {
    const {files}=fixture();files.set('design.eprj3',bytes);assert.throws(()=>observeProject('design.eprj3',files));
  }
});

test('actual project CLI checks full folder, refuses overwrite and project-local output',async t=>{
  if(process.platform!=='win32') return t.skip('Windows D-only CLI');
  const parent=await realpath(tmpdir());assert.match(parent,/^D:[\\/]/i);
  const root=await mkdtemp(join(parent,'source-project-'));
  t.after(async()=>{
    const actual=await realpath(root);assert.equal(dirname(actual),parent);
    assert.ok(basename(actual).startsWith('source-project-'));await rm(actual,{recursive:true,force:true});
  });
  const project=join(root,'project'),reports=join(root,'reports');await mkdir(project);await mkdir(reports);
  for(const [p,b] of fixture().files) {const target=join(project,p);await mkdir(dirname(target),{recursive:true});await writeFile(target,b);}
  const manifest=join(project,'design.eprj3'),output=join(reports,'result.json');
  const cli=fileURLToPath(new URL('../build/source-project-cli.js',import.meta.url));
  const run=(a,b,...options)=>spawnSync(process.execPath,[cli,'--manifest',a,'--output',b,...options],{encoding:'utf8',windowsHide:true});
  assert.equal(run(manifest,output).status,0);
  const frozen=await readFile(output,'utf8');assert.equal(JSON.parse(frozen).summary.bound_documents,4);
  const analysis=join(reports,'correspondence.json');
  assert.equal(spawnSync(process.execPath,[cli,'--manifest',manifest,'--output',analysis,'--analysis','correspondence'],{encoding:'utf8',windowsHide:true}).status,0);
  assert.equal(JSON.parse(await readFile(analysis,'utf8')).kind,'jlceda-source-correspondence-observation');
  assert.equal(run(manifest,output).status,1);assert.equal(await readFile(output,'utf8'),frozen);
  assert.equal(run(manifest,join(project,'bad.json')).status,1);
  assert.equal(run('C:/not-read',join(reports,'bad.json')).status,1);
  await t.test('PCB pad diagnostics retain explicit source locations and reject unpinned requests',async()=>{
    const pcbPath='pcb/Board.epcb2';
    const boardFile=join(project,pcbPath);
    const board=Buffer.concat([
      source('FOOTPRINT','footprint',row('PAD','template-pad',{num:'01'})),
      source('PCB','c',[
        row('META','META',{board:'b',parent:'',title:'Board'}),
        row('COMPONENT','known',{}),
        row('ATTR','designator-known',{parentId:'known',key:'Designator',value:'R1'}),
        row('ATTR','footprint-known',{parentId:'known',key:'Footprint',value:'footprint'}),
        row('COMPONENT','unknown',{}),
        row('ATTR','designator-unknown',{parentId:'unknown',key:'Designator',value:'R2'}),
        row('PAD_NET',JSON.stringify(['PAD_NET','known','01','template-pad']),{padNet:'VDD'}),
        row('PAD_NET',JSON.stringify(['PAD_NET','unknown','01','template-pad']),{padNet:''}),
      ].join('')),
    ]);
    await writeFile(boardFile,board);
    const digest=createHash('sha256').update(board).digest('hex');
    const options=['--analysis','pcb-pad-declarations','--pcb-path',pcbPath,'--pcb-sha256',digest];
    const output=join(reports,'pads.json'),missing=join(reports,'invalid-pads.json');
    const result=run(manifest,output,...options);
    assert.equal(result.status,0,result.stderr);
    const saved=await readFile(output,'utf8');
    const report=JSON.parse(saved);
    assert.equal(report.kind,'jlceda-pcb-pad-declarations-diagnostic');
    assert.deepEqual(report.pcb,{path:pcbPath,uuid:'c',board:'b',title:'Board',
      source:{bytes:board.length,sha256:digest},head_line:3,meta_line:4});
    assert.deepEqual(report.summary,{files:6,records:11,components:2,declarations:2,named:1,empty:1,
      states:{'exact-template-reference':1,'unknown-footprint':1,'local-pad-not-found':0,
        'unknown-pad-number':0,'pad-number-conflict':0},scope:'file-local-declarations'});
    const [known,unknown]=report.instances;
    assert.deepEqual([known.instance.line,known.designator.value,unknown.instance.line,unknown.designator.value],[5,'R1',8,'R2']);
    const [named]=known.declarations,[empty]=unknown.declarations;
    assert.deepEqual([named.state,named.assignment,named.pad_number,named.net_name],['exact-template-reference','named-declaration','01','VDD']);
    assert.deepEqual(named.source,{path:pcbPath,sha256:digest,document_uuid:'c',document_type:'PCB',line:10,
      atom_id:JSON.stringify(['PAD_NET','known','01','template-pad']),field:'/padNet'});
    assert.deepEqual(named.template_pad,{path:pcbPath,sha256:digest,document_uuid:'footprint',document_type:'FOOTPRINT',
      line:2,atom_id:'template-pad'});
    assert.deepEqual([empty.state,empty.assignment,empty.pad_number,empty.net_name,empty.source.line,empty.template_pad],
      ['unknown-footprint','empty-declaration','01','',11,null]);
    for(const [rejected,error] of [
      [[...options.slice(0,-1),'0'.repeat(64)],/Missing or mismatched pinned PCB bytes/],
      [options.slice(0,-2),/PCB path and digest required/],
      [options.slice(2),/PCB path and digest required/],
    ]){
      const refuse=run(manifest,missing,...rejected);
      assert.equal(refuse.status,1,refuse.stderr);
      assert.match(refuse.stderr,error);
      await assert.rejects(readFile(missing),{code:'ENOENT'});
    }
    assert.equal(run(manifest,output,...options).status,1);
    assert.equal(await readFile(output,'utf8'),saved);
    assert.deepEqual(await readFile(boardFile),board);
  });
  await writeFile(join(project,'pcb/Board.epcb2'),source('PCB','wrong'));
  assert.equal(run(manifest,join(reports,'mismatch.json')).status,1);
});
