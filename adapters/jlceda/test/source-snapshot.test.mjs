import test from 'node:test';
import assert from 'node:assert/strict';
import { DIAGNOSTIC_PCB_MAX_BYTES, observeDiagnosticPcbSource, observeSource } from '../build/source-snapshot.js';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const row=(type,id,data,ticket=1,extra={})=>JSON.stringify({type,...(id===null?{}:{id}),ticket,...extra})+'||'+
  (data===undefined?'':JSON.stringify(data))+'|\n';
const head=(docType='PCB',uuid='board')=>row('DOCHEAD',null,{docType,uuid,client:'client'});
const observe=s=>observeSource(Buffer.from(s));

test('separates embedded libraries and instances; preserves identity, unknowns and library defaults',()=>{
  const s=head('SYMBOL','symbol')+row('PIN','p',{partId:'part'})+row('ATTR','pn',{parentId:'p',key:'Pin Number',value:'01'})+
    head('DEVICE','device')+row('META','META',{attributes:{MPN:'Example'}})+
    head('SCH_PAGE','page')+row('COMPONENT','c',{partId:'part',attrs:{MPN:null}})+
    row('ATTR','symbol-ref',{parentId:'c',key:'Symbol',value:'symbol'})+
    row('ATTR','device-ref',{parentId:'c',key:'Device',value:'device'})+
    row('WIRE','w',{})+row('LINE','l',{lineGroup:'w',startX:0,endX:1})+
    row('ATTR','net',{parentId:'w',key:'NET',value:'VDD'});
  const r=observe(s);
  assert.equal(r.views.length,1); assert.equal(r.views[0].components.length,1);
  const c=r.views[0].components[0];
  assert.equal(c.data.attrs.MPN,null);
  assert.equal(c.libraries.find(l=>l.attribute==='Device').matches[0].uuid,'device');
  assert.equal(r.documents[0].atoms[1].data.value,'01');
  assert.equal(r.views[0].wires[0].lines[0].id,'l');
  assert.equal(r.views[0].wires[0].attributes[0].data.value,'VDD');
  assert.equal(r.summary.connectivity,'not-inferred');
});

test('preserves all tombstones and decodes PAD_NET compound source identity',()=>{
  const r=observe(head()+row('COMPONENT','c',{})+
    row('PAD_NET',JSON.stringify(['PAD_NET','c','01','ep']),{padNet:'',padLen:null})+
    row('NET',JSON.stringify(['NET','old']),undefined));
  assert.equal(r.summary.tombstones,1);
  assert.equal(r.documents[0].atoms[2].deleted,true);
  assert.equal(r.views[0].pad_nets[0].pad_number,'01');
  assert.equal(r.views[0].pad_nets[0].net_name,'');
  assert.equal(r.views[0].nets.length,0);
});

test('accepts final EOF terminator omission only, BOM and CRLF',()=>{
  const source=head()+row('COMPONENT','c',{});
  assert.equal(observe(source.slice(0,-2)).views[0].components.length,1);
  assert.equal(observe('\uFEFF'+source.replaceAll('\n','\r\n')).views[0].components.length,1);
  assert.throws(()=>observe(head().slice(0,-2)+'\n'+row('COMPONENT','c',{})),/terminator/);
});

test('preserves a final empty tombstone without a trailer; never treats the separator as an interior trailer',()=>{
  const terminated=row('LINE','deleted-at-eof',undefined,18406);
  const eof=terminated.slice(0,-2);
  const prefix=head('SCH_PAGE','example');
  const observed=observe(prefix+eof);
  assert.equal(observed.summary.tombstones,1);
  assert.deepEqual(observed.documents[0].atoms,observe(prefix+terminated).documents[0].atoms);
  assert.throws(()=>observe(prefix+eof+'\n'+row('LINE','following',{})),/Missing row terminator at line 2/);
  assert.throws(()=>observe(prefix+eof+'\r\n'),/Missing row terminator at line 2/);
  assert.throws(()=>observe(prefix+eof.slice(0,-1)),/Missing shell separator at line 2/);
  assert.throws(()=>observe(prefix+eof+'null'),/JSON null is not an empty tombstone/);
  assert.throws(()=>observe(prefix+row('DOCHEAD',null,undefined).slice(0,-2)),/Invalid DOCHEAD shell\/payload/);
});

test('rejects historical competition, even different types or equivalent compound IDs',()=>{
  for(const s of [head()+row('LINE','a',{})+row('ATTR','a',{},2),
    head()+head('PCB','board'),head()+row('NET','["NET", "x"]',{})+row('NET','["NET","x"]',{})]) {
    assert.throws(()=>observe(s),/Repeated/);
  }
});

test('rejects unsupported history by key presence even false, and control atoms',()=>{
  for(const extra of [{pend:false},{revoke:false},{isDelete:false}])
    assert.throws(()=>observe(head()+row('LINE','a',{},1,extra)),/Unsupported shell/);
  for(const name of ['EDIT_HEAD','DELETE_DOC','X_NET_GROUP','XNET_GROUP'])
    assert.throws(()=>observe(head()+row(name,'a',{})),/Unsupported history/);
});

test('rejects JSON ambiguity, invalid encoding, malformed rows and unsafe numbers',()=>{
  for(const s of [head()+'{"type":"LINE","id":"a","ticket":1}||{"x":1,"\\u0078":2}|\n',
    head()+'{"type":"LINE","id":"a","ticket":1}||{},"extra":true|\n',
    head()+row('LINE','a',{x:9007199254740992}),
    head()+row('LINE','a',null),head()+row('LINE','a',''),
    head()+'{"type":"LINE","id":"a","ticket":1}||{}\n',
    row('LINE','a',{}),head()+row('LINE','a',{},-1)]) assert.throws(()=>observe(s));
  assert.throws(()=>observeSource(Buffer.from([0xff])),/encoded data/);
  assert.throws(()=>observeSource(Buffer.alloc(0)),/MiB/);
  assert.throws(()=>observeSource(Buffer.alloc(16*1024*1024+1)),/MiB/);
});

test('keeps BOM handling at file start and rejects ambiguous standalone payloads',()=>{
  const prefix=head()+'{"type":"COMPONENT","id":"c","ticket":1}||';
  const withPayload=payload=>observe(prefix+payload+'|\n');
  const nested='{"nested":'+ '['.repeat(64)+'0'+']'.repeat(64)+'}';
  assert.deepEqual(withPayload(nested).documents[0].atoms[0].data,JSON.parse(nested));
  for(const payload of ['\uFEFF{}','{}{}','{},"extra":true']) {
    assert.throws(()=>withPayload(payload),SyntaxError);
  }
  assert.throws(()=>withPayload('{"nested":{"x":1,"\\u0078":2}}'),/Duplicate JSON key/);
  assert.throws(()=>withPayload('{"x":1e400}'),/Non-finite or unsafe integer/);
});

test('rejects orphan and malformed PAD_NET source claims',()=>{
  for(const id of [JSON.stringify(['PAD_NET','missing','1','']),JSON.stringify(['PAD_NET','c',1,'']),'bad'])
    assert.throws(()=>observe(head()+row('COMPONENT','c',{})+row('PAD_NET',id,{padNet:'VDD'})));
});

const diagnosticMeta={title:'PCB',board:'Pinned board',parent:''};
const diagnosticBoard=head()+row('META','META',diagnosticMeta);
const pinDiagnostic=(bytes,overrides={})=>observeDiagnosticPcbSource(bytes,{
  ...diagnosticMeta,uuid:'board',sha256:createHash('sha256').update(bytes).digest('hex'),...overrides,
});

test('diagnostic PCB requires exact identity and preserves the strict observation shape',()=>{
  const source=Buffer.from(head('SYMBOL','sym')+head('FOOTPRINT','fp')+head('DEVICE','device')+
    head('FONT','font')+diagnosticBoard+row('COMPONENT','c',{})+
    row('PAD_NET',JSON.stringify(['PAD_NET','c','01','ep']),{padNet:'',padLen:null}));
  assert.deepEqual(pinDiagnostic(source),observeSource(source));
  for(const mismatch of [{uuid:'other'},{title:'pcb'},{board:'pinned board'},{parent:'wrong'}]) {
    assert.throws(()=>pinDiagnostic(source,mismatch),/Diagnostic PCB (DOCHEAD|META) mismatch/);
  }
  for(const invalid of [head('FONT','font'),diagnosticBoard+head('PCB','other'),head()]) {
    assert.throws(()=>pinDiagnostic(Buffer.from(invalid)),/Diagnostic PCB (DOCHEAD|META) mismatch/);
  }
  assert.throws(()=>pinDiagnostic(Buffer.from(head('SCH_PAGE','page')+diagnosticBoard)),/Unexpected document/);
  assert.throws(()=>pinDiagnostic(Buffer.from(diagnosticBoard+row('META','second-meta',diagnosticMeta))),/META mismatch/);
  assert.throws(()=>pinDiagnostic(Buffer.from(head()+row('META','META',undefined))),/META mismatch/);
});

test('diagnostic PCB rejects a missing or stale digest before strict row parsing',()=>{
  const invalid=Buffer.from([0xff]);
  assert.throws(()=>pinDiagnostic(invalid,{sha256:undefined}),/requires a SHA-256 digest/);
  assert.throws(()=>pinDiagnostic(invalid,{sha256:'0'.repeat(64)}),/digest mismatch/);
  assert.throws(()=>pinDiagnostic(invalid),/encoded data/);
  for(const [tail,error] of [
    [row('LINE','dup',{})+row('LINE','dup',{}),/Repeated atom ID/],
    [row('DELETE_DOC','control',{}),/Unsupported history/],
    [row('PAD_NET',JSON.stringify(['PAD_NET','missing','1','ep']),{padNet:'VDD'}),/Invalid\/orphan PAD_NET/],
  ]) {
    assert.throws(()=>pinDiagnostic(Buffer.from(diagnosticBoard+tail)),error);
  }
});

test('diagnostic PCB has a separate bounded size profile',()=>{
  const bytes=Buffer.alloc(16*1024*1024+1,0x20);
  bytes.write(diagnosticBoard);
  assert.throws(()=>observeSource(bytes),/1\.\.16 MiB/);
  assert.equal(pinDiagnostic(bytes).source.bytes,bytes.length);
  assert.throws(()=>observeDiagnosticPcbSource(Buffer.alloc(DIAGNOSTIC_PCB_MAX_BYTES+1),{
    ...diagnosticMeta,uuid:'board',sha256:'0'.repeat(64),
  }),/1\.\.40 MiB/);
});

test('actual CLI reads bounded file, rejects overwrite, C paths and source-folder outputs',async t=>{
  if(process.platform!=='win32') return t.skip('Windows D-only CLI');
  const parent=await realpath(tmpdir()); assert.match(parent,/^D:[\\/]/i);
  const root=await mkdtemp(join(parent,'source-snapshot-'));
  t.after(async()=>{
    const actual=await realpath(root);
    assert.equal(dirname(actual),parent); assert.ok(basename(actual).startsWith('source-snapshot-'));
    await rm(actual,{recursive:true,force:true});
  });
  const sources=join(root,'sources'),reports=join(root,'reports');
  await mkdir(sources); await mkdir(reports);
  const input=join(sources,'page.esch2'),output=join(reports,'result.json');
  const source=head('SCH_PAGE','page')+row('COMPONENT','c',{});
  await writeFile(input,source);
  const cli=fileURLToPath(new URL('../build/source-snapshot-cli.js',import.meta.url));
  const run=(a,b)=>spawnSync(process.execPath,[cli,'--input',a,'--output',b],{encoding:'utf8',windowsHide:true});
  assert.equal(run(input,output).status,0);
  const frozen=await readFile(output,'utf8');
  assert.equal(JSON.parse(frozen).views[0].components.length,1);
  assert.equal(run(input,output).status,1); assert.equal(await readFile(output,'utf8'),frozen);
  assert.equal(run(input,join(sources,'pollution.json')).status,1);
  assert.equal(run('C:/not-read',join(reports,'bad.json')).status,1);
  assert.equal(await readFile(input,'utf8'),source);
});
