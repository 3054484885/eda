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

function harness(options={}){
  const files=new Map(),directories=new Set([runRoot,runRoot+'\\input',output,receipts]);
  const calls={imports:[],saves:[],reads:[],dialogs:[],messages:[],exists:[]};
  const timers=new Map();let timerId=0,now=0,sourceReads=0,releaseImport;
  files.set(requestPath,new File([options.requestText??JSON.stringify({...request,...options.request})],'intake-request.json'));
  files.set(input,new File([source],'source.epro2'));
  const listing=folder=>[...files.keys()].filter(path=>path.startsWith(folder+'\\')).map(path=>({name:path.split('\\').at(-1),isDirectory:false,fullPath:path}));
  const api={
    sys_Environment:{isClient:()=>options.client!==false,isOfflineMode:()=>options.offline!==false},
    sys_FileSystem:{
      openReadFilePathDialog:async(...args)=>{calls.dialogs.push(args);if(options.dialogError)throw Error('permission denied');return options.cancel?undefined:(options.selected??requestPath);},
      readFileFromFileSystem:async path=>{calls.reads.push(path);if(path===input){sourceReads++;if(options.changedSourceAt===sourceReads)return new File([new Uint8Array(80).fill(66)],'source.epro2');}return files.get(path);},
      existsPathInFileSystem:async path=>{calls.exists.push(path);return directories.has(path)||files.has(path);},
      listFilesOfFileSystem:async folder=>options.listing?.(folder,listing(folder))??listing(folder),
      saveFileToFileSystem:async(path,blob)=>{
        calls.saves.push(path);
        if(options.denySave===path)return false;
        const content=options.badReadback===path?'altered':await blob.arrayBuffer();
        files.set(path,new File([content],path.split('\\').at(-1)));
        if(options.advanceAtIntent&&path===intentPath)now=120001;
        return true;
      },
    },
    sys_FileManager:{importProjectByProjectFile:async(...args)=>{
      calls.imports.push(args);
      if(options.pendingImport)await new Promise(resolve=>{releaseImport=resolve;});
      if(options.importThrows)throw Error('official import rejected');
      if(options.oldReceiptAtImport)files.set(receiptPath,new File(['old receipt'],'old.json'));
      files.set(output+'\\source.eprj3',new File(['manifest'],'source.eprj3'));
      if(!options.manifestOnly)files.set(output+'\\source\\SHEET.esch',new File(['source'],'SHEET.esch'));
      return options.importResult??{itemType:'Project',uuid:'a'.repeat(64),friendlyName:'来源',teamUuid:''};
    }},
    sys_Dialog:{showInformationMessage:(...args)=>calls.messages.push(args)},
  };
  if(options.missingMethod)delete api.sys_FileSystem[options.missingMethod];
  const context=vm.createContext({eda:api,File,Blob,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,
    crypto:options.noCrypto?undefined:webcrypto,performance:{now:()=>now},
    setTimeout:(callback,ms)=>{const id=++timerId;timers.set(id,{callback,ms});return id;},clearTimeout:id=>timers.delete(id)});
  vm.runInContext(bundle,context,{filename:'dist/index.js'});
  return {api,files,calls,context,ext:context.edaEsbuildExportName,
    expire:()=>{assert.equal(timers.size,1);[...timers.values()][0].callback();},
    release:()=>releaseImport?.(),timers};
}
const reason=result=>result.receipt?.error??result.reason??'';
function noMutation(h){assert.equal(h.calls.imports.length,0);assert.equal(h.calls.saves.length,0);}

test('actual generated IIFE exposes the manifest menu function and no Node execution primitive',async()=>{
  const h=harness();assert.equal(typeof h.ext.intakeSource,'function');assert.equal(h.context.require,undefined);
  assert.doesNotMatch(bundle,/\brequire\s*\(|\bprocess\.|node:|\bBuffer\b|\beval\s*\(|\bFunction\s*\(/u);
  assert.doesNotMatch(bundle,/[A-Z]:\\(?:Users|eda agent)\\/iu);
  const manifest=JSON.parse(await readFile(new URL('../eext-intake/extension.json',import.meta.url),'utf8'));
  assert.equal(manifest.entry,'./dist/index');assert.equal(manifest.headerMenus.home[0].menuItems[0].registerFn,'intakeSource');
  assert.equal(manifest.engines.eda,'~3.2.0');assert.equal(manifest.categories,'Project');assert.equal(manifest.images,undefined);
  assert.match(manifest.uuid,/^[a-z0-9]{32}$/u);assert.match(manifest.name,/^[a-z0-9-]{5,30}$/u);
});
test('ZIP contains exactly the manifest and matching browser bundle with deterministic metadata',async()=>{
  const script='import json,zipfile,hashlib,sys;z=zipfile.ZipFile(sys.argv[1]);print(json.dumps([{ "name":i.filename,"date":i.date_time,"sha256":hashlib.sha256(z.read(i)).hexdigest()} for i in z.infolist()]))';
  const zipPath=fileURLToPath(new URL('../../../.runtime/eext-intake/eda-source-intake.eext',import.meta.url));
  const result=spawnSync('python',['-c',script,zipPath],{cwd:root,env:process.env,encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr);const rows=JSON.parse(result.stdout);
  assert.deepEqual(rows.map(row=>row.name),['extension.json','dist/index.js']);
  assert.ok(rows.every(row=>JSON.stringify(row.date)==='[1980,1,1,0,0,0]'));assert.equal(rows[1].sha256,hash(bundle));
  const receipt=JSON.parse(await readFile(new URL('../../../.runtime/eext-intake/build-receipt.json',import.meta.url),'utf8'));
  assert.equal(receipt.package_sha256,hash(await readFile(zipPath)));assert.equal(receipt.engineering_verified,false);
});
test('happy path writes and reads intent before one fixed official offline import, then candidate receipt',async()=>{
  const h=harness(),result=await h.ext.intakeSource();
  assert.equal(result.receipt.state,'api-returned-files-observed-candidate');assert.equal(result.receipt_saved,true);
  assert.deepEqual(h.calls.dialogs,[['.json',false]]);assert.equal(h.calls.imports.length,1);
  const args=h.calls.imports[0];assert.equal(args[0].name,'source.epro2');assert.equal(args[1],'EasyEDA Pro');assert.equal(args[2],undefined);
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
for(const options of [{client:false},{offline:false},{missingMethod:'saveFileToFileSystem'},{dialogError:true},{cancel:true},{selected:'C:\\request.json'},{selected:runRoot+'\\wrong.json'},{noCrypto:true}])
  test('environment/capability/dialog failure or cancellation fails closed '+JSON.stringify(options),async()=>{
    const h=harness(options),result=await h.ext.intakeSource();assert.notEqual(result.receipt?.state,'api-returned-files-observed-candidate');noMutation(h);
  });
test('source hash mismatch before intent performs no write/import',async()=>{
  const h=harness({request:{archive_sha256:'0'.repeat(64)}}),result=await h.ext.intakeSource();assert.match(reason(result),/来源/);noMutation(h);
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
