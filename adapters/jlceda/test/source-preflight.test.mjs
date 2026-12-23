import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { inventory, sourcePreflight } from '../build/source-preflight.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const raw = (value, extra={}) => ({transport:'completed',exit_code:value?.ok===false?1:0,
  stdout:JSON.stringify(value),stderr:'',error:null,duration_ms:7,...extra});
async function fixture(t) {
  const parent=await realpath(tmpdir());
  if(process.platform==='win32') assert.match(parent,/^D:[\\/]/i);
  const root=await mkdtemp(join(parent,'source-preflight-'));
  const checkedRoot=await realpath(root);
  assert.equal(dirname(checkedRoot),parent);
  assert.ok(basename(checkedRoot).startsWith('source-preflight-'));
  t.after(async()=>{
    let actual;
    try {actual=await realpath(root);} catch(error) {if(error.code==='ENOENT') return;throw error;}
    assert.equal(actual,checkedRoot);
    assert.equal(dirname(actual),parent);
    assert.ok(basename(actual).startsWith('source-preflight-'));
    if(process.platform==='win32') assert.match(parent,/^D:[\\/]/i);
    await rm(actual,{recursive:true,force:true});
  });
  for(const name of ['tool','input','reports']) await mkdir(join(root,name));
  const tool=join(root,'tool','validator.js'), input=join(root,'input','example.epcb');
  const dependency=join(root,'tool','schema.json');
  await writeFile(tool,'// caller trusted fixture\n');
  await writeFile(dependency,'{"version":1}\n');
  await writeFile(input,'["META",{}]\n');
  const options={kind:'format-skill',tool,input,onlyD:false,timeoutMs:200};
  const value={ok:true,input:{kind:'file',path:input,bytes:(await stat(input)).size,records:1,bom:false,crlf:false},
    docs:[],summary:{error:0,warning:0,info:0,byCode:{}},problems:[]};
  return {root,tool,input,dependency,options,value};
}
const incomplete=report=>{
  assert.equal(report.summary.state,'incomplete');
  assert.equal(report.summary.format_result,'unknown');
  assert.equal(report.summary.host_verification,'not-run');
  assert.equal(report.summary.electrical_verification,'not-run');
  assert.equal(report.summary.record,'unverified');
  assert.ok(report.diagnostics.length>0);
};

test('both explicit validators use fixed strict arguments and preserve raw observations',async t=>{
  const f=await fixture(t);
  for(const kind of ['installed-cli','format-skill']) {
    let calls=0;
    const response=raw(f.value,{stdout:'\uFEFF'+JSON.stringify(f.value)+'\n'});
    const report=await sourcePreflight({...f.options,kind},async(binary,args,timeout)=>{
      calls++;
      assert.equal(binary,process.execPath);
      assert.equal(timeout,200);
      assert.deepEqual(args,kind==='installed-cli'?[f.tool,'validate','--file',f.input,'--max-problems','200']:
        [f.tool,f.input,'--json','--max-problems','200']);
      return response;
    });
    assert.equal(calls,1);
    assert.equal(report.summary.state,'completed');
    assert.equal(report.summary.format_result,'passed');
    assert.deepEqual(report.value,f.value);
    assert.deepEqual(report.before,report.after);
    assert.equal(report.before.tool.length,2);
    assert.deepEqual(report.raw,{...response,stdout_sha256:sha(response.stdout),stderr_sha256:sha('')});
    assert.deepEqual(JSON.parse(JSON.stringify(report)),report);
  }
});

test('complete format failures are retained as failed, not transport failures',async t=>{
  const f=await fixture(t);
  f.value.ok=false;
  f.value.summary={error:1,warning:1,info:1,byCode:{SCHEMA_REQUIRED:1,COMPANION_MISSING:1,NOTICE:1}};
  f.value.problems=[{severity:'error',code:'SCHEMA_REQUIRED',message:'Required',type:'META'},
    {severity:'warning',code:'COMPANION_MISSING',message:'Missing'},
    {severity:'info',code:'NOTICE',message:'Observed'}];
  const report=await sourcePreflight(f.options,async()=>raw(f.value));
  assert.equal(report.summary.state,'completed');
  assert.equal(report.summary.format_result,'failed');
  assert.deepEqual(report.value,f.value);
});

test('malformed, duplicate, unsafe and wrapper injection stdout cannot become complete',async t=>{
  const f=await fixture(t), valid=JSON.stringify(f.value);
  for(const stdout of ['garbage','',valid+',"extra":1',valid+' {}',
    valid.replace('"ok":true','"ok":false,"ok":true'),
    valid.replace('"ok":true','"ok":true,"\\u006fk":true'),
    valid.replace('"records":1','"records":9007199254740993'),
    valid.replace('"records":1','"records":1e999')]) {
    const report=await sourcePreflight(f.options,async()=>raw(f.value,{stdout}));
    incomplete(report);
    assert.equal(report.raw.stdout,stdout);
    assert.equal(report.raw.stdout_sha256,sha(stdout));
  }
});

test('nonboolean, identity and summary contradictions fail closed',async t=>{
  const f=await fixture(t);
  const mutations=[v=>v.ok='true',v=>v.ok=1,v=>v.summary.error=1,v=>v.summary.warning=-1,
    v=>v.summary.info=0.5,v=>v.summary.byCode.UNKNOWN=0,v=>v.input.path+='x',v=>v.input.bytes++,
    v=>v.input.records=null,v=>v.input.bom=0,v=>v.docs=null,
    v=>v.docs=[null],v=>v.docs=[{}],
    v=>{v.ok=false;},v=>{v.problems.push({severity:'fatal',code:'X',message:'X'});},
    v=>{v.problems.push({severity:'warning',code:'X',message:'X',type:null});},
    v=>{v.problems.push({severity:'warning',code:'X',message:''});}];
  for(const mutate of mutations) {
    const value=structuredClone(f.value);mutate(value);
    incomplete(await sourcePreflight(f.options,async()=>raw(value)));
  }
  incomplete(await sourcePreflight(f.options,async()=>raw(f.value,{exit_code:1})));
  const failed=structuredClone(f.value);failed.ok=false;failed.summary.error=1;
  failed.summary.byCode.X=1;failed.problems=[{severity:'error',code:'X',message:'X'}];
  incomplete(await sourcePreflight(f.options,async()=>raw(failed,{exit_code:0})));
});

test('document diagnostic fields require explicit typed values',async t=>{
  const f=await fixture(t);
  const doc={index:0,records:1,atoms:0,uuid:'',docType:'',deleted:false,startLine:1};
  f.value.docs=[doc];
  assert.equal((await sourcePreflight(f.options,async()=>raw(f.value))).summary.state,'completed');
  for(const [key,bad] of [['index',-1],['records',0.5],['atoms',null],['uuid',null],
    ['docType',3],['deleted',0],['startLine',0],['startLine',1.5]]) {
    const value=structuredClone(f.value);value.docs[0][key]=bad;
    incomplete(await sourcePreflight(f.options,async()=>raw(value)));
  }
  for(const key of Object.keys(doc)) {
    const value=structuredClone(f.value);delete value.docs[0][key];
    incomplete(await sourcePreflight(f.options,async()=>raw(value)));
  }
});

test('truncated problems, wrong byCode and more than 200 problems are incomplete',async t=>{
  const f=await fixture(t);
  for(const n of [199,200,201]) {
    const value=structuredClone(f.value);
    value.problems=Array.from({length:n},()=>({severity:'warning',code:'X',message:'X'}));
    value.summary.warning=201;value.summary.byCode.X=201;
    incomplete(await sourcePreflight(f.options,async()=>raw(value)));
  }
  const value=structuredClone(f.value);
  value.problems=[{severity:'warning',code:'X',message:'X'}];value.summary.warning=1;value.summary.byCode.Y=1;
  incomplete(await sourcePreflight(f.options,async()=>raw(value)));
});

test('timeout, output limits, spawn errors and stderr retain raw text without certification',async t=>{
  const f=await fixture(t);
  for(const extra of [{transport:'timeout',error:'deadline',exit_code:null},
    {transport:'output-limit',error:'limit',exit_code:null},
    {transport:'spawn-error',error:'spawn',exit_code:null},{stderr:'warning on stderr\n'},
    {stdout:' '.repeat(4*1024*1024+1)}]) {
    const response=raw(f.value,extra);
    const report=await sourcePreflight(f.options,async()=>response);
    incomplete(report);
    assert.equal(report.raw.stdout,response.stdout);assert.equal(report.raw.stderr,response.stderr);
  }
  const report=await sourcePreflight(f.options,async()=>{throw new Error('runner failed');});
  incomplete(report);assert.equal(report.raw.transport,'spawn-error');assert.equal(report.raw.error,'runner failed');
});

test('source and tool dependency changes invalidate otherwise complete diagnostics',async t=>{
  for(const target of ['input','dependency']) {
    const f=await fixture(t);
    const report=await sourcePreflight(f.options,async()=>{await writeFile(f[target],'changed');return raw(f.value);});
    incomplete(report);assert.ok(report.after);assert.notDeepEqual(report.before,report.after);
    assert.match(report.diagnostics.join(' '),/changed/);
  }
});

test('postcheck deletion retains original identity and tool output',async t=>{
  const f=await fixture(t);
  const report=await sourcePreflight(f.options,async()=>{await rm(f.input);return raw(f.value);});
  incomplete(report);assert.equal(report.after,null);assert.ok(report.before.source.sha256);
  assert.deepEqual(report.value,f.value);assert.match(report.diagnostics.join(' '),/Postcheck failed/);
});

test('invalid options and non JS tools are rejected before invocation',async t=>{
  const f=await fixture(t);let calls=0;
  const runner=async()=>{calls++;return raw(f.value);};
  for(const change of [{kind:'unknown'},{timeoutMs:99},{timeoutMs:30001},{timeoutMs:NaN},{onlyD:true,input:'C:/bad'}]) {
    await assert.rejects(sourcePreflight({...f.options,...change},runner));
  }
  await assert.rejects(sourcePreflight({...f.options,tool:f.dependency},runner));assert.equal(calls,0);
});

test('dependency inventory refuses directory symlinks and oversized files',async t=>{
  const f=await fixture(t);
  const link=join(dirname(f.tool),'linked');
  await symlink(dirname(f.input),link,process.platform==='win32'?'junction':'dir');
  await assert.rejects(inventory(dirname(f.tool)),/symlink|junction/);
  await rm(link);
  const {open}=await import('node:fs/promises');
  const handle=await open(f.dependency,'r+');await handle.truncate(64*1024*1024+1);await handle.close();
  await assert.rejects(inventory(dirname(f.tool)),/bounded file/);
});

test('CLI refuses C paths before any tool invocation',()=>{
  const result=spawnSync(process.execPath,[resolve('build/source-preflight-cli.js'),'--kind','format-skill',
    '--tool','C:/not-a-tool.js','--input','D:/source.epcb','--output','D:/report.json'],{encoding:'utf8'});
  assert.equal(result.status,1);assert.match(result.stderr,/absolute D:/);
});

test('D-only CLI reserves output before invocation and rejects self-pollution', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t), marker=join(f.root,'invoked'), output=join(f.root,'reports','report.json');
  await writeFile(f.tool,`require('node:fs').writeFileSync(${JSON.stringify(marker)},'invoked');`);
  await writeFile(output,'preserve me');
  const invoke=destination=>spawnSync(process.execPath,[resolve('build/source-preflight-cli.js'),'--kind','format-skill',
    '--tool',f.tool,'--input',f.input,'--output',destination],{encoding:'utf8'});
  const existing=invoke(output);assert.equal(existing.status,1);assert.match(existing.stderr,/EEXIST/);
  assert.equal(await readFile(output,'utf8'),'preserve me');await assert.rejects(stat(marker));
  for(const destination of [join(dirname(f.input),'report.json'),join(dirname(f.tool),'report.json')]) {
    const result=invoke(destination);assert.equal(result.status,1);assert.match(result.stderr,/outside tool and input/);
    await assert.rejects(stat(marker));await assert.rejects(stat(destination));
  }
});

test('real CLI accepts preinstalled Node with D project paths and preserves standalone JSON report', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t), output=join(f.root,'reports','new-report.json');
  await writeFile(f.tool,`const fs=require('node:fs');const input=process.argv[2];console.log(JSON.stringify({ok:true,input:{kind:'file',path:input,bytes:fs.statSync(input).size,records:1,bom:false,crlf:false},docs:[],summary:{error:0,warning:0,info:0,byCode:{}},problems:[]}));`);
  const invoke=destination=>spawnSync(process.execPath,[resolve('build/source-preflight-cli.js'),'--kind','format-skill',
    '--tool',f.tool,'--input',f.input,'--output',destination],{encoding:'utf8'});
  const result=invoke(output);assert.equal(result.status,0,result.stderr+result.stdout);
  const report=JSON.parse(await readFile(output,'utf8'));
  assert.equal(report.summary.state,'completed');assert.equal(report.summary.format_result,'passed');
  assert.equal(report.configuration.node,process.execPath);assert.equal(report.configuration.only_d_enforced,true);
  assert.equal(report.raw.stdout_sha256,sha(report.raw.stdout));
  const bad=invoke('C:/disallowed-project-output.json');assert.equal(bad.status,1);assert.match(bad.stderr,/absolute D:/);
});

test('a parsed diagnostic and independent postcheck failure are both preserved',async t=>{
  const f=await fixture(t);
  f.value.input.bytes++;
  const response=raw(f.value);
  const report=await sourcePreflight(f.options,async()=>{
    await writeFile(f.dependency,'{"version":2}\n');
    return response;
  });
  incomplete(report);
  assert.deepEqual(report.value,f.value);
  assert.equal(report.raw.stdout,response.stdout);
  assert.notDeepEqual(report.before.tool,report.after.tool);
  assert.deepEqual(report.diagnostics,[
    'Diagnostic input identity or document shape mismatch',
    'Node/source/tool inventory changed during validation',
  ]);
});
