import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmdirSync,unlinkSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {sealActiveEnet} from '../build/seal-active-enet.js';
import {createOwnedEnetCaptureReader} from '../build/owned-dual-enet-files.js';
const project_uuid='a'.repeat(64), schematic_document_uuid='b'.repeat(32), pcb_document_uuid='c'.repeat(32);
const run={run_id:'run',host_session_id:'session',project_uuid,schematic_document_uuid,pcb_document_uuid};
const fixture=(projectId=project_uuid)=>Buffer.from(JSON.stringify({version:'2.0.0',projectId,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},components:{R:{props:{Designator:'R1'},pinInfoMap:{'1':{name:'1',number:'1',net:'GND'}}}}}));
function capture(side,bytes=fixture()) {
  const request={side,project_uuid,document_uuid:run[`${side}_document_uuid`]};
  const invocation={...run,invocation_id:`export-${side}`};
  return {request,invocation,response:{...request,tab_id:`tab-${side}`,schema_version:1,kind:'active-enet-file',byte_length:bytes.length,base64:bytes.toString('base64')}};
}
function temp(t) {
  const base=realpathSync.native(tmpdir());
  if(process.platform==='win32') assert.match(base,/^D:\\/iu);
  const dir=mkdtempSync(join(base,'m41-seal-active-enet-'));
  t.after(()=>{for(const f of readdirSync(dir))unlinkSync(join(dir,f));rmdirSync(dir);});
  return dir;
}
test('seals both captures for the independent file reader and refuses overwrite',t=>{
  const dir=temp(t), events={};
  for(const side of ['schematic','pcb']){
    const {request,invocation,response}=capture(side);
    events[side]=sealActiveEnet(dir,request,invocation,response);
    assert.throws(()=>sealActiveEnet(dir,request,invocation,response),{code:'EEXIST'});
  }
  const reader=createOwnedEnetCaptureReader(dir,events);
  for(const side of ['schematic','pcb']) assert.deepEqual(reader.read(side,run).bytes,fixture());
});
test('mismatched document, wrong ENET project and malformed bytes create no file',t=>{
  const dir=temp(t),{request,invocation,response}=capture('schematic');
  assert.throws(()=>sealActiveEnet(dir,request,invocation,{...response,document_uuid:pcb_document_uuid}),/identity/);
  assert.throws(()=>sealActiveEnet(dir,request,invocation,capture('schematic',fixture('other')).response),/matching project/);
  assert.throws(()=>sealActiveEnet(dir,request,invocation,{...response,base64:'!'+response.base64.slice(1)}),/encoding/);
  assert.deepEqual(readdirSync(dir),[]);
});
