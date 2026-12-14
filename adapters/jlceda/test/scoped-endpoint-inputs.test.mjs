import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,writeFile,unlink,rmdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {loadScopedEndpointInputs} from '../build/scoped-endpoint-inputs.js';
import {observeProjectReadOnly} from '../build/source-project.js';

const [board_uuid,page_uuid,schematic_uuid]=['a','b','c'].map(c=>c.repeat(16));
const file='Test.eprj3';
const row=(head,body)=>`${JSON.stringify(head)}||${JSON.stringify(body)}|\n`;
const doc=(docType,uuid)=>row({type:'DOCHEAD'},{docType,uuid,client:'fixture'});
const files=new Map([
  [file,Buffer.from(JSON.stringify({format:'folder',profile:{boards:{[board_uuid]:{uuid:board_uuid,title:'Fixture board'}},
    schematics:{[schematic_uuid]:{uuid:schematic_uuid,name:'S',board:board_uuid}},
    sheets:{[page_uuid]:{uuid:page_uuid,schematic_uuid,title:'P'}},pcbs:{},panels:{}}}))],
  ['sch/S/S.ecfg',Buffer.from(doc('SCH',schematic_uuid)+row({type:'META',id:'META',ticket:1},{board:board_uuid}))],
  ['sch/S/P.esch2',Buffer.from(doc('SCH_PAGE',page_uuid))],
]);
const sha=value=>createHash('sha256').update(value).digest('hex');
const inventory_sha256=sha(JSON.stringify(observeProjectReadOnly(file,files).inventory));
const receipts=['editor-observation','launch','lifecycle-observation','pre-launch-source-inventory',
  'external-source-comparison','probe-result','supervisor-result','build-identity'];

const localD=process.platform==='win32'&&/^D:\\/i.test(process.env.TEMP??'');
test('scoped endpoint loader binds full original, copy and eight receipt bytes; rejects changed sources and duplicate JSON',
  {skip:!localD},async()=>{
    const base=await mkdtemp(join(process.env.TEMP,'scoped-inputs-'));
    const original=join(base,'original'),run=join(base,'run'),copy=join(run,'input','project');
    const written=new Set(),dirs=[join(original,'sch','S'),join(original,'sch'),original,join(copy,'sch','S'),join(copy,'sch'),copy,join(run,'input'),run,base];
    const put=async(path,content)=>{await mkdir(dirname(path),{recursive:true});await writeFile(path,content);written.add(path);};
    try {
      for(const root of [original,copy])for(const [path,bytes] of files)await put(join(root,path),bytes);
      for(const name of receipts)await put(join(run,name+'.json'),'{}');
      const args={manifest:join(original,file),run,board_uuid,page_uuid,inventory_sha256,capture_sha256:sha('{}')};
      const inputs=await loadScopedEndpointInputs(args);
      assert.equal(inputs.files.size,3);assert.equal(Object.keys(inputs.receipt_digests).length,8);
      await inputs.recheck();
      await assert.rejects(loadScopedEndpointInputs({...args,capture_sha256:'0'.repeat(64)}),/capture digest mismatch/);
      await put(join(run,'launch.json'),'{"pid":1,"p\\u0069d":2}');
      await assert.rejects(inputs.recheck(),/changed during observation/);
      await assert.rejects(loadScopedEndpointInputs(args),/duplicate JSON key/i);
      await put(join(run,'launch.json'),'{}');
      await put(join(copy,'sch','S','P.esch2'),Buffer.concat([files.get('sch/S/P.esch2'),Buffer.from('\n')]));
      await assert.rejects(loadScopedEndpointInputs(args),/does not match fixed original/);
      await assert.rejects(inputs.recheck(),/changed during replay/);
    } finally {
      for(const path of written)await unlink(path);
      for(const path of dirs)await rmdir(path);
    }
  });
