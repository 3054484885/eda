import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {createHash,webcrypto} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const build=spawnSync(process.execPath,['adapters/jlceda/eext-intake/build.mjs'],{cwd:root,env:process.env,encoding:'utf8',windowsHide:true});
assert.equal(build.status,0,build.stdout+'\n'+build.stderr);
const bundle=await readFile(new URL('../../../.runtime/eext-intake/host-bundle.js',import.meta.url),'utf8');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const runRoot='D:\\eext-intake-isolated';
const requestPath=runRoot+'\\intake-request.json';
const input=runRoot+'\\input\\source.epro2';
const output=runRoot+'\\import-output';
const receipts=runRoot+'\\receipts';
const runId='00000000-0000-4000-8000-000000000001';
const intentPath=receipts+'\\intake-'+runId+'.intent.json';
const receiptPath=receipts+'\\intake-'+runId+'.json';
const source=new Uint8Array(80).fill(65);
const request={schema_version:1,kind:'eda-source-intake-request',operation:'offline-source-intake',run_id:runId,
  run_root:runRoot,archive_sha256:hash(source),archive_bytes:source.length};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const projectDirectory='D:\\eda-projects';
const backgroundRoot=projectDirectory+'\\.ai-intake-v2';
const jobPath=backgroundRoot+'\\job.json',resultPath=backgroundRoot+'\\result.json',statusPath=backgroundRoot+'\\worker-status.json';
async function until(condition){for(let count=0;count<100;count++){if(condition())return;await tick();}assert.fail('background observation did not settle');}

function harness(options={}){
  const source=options.source??new Uint8Array(80).fill(65);
  const runRoot=options.background?backgroundRoot+'\\jobs\\'+runId:'D:\\eext-intake-isolated';
  const requestPath=runRoot+'\\intake-request.json',input=runRoot+'\\input\\source.epro2',output=runRoot+'\\import-output',receipts=runRoot+'\\receipts';
  const intentPath=receipts+'\\intake-'+runId+'.intent.json',receiptPath=receipts+'\\intake-'+runId+'.json';
  const files=new Map(),directories=new Set([runRoot,runRoot+'\\input',output,receipts]);
  if(options.background)directories.add(backgroundRoot);
  const calls={imports:[],saves:[],reads:[],dialogs:[],messages:[],exists:[],intervals:[],cleared:[],projectQueries:[]};
  const timers=new Map(),intervals=new Map();let timerId=0,now=0,sourceReads=0,releaseImport,releaseRead,releaseSave,releaseProjectQuery;
  files.set(requestPath,new File([options.requestText??JSON.stringify({...request,run_root:runRoot,archive_sha256:hash(source),archive_bytes:source.length,...options.request})],'intake-request.json'));
  const sourceFile=new File([source],Object.hasOwn(options,'sourceName')?String(options.sourceName):input);
  if(Object.hasOwn(options,'sourceName'))Object.defineProperty(sourceFile,'name',{value:options.sourceName});
  files.set(input,sourceFile);
  const listing=folder=>[...files.keys()].filter(path=>path.startsWith(folder+'\\')).map(path=>({name:path.split('\\').at(-1),isDirectory:false,fullPath:path}));
  const api={
    sys_Environment:{isClient:()=>options.client!==false,isOfflineMode:()=>options.offline!==false},
    sys_FileSystem:{
      getProjectsPaths:async()=>{calls.projectQueries.push(true);if(options.holdProjectQuery)await new Promise(resolve=>{releaseProjectQuery=resolve;});if(options.projectQueryError)throw Error('project lookup failed');return options.projectRoots??[projectDirectory];},
      openReadFilePathDialog:async(...args)=>{calls.dialogs.push(args);if(options.dialogError)throw Error('permission denied');return options.cancel?undefined:(options.selected??requestPath);},
      readFileFromFileSystem:async path=>{calls.reads.push(path);if(options.holdRead===path)await new Promise(resolve=>{releaseRead=resolve;});if(path===input){sourceReads++;if(options.changedSourceAt===sourceReads)return new File([new Uint8Array(80).fill(66)],'source.epro2');}return files.get(path);},
      existsPathInFileSystem:async path=>{calls.exists.push(path);return directories.has(path)||files.has(path);},
      listFilesOfFileSystem:async folder=>options.listing?.(folder,listing(folder))??listing(folder),
      saveFileToFileSystem:async(path,blob)=>{
        calls.saves.push(path);
        if(options.holdSave===path)await new Promise(resolve=>{releaseSave=resolve;});
        if(options.denySave===path)return false;
        const content=options.badReadback===path?'altered':await blob.arrayBuffer();
        files.set(path,new File([content],path.split('\\').at(-1)));
        if(options.replaceJobAtBusy&&path===statusPath)files.set(jobPath,new File(['changed slot'],'job.json'));
        if(options.advanceAtIntent&&path===intentPath)now=120001;
        return true;
      },
    },
    sys_FileManager:{importProjectByProjectFile:async(...args)=>{
      calls.imports.push(args);
      if(options.pendingImport)await new Promise(resolve=>{releaseImport=resolve;});
      if(options.importThrows)throw Error('official import rejected');
      if(options.oldReceiptAtImport)files.set(receiptPath,new File(['old receipt'],'old.json'));
      if(options.oldSlotResultAtImport)files.set(resultPath,new File(['other result'],'result.json'));
      files.set(output+'\\source.eprj3',new File(['manifest'],'source.eprj3'));
      if(!options.manifestOnly)files.set(output+'\\source\\SHEET.esch',new File(['source'],'SHEET.esch'));
      return options.importResult??{itemType:'Project',uuid:'a'.repeat(64),friendlyName:'来源',teamUuid:''};
    }},
    sys_Dialog:{showInformationMessage:(...args)=>calls.messages.push(args)},
  };
  if(options.background)api.sys_Timer={
    setIntervalTimer:(id,ms,callback)=>{calls.intervals.push({id,ms});if(options.timerDenied)return false;intervals.set(id,callback);return true;},
    clearIntervalTimer:id=>{calls.cleared.push(id);return intervals.delete(id);},
  };
  if(options.missingMethod)delete api.sys_FileSystem[options.missingMethod];
  const context=vm.createContext({eda:api,File,Blob,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,
    // Match the actual host sandbox: randomness is exposed, crypto.subtle is absent.
    crypto:options.noCrypto?undefined:{randomUUID:()=>webcrypto.randomUUID(),getRandomValues:value=>webcrypto.getRandomValues(value)},performance:{now:()=>now},
    setTimeout:(callback,ms)=>{const id=++timerId;timers.set(id,{callback,ms});return id;},clearTimeout:id=>timers.delete(id)});
  vm.runInContext(bundle,context,{filename:'dist/index.js'});
  return {api,files,calls,context,ext:context.edaEsbuildExportName,intervals,paths:{runRoot,requestPath,input,output,receipts,intentPath,receiptPath},
    expire:()=>{assert.equal(timers.size,1);[...timers.values()][0].callback();},
    release:()=>releaseImport?.(),releaseRead:()=>releaseRead?.(),releaseSave:()=>releaseSave?.(),releaseProjectQuery:()=>releaseProjectQuery?.(),advance:ms=>{now+=ms;},timers,
    poll:()=>{assert.equal(intervals.size,1);[...intervals.values()][0]();}};
}
const reason=result=>result.receipt?.error??result.reason??'';
function noMutation(h){assert.equal(h.calls.imports.length,0);assert.equal(h.calls.saves.length,0);}

test('selecting build metadata gives a precise input error before any read, intent or import',async()=>{
  const h=harness({selected:'D:\\build-receipt.json'}),result=await h.ext.intakeSource();
  assert.match(reason(result),/build-receipt.json 是构建回执/);assert.equal(h.calls.reads.length,0);noMutation(h);
  assert.equal(result.receipt.intent_write_attempted,false);assert.equal(result.receipt.import_attempted,false);
  assert.doesNotMatch(h.calls.messages[0][0],/已有 intent/);assert.match(h.calls.messages[0][0],/尚未尝试/);
});

test('an undefined official file response is distinguished from size and does not claim an existing intent',async()=>{
  const h=harness();h.files.delete(requestPath);const result=await h.ext.intakeSource();
  assert.match(reason(result),/请求读取：官方接口未返回文件/);assert.doesNotMatch(reason(result),/大小超限/);
  assert.equal(result.receipt.request_path,requestPath);assert.equal(result.receipt.state,'blocked');noMutation(h);
  assert.equal(result.receipt.intent_write_attempted,false);assert.equal(result.receipt.import_attempted,false);
  assert.doesNotMatch(h.calls.messages[0][0],/已有 intent/);
});

test('public project resolver selects the first canonical lexical D root and enforces the full derived path budget',()=>{
  const {ext}=harness();assert.equal(ext.resolveBackgroundRoot(['C:\\projects',projectDirectory,'D:\\second']),backgroundRoot);
  const atLimit='D:\\'+'p'.repeat(126);assert.equal(atLimit.length,129);
  assert.equal(ext.resolveBackgroundRoot([atLimit]).length,143);
  assert.throws(()=>ext.resolveBackgroundRoot([atLimit+'p','D:\\second']));
  for(const roots of [[],{},['C:\\projects'],['D:\\p\\..\\escape'],['D:\\p\\'],['D:\\CON']])assert.throws(()=>ext.resolveBackgroundRoot(roots));
});

for(const options of [{projectRoots:[]},{projectRoots:{}},{projectRoots:['C:\\projects']},{projectQueryError:true},
  {projectRoots:['D:\\'+'p'.repeat(127),'D:\\second']},{missingMethod:'getProjectsPaths'}])
  test('unsupported project root never accesses the old slot or imports '+JSON.stringify(options),async()=>{
    const h=harness({background:true,...options});h.poll();await until(()=>h.intervals.size===0);
    noMutation(h);assert.equal(h.calls.exists.length,0);assert.equal(h.calls.reads.length,0);assert.equal(h.calls.messages.length,0);
  });

test('background queries the official project root once and only touches its derived slot',async()=>{
  const h=harness({background:true});h.poll();await until(()=>h.files.has(statusPath));await tick();
  h.poll();await tick();assert.equal(h.calls.projectQueries.length,1);
  const state=JSON.parse(await h.files.get(statusPath).text());assert.equal(state.slot_root,backgroundRoot);assert.equal(state.extension_version,'0.4.2');
  for(const value of [...h.calls.exists,...h.calls.reads,...h.calls.saves])assert.ok(value===backgroundRoot||value.startsWith(backgroundRoot+'\\'),value);
  assert.throws(()=>h.ext.parseBackgroundJob(JSON.stringify({...jobFor(h),kind:'eda-source-intake-job'}),backgroundRoot));
  assert.throws(()=>h.ext.parseBackgroundJob(JSON.stringify(jobFor(h)),'D:\\other\\.ai-intake-v2'));
  h.ext.deactivate();
});

test('project-root query timeout is bounded and its late return never touches files or restores dispatch',async()=>{
  const h=harness({background:true,holdProjectQuery:true});h.poll();await until(()=>h.calls.projectQueries.length===1);
  h.expire();await until(()=>h.intervals.size===0);h.releaseProjectQuery();await tick();await tick();
  h.ext.startBackgroundWorker();assert.equal(h.intervals.size,0);assert.equal(h.calls.exists.length,0);assert.equal(h.calls.reads.length,0);noMutation(h);
});

test('deactivation during the public root query prevents filesystem dispatch after a late return',async()=>{
  const h=harness({background:true,holdProjectQuery:true});h.poll();await until(()=>h.calls.projectQueries.length===1);
  h.ext.deactivate();h.ext.startBackgroundWorker();assert.equal(h.intervals.size,0);
  h.releaseProjectQuery();await tick();await tick();
  assert.equal(h.intervals.size,0);assert.equal(h.calls.exists.length,0);assert.equal(h.calls.reads.length,0);noMutation(h);
  h.ext.startBackgroundWorker();assert.equal(h.intervals.size,1);h.poll();await until(()=>h.calls.projectQueries.length===2);
  h.releaseProjectQuery();await until(()=>h.files.has(statusPath));h.ext.deactivate();
});

test('actual generated IIFE exposes the manifest menu function and no Node execution primitive',async()=>{
  const h=harness();assert.equal(typeof h.ext.intakeSource,'function');assert.equal(h.context.require,undefined);
  assert.doesNotMatch(bundle,/\brequire\s*\(|\bprocess\.|node:|\bBuffer\b|\beval\s*\(|\bFunction\s*\(/u);
  assert.doesNotMatch(bundle,/[A-Z]:\\(?:Users|eda agent)\\/iu);
  const manifest=JSON.parse(await readFile(new URL('../eext-intake/extension.json',import.meta.url),'utf8'));
  assert.equal(manifest.entry,'./dist/index');assert.equal(manifest.headerMenus.home[0].menuItems[0].registerFn,'intakeSource');
  assert.equal(typeof h.ext.startBackgroundWorker,'function');
  assert.ok(manifest.headerMenus.home[0].menuItems.some(item=>item.registerFn==='startBackgroundWorker'));
  const schematicItems=manifest.headerMenus.schematic?.flatMap(menu=>menu.menuItems??[])??[];
  assert.equal(schematicItems.filter(item=>item.registerFn==='readbackSource').length,1);
  assert.equal(typeof h.ext[schematicItems.find(item=>item.registerFn==='readbackSource').registerFn],'function');
  assert.equal(manifest.headerMenus.home.flatMap(menu=>menu.menuItems??[]).some(item=>item.registerFn==='readbackSource'),false);
  assert.equal(manifest.headerMenus.sch,undefined,'use the supported schematic route once, not a duplicate deprecated alias');
  assert.equal(manifest.engines.eda,'~3.2.0');assert.equal(manifest.categories,'Project');assert.equal(manifest.images,undefined);
  assert.match(manifest.uuid,/^[a-z0-9]{32}$/u);assert.match(manifest.name,/^[a-z0-9-]{5,30}$/u);
});
test('ZIP contains exactly the manifest and matching browser bundle with deterministic metadata',async()=>{
  const script='import json,zipfile,hashlib,sys;z=zipfile.ZipFile(sys.argv[1]);print(json.dumps({"rows":[{"name":i.filename,"date":i.date_time,"sha256":hashlib.sha256(z.read(i)).hexdigest()} for i in z.infolist()],"manifest":json.loads(z.read("extension.json"))}))';
  const zipPath=fileURLToPath(new URL('../../../.runtime/eext-intake/eda-source-intake.eext',import.meta.url));
  const result=spawnSync('python',['-c',script,zipPath],{cwd:root,env:process.env,encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr);const packed=JSON.parse(result.stdout),rows=packed.rows;
  assert.deepEqual(rows.map(row=>row.name),['extension.json','dist/index.js']);
  assert.ok(rows.every(row=>JSON.stringify(row.date)==='[1980,1,1,0,0,0]'));assert.equal(rows[1].sha256,hash(bundle));
  assert.deepEqual(packed.manifest,JSON.parse(await readFile(new URL('../eext-intake/extension.json',import.meta.url),'utf8')));
  assert.equal(packed.manifest.version,'0.4.2');
  assert.equal(packed.manifest.headerMenus.schematic.flatMap(menu=>menu.menuItems??[]).filter(item=>item.registerFn==='readbackSource').length,1);
  const receipt=JSON.parse(await readFile(new URL('../../../.runtime/eext-intake/build-receipt.json',import.meta.url),'utf8'));
  assert.equal(receipt.package_sha256,hash(await readFile(zipPath)));assert.equal(receipt.engineering_verified,false);
});
test('happy path writes and reads intent before one fixed official offline import, then candidate receipt',async()=>{
  const h=harness(),result=await h.ext.intakeSource();
  assert.equal(result.receipt.state,'api-returned-files-observed-candidate');assert.equal(result.receipt_saved,true);
  assert.deepEqual(h.calls.dialogs,[['.json',false]]);assert.equal(h.calls.imports.length,1);
  const args=h.calls.imports[0];assert.equal(args[0].name,'source.epro2');assert.equal(args[1],'EasyEDA Pro');assert.equal(args[2],undefined);
  assert.equal(args[0].type,'application/octet-stream');assert.deepEqual(new Uint8Array(await args[0].arrayBuffer()),source);
  assert.deepEqual(JSON.parse(JSON.stringify(args[3])),{operation:'Offline Client Local Path',folderPath:output,fileFormat:'eprj3'});
  assert.deepEqual(h.calls.saves,[intentPath,receiptPath]);assert.equal(h.calls.reads.filter(path=>path===input).length,3);
  const intent=JSON.parse(await h.files.get(intentPath).text()),receipt=JSON.parse(await h.files.get(receiptPath).text());
  assert.equal(intent.state,'import-may-run-outcome-unknown');assert.equal(receipt.engineering_verified,false);
  assert.equal(receipt.canonical_path_verification,'unsupported');assert.equal(receipt.atomic_exclusive_create,false);
  assert.equal(receipt.revision_authority,'unknown');assert.equal(h.timers.size,0);
});
for(const path of ['C:\\run','d:\\run','D:\\a\\..\\b','D:\\a\\.\\b','D:\\a\\','D:\\a:stream','D:\\CON.txt','D:\\x.','D:\\x ','D:\\a/b','\\\\server\\share','D:\\a\u0000b'])
  test('lexical path rejects '+JSON.stringify(path),()=>assert.throws(()=>harness().ext.lexicalDPath(path)));
for(const [label,text] of [
  ['decoded duplicate key',JSON.stringify(request).replace('"schema_version":1','"schema_version":1,"schema_\\u0076ersion":1')],
  ['nested request',JSON.stringify({...request,extra:{}})],['unknown field',JSON.stringify({...request,extra:1})],
  ['BOM','\ufeff'+JSON.stringify(request)],['trailing material',JSON.stringify(request)+'true'],
  ['missing key',JSON.stringify({...request,archive_bytes:undefined})],['unsafe size',JSON.stringify({...request,archive_bytes:2**53})],
  ['unbounded archive',JSON.stringify({...request,archive_bytes:1048577})],['malformed string',JSON.stringify(request).replace('offline-source-intake','bad\nstring')],
])test('strict request rejects '+label,()=>assert.throws(()=>harness().ext.parseIntakeRequest(text)));
test('valid strict request parses and is frozen',()=>{const value=harness().ext.parseIntakeRequest(JSON.stringify(request));assert.equal(value.run_root,runRoot);assert.equal(Object.isFrozen(value),true);});
for(const options of [{client:false},{offline:false},{missingMethod:'saveFileToFileSystem'},{dialogError:true},{cancel:true},{selected:'C:\\request.json'},{selected:runRoot+'\\wrong.json'}])
  test('environment/capability/dialog failure or cancellation fails closed '+JSON.stringify(options),async()=>{
    const h=harness(options),result=await h.ext.intakeSource();assert.notEqual(result.receipt?.state,'api-returned-files-observed-candidate');noMutation(h);
  });
test('source hash mismatch before intent performs no write/import',async()=>{
  const h=harness({request:{archive_sha256:'0'.repeat(64)}}),result=await h.ext.intakeSource();assert.match(reason(result),/来源实际摘要/);noMutation(h);
  assert.equal(result.receipt.source_observations[0].actual_bytes,source.length);
  assert.equal(result.receipt.source_observations[0].actual_sha256,hash(source));
  assert.notEqual(result.receipt.source_observations[0].actual_sha256,result.receipt.archive_sha256);
});

test('source length mismatch before intent reports measured length without inventing a digest',async()=>{
  const h=harness({request:{archive_bytes:source.length+1}}),result=await h.ext.intakeSource();
  assert.match(reason(result),/来源实际字节长度/);noMutation(h);assert.equal(result.receipt.state,'blocked');
  assert.equal(result.receipt.intent_write_attempted,false);assert.equal(result.receipt.import_attempted,false);
  assert.equal(result.receipt.source_observations[0].actual_bytes,source.length);
  assert.equal(result.receipt.source_observations[0].actual_sha256,null);
});

for(const sourceName of [input,'other-name.bin',undefined,null,123,'x'.repeat(2048)])
  test('verified source bytes import with a normalized carrier despite API name '+String(sourceName).slice(0,80),async()=>{
    const h=harness({sourceName}),result=await h.ext.intakeSource();
    assert.equal(result.receipt.state,'api-returned-files-observed-candidate');assert.equal(h.calls.imports.length,1);
    const imported=h.calls.imports[0][0];assert.equal(imported.name,'source.epro2');assert.equal(imported.type,'application/octet-stream');
    assert.notEqual(imported,h.files.get(input));assert.deepEqual(new Uint8Array(await imported.arrayBuffer()),source);
    assert.equal(h.calls.reads.filter(path=>path===input).length,3);assert.equal(result.receipt.source_observations.length,3);
    for(const observation of result.receipt.source_observations){
      assert.equal(observation.api_file_name,typeof sourceName==='string'?sourceName.slice(0,1024):null);
      assert.equal(observation.api_file_name_truncated,typeof sourceName==='string'&&sourceName.length>1024);
      assert.equal(observation.actual_bytes,source.length);assert.equal(observation.actual_sha256,hash(source));
    }
  });

test('manual route hashes unchanged bytes correctly even when the sandbox exposes no crypto object',async()=>{
  const h=harness({noCrypto:true}),result=await h.ext.intakeSource();
  assert.equal(result.receipt.state,'api-returned-files-observed-candidate');assert.equal(result.receipt.archive_sha256,hash(source));
  assert.equal(result.receipt.request_sha256,hash(new Uint8Array(await h.files.get(requestPath).arrayBuffer())));
  assert.equal(hash(new Uint8Array(await h.files.get(input).arrayBuffer())),hash(source));assert.equal(h.calls.imports.length,1);
});

test('pinned browser SHA adapter matches Node oracle across binary blocks and the 1 MiB source boundary without crypto.subtle',async()=>{
  for(const size of [22,55,56,63,64,65,127,128,129,1048576]){
    const bytes=Uint8Array.from({length:size},(_,index)=>(index*131+index%7)%256),before=Uint8Array.from(bytes);
    const h=harness({source:bytes}),result=await h.ext.intakeSource();
    assert.equal(h.context.crypto.subtle,undefined);assert.equal(result.receipt.state,'api-returned-files-observed-candidate','size='+size);
    assert.equal(result.receipt.archive_sha256,hash(bytes));assert.deepEqual(bytes,before);
    assert.equal(hash(new Uint8Array(await h.files.get(input).arrayBuffer())),hash(bytes));
  }
});
test('nonempty output performs no write/import',async()=>{
  const h=harness();h.files.set(output+'\\old.eprj3',new File(['old'],'old.eprj3'));
  const result=await h.ext.intakeSource();assert.match(reason(result),/不是空目录/);noMutation(h);
});
test('old intent blocks even when a different run_id is selected',async()=>{
  const h=harness({request:{run_id:'00000000-0000-4000-8000-000000000002'}});
  h.files.set(intentPath,new File(['intent'],'intent.json'));const result=await h.ext.intakeSource();assert.match(reason(result),/已有 intent/);noMutation(h);
});
test('successful run cannot be repeated against the same receipts directory',async()=>{
  const h=harness();await h.ext.intakeSource();const second=await h.ext.intakeSource();assert.match(reason(second),/已有 intent/);assert.equal(h.calls.imports.length,1);
});
for(const options of [{denySave:intentPath},{badReadback:intentPath},{changedSourceAt:2}])
  test('intent failure or pre-import source change never imports '+JSON.stringify(options),async()=>{
    const h=harness(options),result=await h.ext.intakeSource();assert.equal(result.receipt.state,'unknown');assert.equal(h.calls.imports.length,0);
    assert.equal(h.calls.saves.filter(path=>path===intentPath).length,1);assert.equal(h.calls.saves.filter(path=>path===receiptPath).length,1);
  });
for(const options of [{denySave:receiptPath},{badReadback:receiptPath},{oldReceiptAtImport:true}])
  test('receipt failure never retries its write or import '+JSON.stringify(options),async()=>{
    const h=harness(options),result=await h.ext.intakeSource();assert.equal(result.receipt.state,'unknown');assert.equal(result.receipt_saved,false);
    assert.equal(h.calls.imports.length,1);assert.equal(h.calls.saves.filter(path=>path===receiptPath).length,options.oldReceiptAtImport?0:1);
    assert.ok(h.files.has(intentPath));if(options.oldReceiptAtImport)assert.equal(await h.files.get(receiptPath).text(),'old receipt');
  });
for(const options of [{importThrows:true},{manifestOnly:true},{importResult:{itemType:'Project',uuid:'short'}},{changedSourceAt:3}])
  test('post-intent failure remains unknown '+JSON.stringify(options),async()=>{
    const h=harness(options),result=await h.ext.intakeSource();assert.equal(result.receipt.state,'unknown');assert.equal(h.calls.imports.length,1);assert.ok(h.files.has(intentPath));
  });
test('versioned offline project fields and extra metadata are preserved without establishing authority',async()=>{
  const imported={itemType:'Project',uuid:'b'.repeat(64),friendlyName:' 原始名称 ',teamUuid:'owner-A',extra:{modelConfidence:1}};
  const h=harness({importResult:imported}),result=await h.ext.intakeSource();
  assert.equal(result.receipt.state,'api-returned-files-observed-candidate');
  assert.deepEqual(JSON.parse(JSON.stringify(result.receipt.api_result)),imported);assert.equal(result.receipt.engineering_verified,false);
  assert.equal(result.receipt.revision_authority,'unknown');
});
for(const patch of [{uuid:123},{uuid:''},{uuid:'opaque-not-offline-path-sha256'},{uuid:'\nunsafe'},{uuid:'a'.repeat(1025)},{teamUuid:[]},{friendlyName:12},{folderUuid:'unexpected-folder'},{folderUuid:13},{itemType:'CBB Project'}])
  test('malformed public project result fails closed '+JSON.stringify(patch),async()=>{
    const h=harness({importResult:{itemType:'Project',uuid:'a'.repeat(64),friendlyName:'source',teamUuid:'',...patch}});
    const result=await h.ext.intakeSource();assert.equal(result.receipt.state,'unknown');assert.equal(h.calls.imports.length,1);
  });
test('concurrent menu action is blocked while official import is unresolved',async()=>{
  const h=harness({pendingImport:true}),pending=h.ext.intakeSource();
  while(!h.calls.imports.length)await tick();const concurrent=await h.ext.intakeSource();assert.equal(concurrent.state,'blocked');assert.equal(h.calls.dialogs.length,1);
  h.release();assert.equal((await pending).receipt.state,'api-returned-files-observed-candidate');assert.equal(h.calls.imports.length,1);
});
test('actual timeout path latches unknown; late API return cannot continue or retry import',async()=>{
  const h=harness({pendingImport:true}),pending=h.ext.intakeSource();while(!h.calls.imports.length)await tick();
  h.expire();const result=await pending;assert.equal(result.receipt.state,'unknown');assert.equal(result.receipt_saved,false);assert.match(reason(result),/超时/);
  const again=await h.ext.intakeSource();assert.equal(again.state,'blocked');assert.match(again.reason,/结果未知/);
  h.release();await tick();assert.equal(h.calls.imports.length,1);assert.deepEqual(h.calls.saves,[intentPath]);assert.equal(h.files.has(receiptPath),false);
});
test('exhausted total deadline blocks the next operation and latches unknown before import',async()=>{
  const h=harness({advanceAtIntent:true}),result=await h.ext.intakeSource();assert.equal(result.receipt.state,'unknown');assert.match(reason(result),/超时/);
  assert.equal(h.calls.imports.length,0);assert.equal((await h.ext.intakeSource()).state,'blocked');
});
for(const listing of [null,{},[{name:'outside',isDirectory:false,fullPath:'D:\\other\\outside'}],
  [{name:'a',isDirectory:false,fullPath:output+'\\a'},{name:'a',isDirectory:false,fullPath:output+'\\a'}],
  [{name:'a',isDirectory:false,fullPath:output+'\\a',subFiles:[]}]])
  test('listing rejects invalid shape, path escape or duplicated paths '+JSON.stringify(listing),()=>assert.throws(()=>harness().ext.checkedListing(listing,output)));

function jobFor(h,patch={}){return {schema_version:1,kind:'eda-source-intake-job-v2',job_id:runId,
  request_path:h.paths.requestPath,exact_request_sha256:hash(new TextEncoder().encode(JSON.stringify({...request,run_root:h.paths.runRoot}))),...patch};}
async function postJob(h,patch={}){
  const actual=await h.files.get(h.paths.requestPath).arrayBuffer();
  const job=jobFor(h,{exact_request_sha256:hash(new Uint8Array(actual)),...patch});
  h.files.set(jobPath,new File([JSON.stringify(job)],'job.json'));return job;
}

test('flat background envelope is frozen and accepts only the exact fixed job path',()=>{
  const h=harness({background:true}),job=jobFor(h),parsed=h.ext.parseBackgroundJob(JSON.stringify(job),backgroundRoot);
  assert.equal(Object.isFrozen(parsed),true);assert.deepEqual(JSON.parse(JSON.stringify(parsed)),job);
  const cases=[{request_path:requestPath},{request_path:backgroundRoot+'\\JOBS\\'+runId+'\\intake-request.json'},
    {request_path:backgroundRoot+'\\jobs\\'+runId+'\\..\\intake-request.json'},
    {request_path:backgroundRoot+'\\jobs\\'+runId+'\\other.json'},
    {request_path:backgroundRoot+'-other\\jobs\\'+runId+'\\intake-request.json'},
    {job_id:'00000000-0000-1000-8000-000000000001'}, {job_id:runId+'\n'}, {exact_request_sha256:'A'.repeat(64)},
    {source:'D:\\other.epro2'},{code:'ignored'},{method:'importProject'},{output:'D:\\other'},{uuid:'anything'},
    {schema_version:true}];
  for(const patch of cases)assert.throws(()=>h.ext.parseBackgroundJob(JSON.stringify({...job,...patch}),backgroundRoot),JSON.stringify(patch));
  for(const text of ['\ufeff'+JSON.stringify(job),JSON.stringify(job).replace('"job_id"','"job_id":"'+runId+'","job_\\u0069d"'),
    JSON.stringify({...job,extra:{nested:1}}),JSON.stringify({...job,request_path:undefined}),JSON.stringify(job)+'true'])
    assert.throws(()=>h.ext.parseBackgroundJob(text,backgroundRoot));
});

test('background direct core pins exact raw request bytes and run identity before writing intent without any dialog',async()=>{
  const h=harness({background:true});delete h.api.sys_FileSystem.openReadFilePathDialog;delete h.api.sys_Dialog;
  const requestBytes=new Uint8Array(await h.files.get(h.paths.requestPath).arrayBuffer());
  const result=await h.ext.intakeSourceAtPath(h.paths.requestPath,hash(requestBytes),runId);
  assert.equal(result.receipt.state,'api-returned-files-observed-candidate');assert.equal(h.calls.imports.length,1);
  assert.equal(h.calls.dialogs.length,0);assert.equal(h.calls.messages.length,0);
});

for(const patch of [{expectedSha:'0'.repeat(64)},{id:'00000000-0000-4000-8000-000000000002'},
  {path:requestPath},{request:{run_id:'00000000-0000-4000-8000-000000000002'}},{request:{run_root:runRoot}}])
  test('background direct core rejects request byte/id/root/path mismatch '+JSON.stringify(patch),async()=>{
    const h=harness({background:true,...(patch.request?{request:patch.request}:{})});
    const raw=new Uint8Array(await h.files.get(h.paths.requestPath).arrayBuffer());
    const result=await h.ext.intakeSourceAtPath(patch.path??h.paths.requestPath,patch.expectedSha??hash(raw),patch.id??runId);
    assert.equal(result.receipt.state,'blocked');noMutation(h);assert.deepEqual(h.calls.dialogs,[]);assert.deepEqual(h.calls.messages,[]);
  });

test('worker auto activation and lifecycle activation are idempotent, ready status never consumes an absent job',async()=>{
  const h=harness({background:true});assert.equal(h.intervals.size,1);assert.equal(h.calls.intervals[0].ms,1000);
  h.ext.activate();h.ext.startBackgroundWorker();assert.equal(h.calls.intervals.length,1);
  h.poll();await until(()=>h.files.has(statusPath));await tick();
  const status=JSON.parse(await h.files.get(statusPath).text());assert.equal(status.state,'ready');
  assert.match(status.worker_session_id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  assert.equal(Number.isNaN(Date.parse(status.started_at)),false);assert.equal(Number.isNaN(Date.parse(status.observed_at)),false);
  assert.equal(status.producer_authentication,false);assert.equal(status.exclusive_claim,'unsupported');
  assert.equal(h.calls.imports.length,0);assert.equal(h.files.has(resultPath),false);
  const writes=h.calls.saves.length;h.poll();await tick();assert.equal(h.calls.saves.length,writes);
  h.ext.deactivate();assert.equal(h.intervals.size,0);assert.equal(h.calls.imports.length,0);
  h.ext.activate();assert.equal(h.intervals.size,1);h.ext.deactivate();
});

test('missing official timer support leaves manual harness unchanged',async()=>{
  const h=harness();h.ext.activate();h.ext.startBackgroundWorker();assert.equal(h.calls.intervals.length,0);assert.equal(h.calls.saves.length,0);
  const result=await h.ext.intakeSource();assert.equal(result.receipt.state,'api-returned-files-observed-candidate');
});

test('idle ready heartbeat refreshes at most once per 30 monotonic seconds using the existing tick lock',async()=>{
  const h=harness({background:true});h.poll();await until(()=>h.files.has(statusPath));await tick();
  const first=JSON.parse(await h.files.get(statusPath).text());
  h.advance(29999);h.poll();await tick();assert.equal(h.calls.saves.filter(path=>path===statusPath).length,1);
  h.advance(1);h.poll();h.poll();await until(()=>h.calls.saves.filter(path=>path===statusPath).length===2);await tick();
  const refreshed=JSON.parse(await h.files.get(statusPath).text());assert.equal(refreshed.state,'ready');
  assert.equal(refreshed.worker_session_id,first.worker_session_id);assert.equal(refreshed.started_at,first.started_at);
  assert.equal(refreshed.producer_authentication,false);assert.equal(refreshed.exclusive_claim,'unsupported');
  h.poll();await tick();assert.equal(h.calls.saves.filter(path=>path===statusPath).length,2);
  assert.equal(h.calls.intervals.length,1);assert.equal(h.calls.imports.length,0);h.ext.deactivate();
});

test('official timer registration rejection never starts a fake ready worker or writes data',()=>{
  const h=harness({background:true,timerDenied:true});assert.equal(h.intervals.size,0);noMutation(h);
  assert.equal(h.calls.reads.length,0);assert.equal(h.calls.cleared.length,1);
});

test('missing sandbox randomUUID leaves the optional background worker inactive without throwing at module load',()=>{
  const h=harness({background:true,noCrypto:true});h.ext.activate();assert.equal(h.intervals.size,0);noMutation(h);assert.equal(h.calls.reads.length,0);
});

test('explicit no-popup worker start can recover a pre-job permission rejection but never reset an observed job lock',async()=>{
  const h=harness({background:true});const original=h.api.sys_FileSystem.existsPathInFileSystem;
  h.api.sys_FileSystem.existsPathInFileSystem=async()=>{throw Error('permission denied');};h.poll();await until(()=>h.intervals.size===0);
  h.api.sys_FileSystem.existsPathInFileSystem=original;h.ext.startBackgroundWorker();h.ext.startBackgroundWorker();
  assert.equal(h.intervals.size,1);assert.equal(h.calls.dialogs.length,0);assert.equal(h.calls.messages.length,0);
  h.poll();await until(()=>h.files.has(statusPath));await tick();await postJob(h);h.poll();await until(()=>h.intervals.size===0);
  assert.equal(h.calls.imports.length,1);h.ext.startBackgroundWorker();assert.equal(h.intervals.size,0);
});

test('worker consumes exactly one job, pins original bytes and writes independently read-back result without popup',async()=>{
  const h=harness({background:true});assert.equal(h.context.crypto.subtle,undefined);h.poll();await until(()=>h.files.has(statusPath));await tick();
  assert.equal(JSON.parse(await h.files.get(statusPath).text()).state,'ready');
  const job=await postJob(h),jobBytes=new Uint8Array(await h.files.get(jobPath).arrayBuffer());
  h.poll();await until(()=>h.intervals.size===0);
  const result=JSON.parse(await h.files.get(resultPath).text());
  assert.equal(result.job_id,runId);assert.equal(result.job_sha256,hash(jobBytes));assert.equal(result.exact_request_sha256,job.exact_request_sha256);
  assert.equal(result.core_result.receipt.state,'api-returned-files-observed-candidate');assert.equal(result.engineering_verified,false);
  assert.equal(h.calls.imports.length,1);assert.equal(h.calls.saves.filter(path=>path===resultPath).length,1);
  assert.equal(h.calls.reads.filter(path=>path===resultPath).length,1);assert.equal(h.calls.dialogs.length,0);assert.equal(h.calls.messages.length,0);
  assert.equal(JSON.parse(await h.files.get(statusPath).text()).state,'result-saved');
  assert.equal(result.worker_session_id,JSON.parse(await h.files.get(statusPath).text()).worker_session_id);
  h.ext.activate();assert.equal(h.intervals.size,0);
});

test('an old result blocks all slot consumption and cannot be overwritten',async()=>{
  const h=harness({background:true});await postJob(h);h.files.set(resultPath,new File(['old result'],'result.json'));
  h.poll();await until(()=>h.intervals.size===0);assert.equal(h.calls.reads.includes(jobPath),false);noMutation(h);
  assert.equal(await h.files.get(resultPath).text(),'old result');h.ext.activate();assert.equal(h.intervals.size,0);
});

test('malformed observed job is never retried even when its slot bytes are replaced',async()=>{
  const h=harness({background:true});h.files.set(jobPath,new File(['\ufeff{}'],'job.json'));
  h.poll();await until(()=>h.intervals.size===0);assert.equal(h.calls.imports.length,0);
  await until(()=>h.files.has(statusPath));await tick();
  const diagnostic=JSON.parse(await h.files.get(statusPath).text());assert.equal(diagnostic.state,'failed-or-unknown');
  assert.equal(diagnostic.job_id,null);assert.equal(diagnostic.job_sha256,hash(new TextEncoder().encode('\ufeff{}')));
  assert.match(diagnostic.error,/BOM/);assert.equal(diagnostic.engineering_verified,false);
  await postJob(h);h.ext.activate();assert.equal(h.intervals.size,0);assert.equal(h.calls.reads.filter(path=>path===jobPath).length,1);
});

test('reentrant ticks and manual intake share one unresolved import lock',async()=>{
  const h=harness({background:true,pendingImport:true});await postJob(h);
  h.poll();h.poll();await until(()=>h.calls.imports.length===1);h.poll();
  const manual=await h.ext.intakeSource();assert.equal(manual.state,'blocked');assert.equal(h.calls.dialogs.length,0);
  h.release();await until(()=>h.intervals.size===0);assert.equal(h.calls.imports.length,1);
});

test('background import timeout stops polling; late API return does not write a result or perform another import',async()=>{
  const h=harness({background:true,pendingImport:true});await postJob(h);h.poll();await until(()=>h.calls.imports.length===1);
  h.expire();await until(()=>h.intervals.size===0);assert.equal(h.files.has(resultPath),false);
  h.ext.activate();assert.equal(h.intervals.size,0);h.release();await tick();
  assert.equal(h.calls.imports.length,1);assert.equal(h.files.has(resultPath),false);assert.equal(h.calls.messages.length,0);
  assert.equal(h.files.has(h.paths.intentPath),true);assert.equal(h.files.has(h.paths.receiptPath),false);
});

test('result save failure retains the import result and intent, never repeats the import or result write',async()=>{
  const h=harness({background:true,denySave:resultPath});await postJob(h);h.poll();await until(()=>h.intervals.size===0);
  await until(()=>h.calls.saves.filter(path=>path===statusPath).length===2);await tick();
  assert.equal(h.calls.imports.length,1);assert.equal(h.calls.saves.filter(path=>path===resultPath).length,1);
  assert.equal(h.files.has(h.paths.receiptPath),true);assert.equal(h.files.has(resultPath),false);
  h.ext.activate();assert.equal(h.intervals.size,0);assert.equal(h.calls.messages.length,0);
  const diagnostic=JSON.parse(await h.files.get(statusPath).text());assert.equal(diagnostic.state,'failed-or-unknown');
  assert.equal(diagnostic.job_id,runId);assert.match(diagnostic.job_sha256,/^[a-f0-9]{64}$/u);
  assert.equal(diagnostic.outcome_unknown,true);assert.match(diagnostic.error,/写入未返回/);
  assert.equal((await h.ext.intakeSource()).state,'blocked');
});

test('a changed job after its bytes were pinned is rejected before any source import',async()=>{
  const h=harness({background:true,replaceJobAtBusy:true});await postJob(h);h.poll();await until(()=>h.intervals.size===0);
  assert.equal(h.calls.imports.length,0);assert.equal(h.files.has(h.paths.intentPath),false);assert.equal(h.files.has(resultPath),false);
});

test('old result appearing while import runs is retained, never overwritten and never causes another import',async()=>{
  const h=harness({background:true,oldSlotResultAtImport:true});await postJob(h);h.poll();await until(()=>h.intervals.size===0);
  assert.equal(h.calls.imports.length,1);assert.equal(await h.files.get(resultPath).text(),'other result');
  assert.equal(h.calls.saves.includes(resultPath),false);h.ext.activate();assert.equal(h.intervals.size,0);
});

test('a non-timeout unknown core receipt is preserved as unknown and stops both worker and direct intake',async()=>{
  const h=harness({background:true,importThrows:true});await postJob(h);h.poll();await until(()=>h.intervals.size===0);
  const result=JSON.parse(await h.files.get(resultPath).text());assert.equal(result.core_result.receipt.state,'unknown');
  assert.equal(JSON.parse(await h.files.get(statusPath).text()).state,'unknown');
  assert.equal((await h.ext.intakeSource()).state,'blocked');h.ext.activate();assert.equal(h.intervals.size,0);
  assert.equal(h.calls.imports.length,1);assert.equal(h.calls.dialogs.length,0);assert.equal(h.calls.messages.length,0);
});

test('result readback mismatch never repeats its save or import and does not report result-saved',async()=>{
  const h=harness({background:true,badReadback:resultPath});await postJob(h);h.poll();await until(()=>h.intervals.size===0);
  assert.equal(h.calls.imports.length,1);assert.equal(h.calls.saves.filter(path=>path===resultPath).length,1);
  assert.notEqual(JSON.parse(await h.files.get(statusPath).text()).state,'result-saved');
  assert.equal(await h.files.get(resultPath).text(),'altered');h.ext.activate();assert.equal(h.intervals.size,0);
});

test('a late result write after timeout cannot become a successful worker observation or retry',async()=>{
  const h=harness({background:true,holdSave:resultPath});await postJob(h);h.poll();await until(()=>h.calls.saves.includes(resultPath));
  h.expire();await until(()=>h.intervals.size===0);h.releaseSave();await tick();
  assert.equal(h.calls.imports.length,1);assert.equal(h.calls.saves.filter(path=>path===resultPath).length,1);
  assert.equal(h.calls.reads.includes(resultPath),false);assert.notEqual(JSON.parse(await h.files.get(statusPath).text()).state,'result-saved');
  h.ext.activate();assert.equal(h.intervals.size,0);
});

test('status write failure stops worker before import; no retry or dialog',async()=>{
  const h=harness({background:true,denySave:statusPath});await postJob(h);h.poll();await until(()=>h.intervals.size===0);
  assert.equal(h.calls.imports.length,0);assert.equal(h.calls.saves.length,1);assert.equal(h.calls.messages.length,0);
});

test('deactivation while awaiting a read does not dispatch after its late return',async()=>{
  const h=harness({background:true,holdRead:jobPath});await postJob(h);h.poll();await until(()=>h.calls.reads.includes(jobPath));
  h.ext.deactivate();h.releaseRead();await tick();await tick();
  assert.equal(h.calls.imports.length,0);assert.equal(h.files.has(resultPath),false);h.ext.activate();assert.equal(h.intervals.size,0);
});

test('worker read timeout is bounded and its late return cannot dispatch',async()=>{
  const h=harness({background:true,holdRead:jobPath});await postJob(h);h.poll();await until(()=>h.calls.reads.includes(jobPath));
  h.expire();await until(()=>h.intervals.size===0);h.releaseRead();await tick();
  assert.equal(h.calls.imports.length,0);assert.equal(h.files.has(resultPath),false);assert.equal(h.calls.messages.length,0);
});

test('status write timeout remains stopped even when the save later completes',async()=>{
  const h=harness({background:true,holdSave:statusPath});await postJob(h);h.poll();await until(()=>h.calls.saves.includes(statusPath));
  h.expire();await until(()=>h.intervals.size===0);h.releaseSave();await tick();
  assert.equal(h.calls.imports.length,0);assert.equal(h.files.has(resultPath),false);h.ext.activate();assert.equal(h.intervals.size,0);
});
