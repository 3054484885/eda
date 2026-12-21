import {requireFolderPersistSnapshot} from './folder-persist-snapshot.cjs';

/** Fixed official single-device file placement. No history rewriting or source injection. */
import crypto = require('node:crypto');

export function validateLibraryImportRequest(v: any, page: {project_uuid: string; page_uuid: string}) {
  const json=JSON.stringify(v);
  if(typeof json!=='string'||Buffer.byteLength(json)>1048576)throw Error('Library import request exceeds bounded JSON limit');
  v=JSON.parse(json);
  const object = (x: any) => x !== null && typeof x === 'object' && !Array.isArray(x);
  const keys = (x: any, allowed: string[]) => object(x) && Object.keys(x).sort().join(',') === [...allowed].sort().join(',');
  const id = (x: any) => typeof x === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/.test(x);
  const text = (x: any) => typeof x === 'string' && x.trim().length > 0 && x.length <= 512 && !/[\u0000-\u001f]/u.test(x);
  if (!keys(v, ['schema_version','kind','page','context','file','expected','x','y']) || v.schema_version !== 1 ||
      v.kind !== 'owned-library-file-placement-request' || !keys(v.page, ['project_uuid','page_uuid']) ||
      !/^[a-f0-9]{64}$/.test(page.project_uuid) || !id(page.page_uuid) ||
      v.page.project_uuid !== page.project_uuid || v.page.page_uuid !== page.page_uuid ||
      !keys(v.context,['schematicName','pageName']) || !text(v.context.schematicName) || !text(v.context.pageName) ||
      !keys(v.file,['name','base64','sha256']) || !/^[A-Za-z0-9_-]{1,80}\.elibz2$/.test(v.file.name) ||
      typeof v.file.base64 !== 'string' || v.file.base64.length > 700000 || !/^[a-f0-9]{64}$/.test(v.file.sha256) ||
      !keys(v.expected,['deviceUuid','name','symbolUuid','footprintUuid','pins','properties']) ||
      !id(v.expected.deviceUuid) || !text(v.expected.name) || !id(v.expected.symbolUuid) || !id(v.expected.footprintUuid) ||
      !object(v.expected.properties) || !Object.keys(v.expected.properties).length || Object.keys(v.expected.properties).length>256 ||
      Object.entries(v.expected.properties).some(([k,value]) => !text(k) || typeof value !== 'string' || value.length > 4096 ||
        ['Device','Symbol','Footprint','Unique ID','Designator'].includes(k)) ||
      !Array.isArray(v.expected.pins) || !v.expected.pins.length || v.expected.pins.length > 512 ||
      new Set(v.expected.pins.map((p: any)=>p?.pinNumber)).size !== v.expected.pins.length ||
      v.expected.pins.some((p: any)=>!keys(p,['pinNumber','pinName','dx','dy']) || !text(p.pinNumber) ||
        typeof p.pinName !== 'string' || p.pinName.length > 512 || ![p.dx,p.dy].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=100000&&n%5===0)) ||
      ![v.x,v.y].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=100000&&n%5===0))
    throw Error('Invalid bounded library file placement request');
  for(const key of ['SymbolName','FootprintName'])if(Object.hasOwn(v.expected.properties,key)){
    let ref:any;try{ref=JSON.parse(v.expected.properties[key]);}catch{throw Error('Invalid library reference descriptor');}
    if(!keys(ref,['name','uuid','source'])||!text(ref.name)||typeof ref.source!=='string'||ref.source.length>4096||
        ref.uuid!==(key==='SymbolName'?v.expected.symbolUuid:v.expected.footprintUuid))
      throw Error('Invalid library reference descriptor');
  }
  const bytes=Buffer.from(v.file.base64,'base64');
  if (!bytes.length || bytes.length > 512*1024 || bytes.toString('base64') !== v.file.base64 ||
      !bytes.subarray(0,4).equals(Buffer.from([80,75,3,4])) || crypto.createHash('sha256').update(bytes).digest('hex') !== v.file.sha256)
    throw Error('Library file bytes/hash mismatch');
  return JSON.parse(JSON.stringify(v));
}

/** Compare independently observed API projections; never rewrite archive data. */
export function verifyLibraryImportObservation(request:any,before:any,after:any,wires:any,added:any,source:any) {
  const canonical=(v:any):string=>JSON.stringify(v !== null && typeof v === 'object' ? Array.isArray(v)
    ? v.map(x=>JSON.parse(canonical(x))) : Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,JSON.parse(canonical(v[k]))])) : v);
  const {expected,page}=request;
  if(!Array.isArray(wires.current)||!Array.isArray(wires.before)||canonical(wires.current)!==canonical(wires.before))
    throw Error('Existing wires changed during import');
  const old=JSON.parse(before.netlist),now=JSON.parse(after.netlist);
  const {components:oldParts,...oldMeta}=old,{components:nowParts,...nowMeta}=now;
  if(!oldParts||!nowParts||canonical(oldMeta)!==canonical(nowMeta)||after.after?.uuid!==page.page_uuid||
      after.after?.parentProjectUuid!==page.project_uuid||after.after?.documentType!==1||
      !Array.isArray(after.components)||after.components.length!==before.components.length+1||
      Object.keys(nowParts).length!==Object.keys(oldParts).length+1)
    throw Error('Import inventory or page mismatch');
  for(const c of before.components){const matches=after.components.filter((n:any)=>n.uniqueId===c.uniqueId);
    if(matches.length!==1||canonical(c)!==canonical(matches[0])||canonical(oldParts[c.uniqueId])!==canonical(nowParts[c.uniqueId]))
      throw Error('Existing component or network changed during import');}
  const matches=after.components.filter((c:any)=>c.primitiveId===added.primitiveId);
  if(matches.length!==1)throw Error('Imported component missing');
  const c=matches[0],n=nowParts[c.uniqueId],s=source;
  const newKeys=Object.keys(nowParts).filter(k=>!Object.hasOwn(oldParts,k));
  if(newKeys.length!==1||newKeys[0]!==c.uniqueId||Object.keys(oldParts).some(k=>
      !Object.hasOwn(nowParts,k)||canonical(oldParts[k])!==canonical(nowParts[k])))
    throw Error('Existing project-wide component or network changed during import');
  if(c.designator!==added.designator||!c.uniqueId||oldParts[c.uniqueId]||c.component?.uuid!==expected.deviceUuid||
      c.component?.name!==expected.name||c.symbol?.uuid!==expected.symbolUuid||c.footprint?.uuid!==expected.footprintUuid||
      c.x!==request.x||c.y!==request.y||c.rotation!==0||c.mirror!==false||
      s?.primitiveId!==added.primitiveId||s.designator!==added.designator||s.properties?.['Unique ID']!==c.uniqueId||
      s.x!==request.x||s.y!==request.y||s.rotation!==0||s.mirror!==false||
      s.properties.Device!==expected.deviceUuid||s.properties.Symbol!==expected.symbolUuid||s.properties.Footprint!==expected.footprintUuid||
      n?.props?.['Unique ID']!==c.uniqueId||n.props.Designator!==added.designator||n.props.Device!==expected.deviceUuid||
      n.props.Symbol!==expected.symbolUuid||n.props.Footprint!==expected.footprintUuid)
    throw Error('Imported identity or geometry mismatch');
  if(!Array.isArray(s.pins)||s.pins.length!==expected.pins.length||new Set(s.pins.map((p:any)=>p.pinNumber)).size!==s.pins.length||
      !n.pinInfoMap||Object.keys(n.pinInfoMap).length!==expected.pins.length||
      expected.pins.some((p:any)=>!s.pins.some((q:any)=>q.pinNumber===p.pinNumber&&q.pinName===p.pinName&&
        q.x===request.x+p.dx&&q.y===request.y+p.dy)||n.pinInfoMap[p.pinNumber]?.number!==p.pinNumber||
        n.pinInfoMap[p.pinNumber].name!==p.pinName||n.pinInfoMap[p.pinNumber].net!==''))
    throw Error('Imported complete pins or empty networks mismatch');
  const projections:any[]=[];
  for(const [k,v] of Object.entries(expected.properties)){
    if(k==='SymbolName'||k==='FootprintName'){
      // Official library attributes encode a reference descriptor. Source has
      // UUID properties; canvas has label+UUID; netlist FootprintName is a label.
      const ref=JSON.parse(v as string),symbol=k==='SymbolName',target=symbol?c.symbol:c.footprint;
      if(!ref||typeof ref.name!=='string'||!ref.name||ref.uuid!==(symbol?expected.symbolUuid:expected.footprintUuid)||
          typeof ref.source!=='string'||Object.keys(ref).sort().join(',')!=='name,source,uuid'||
          target?.uuid!==ref.uuid||target.name!==ref.name||
          (symbol ? n.props.Symbol!==ref.uuid : n.props.FootprintName!==ref.name))
        throw Error('Imported library reference projection mismatch: '+k);
      projections.push({attribute:k,archive_value:v,uuid:ref.uuid,canvas_name:target.name,
        source_uuid:s.properties[symbol?'Symbol':'Footprint'],netlist_value:n.props[symbol?'Symbol':'FootprintName']});
    }else if(s.properties[k]!==v||n.props[k]!==v)throw Error('Imported template property mismatch: '+k);
  }
  return {source:s,canvas:c,netlist:n,property_projections:projections,status:'import-whole-baseline-and-complete-pins-matched'};
}

export async function runOwnedLibraryImport(api: any, request: any, read: (api:any,page:any)=>Promise<any>,
  verifyObservation=verifyLibraryImportObservation, checkPersistSnapshot=requireFolderPersistSnapshot) {
  const r: any = {schema_version:1,kind:'owned-library-file-placement',status:'incomplete',mutation_state:'not-started',
    engineering_verified:false,fresh_process_verified:false,steps:[],archive_sha256:request.file.sha256};
  const canonical=(v:any):string=>JSON.stringify(v !== null && typeof v === 'object' ? Array.isArray(v)
    ? v.map(x=>JSON.parse(canonical(x))) : Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,JSON.parse(canonical(v[k]))])) : v);
  const call=async(label:string,f:()=>Promise<any>)=>{
    r.steps.push(label+'-started');let timer:ReturnType<typeof setTimeout>|undefined;
    try {const result=await Promise.race([Promise.resolve().then(f),new Promise<never>((_resolve,reject)=>{
      timer=setTimeout(()=>reject(Error(label+' timed out; pending call not cancelled; no replay')),8000);
    })]);r.steps.push(label+'-returned');return result;}finally{if(timer!==undefined)clearTimeout(timer);}
  };
  const val=(v:any)=>{if(v?.ok!==true||!v.value||typeof v.value!=='object')throw Error('Source response rejected');return v.value;};
  try {
    const expected=request.expected, page=request.page;
    r.before=await call('baseline-read',()=>read(api,page));
    const doc=r.before.after;
    if(doc?.uuid!==page.page_uuid||doc.parentProjectUuid!==page.project_uuid||doc.documentType!==1||!doc.tabId)
      throw Error('Import baseline identity mismatch');
    const pages=(r.before.project?.data??[]).flatMap((b:any)=>b.itemType==='Board'&&b.schematic?.name===request.context.schematicName
      ? (b.schematic.page??[]).filter((p:any)=>p.uuid===page.page_uuid&&p.name===request.context.pageName):[]);
    if(pages.length!==1)throw Error('Import page names do not match target');
    const identity={projectId:page.project_uuid,...request.context};
    const context=async()=>{const d=await call('context',()=>api.dmt_SelectControl.getCurrentDocumentInfo());
      if(d?.uuid!==doc.uuid||d.parentProjectUuid!==doc.parentProjectUuid||d.tabId!==doc.tabId||d.documentType!==1)throw Error('Import document changed');};
    const raw=atob(request.file.base64),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
    // The owner validates SHA256 and canonical base64 before embedding this fixed
    // JSON literal. Official command spaces do not guarantee WebCrypto globals.
    if(btoa(raw)!==request.file.base64)throw Error('Renderer library byte encoding mismatch');
    const file=new File([bytes],request.file.name);
    r.library_info=await call('library-info',()=>api.sys_FileManager.extractLibInfo(file));
    const lib=r.library_info,device=lib?.devices?.[0];
    if(!Array.isArray(lib?.devices)||lib.devices.length!==1||device.uuid!==expected.deviceUuid||device.title!==expected.name||
      device.attributes?.Symbol!==expected.symbolUuid||device.attributes?.Footprint!==expected.footprintUuid||
      !Array.isArray(lib.symbols)||!lib.symbols.some((s:any)=>s.uuid===expected.symbolUuid)||
      !Array.isArray(lib.footprints)||!lib.footprints.some((f:any)=>f.uuid===expected.footprintUuid)||
      (Array.isArray(lib.panelLibs)&&lib.panelLibs.length)||
      Object.entries(expected.properties).some(([k,v])=>device.attributes[k]!==v))
      throw Error('Archive single-device identity or template properties mismatch');
    r.old_wires=JSON.parse(JSON.stringify(await call('baseline-wires',()=>api.sch_PrimitiveWire.getAll())));
    if(!Array.isArray(r.old_wires))throw Error('Import baseline wires missing');
    r.baseline_drc=await call('baseline-drc',()=>api.sch_Drc.check(true,false,true));
    if(!Array.isArray(r.baseline_drc))throw Error('Import baseline DRC missing');
    if(typeof api.sch_SourceDocument?.getPersistState!=='function'||typeof api.sch_SourceDocument?.waitForPersistReady!=='function')throw Error('Folder persistence API unavailable');
    await context();r.mutation_state='unknown';
    r.add=await call('file-place',()=>api.sch_SourcePrimitiveComponent.addFromLibraryFile({...identity,source:file,x:request.x,y:request.y,rotation:0}));
    const added=val(r.add);
    if(typeof added.primitiveId!=='string'||!added.primitiveId||typeof added.designator!=='string'||!added.designator||
      r.before.components.some((c:any)=>c.primitiveId===added.primitiveId||c.designator===added.designator))throw Error('Import added identity missing or colliding');
    const ready=val(await call('persist-wait',()=>api.sch_SourceDocument.waitForPersistReady({projectId:page.project_uuid,timeoutMs:5000})));
    if(!Array.isArray(ready.pendingDocs)||ready.pendingDocs.length||ready.notApplicable===true)throw Error('Import persistence queue incomplete');
    r.persist_snapshot = await call('persist-state', () => api.sch_SourceDocument.getPersistState({projectId:page.project_uuid}));
    checkPersistSnapshot(val(r.persist_snapshot));
    const verify=async(after:any)=>{
      const wires=await call('verify-wires',()=>api.sch_PrimitiveWire.getAll());
      const s=val(await call('source-read',()=>api.sch_SourcePrimitiveComponent.get({...identity,designator:added.designator})));
      // Keep the actual observation even when a later comparison fails. A
      // generic rejection without these values cannot diagnose SDK projections.
      (r.verification_observations??=[]).push({source:s,wires});
      const c=after.components.find((item:any)=>item.primitiveId===added.primitiveId);
      if(c&&[c.component?.uuid,c.symbol?.uuid,c.footprint?.uuid].every(v=>typeof v==='string'&&v)){
        const mapping=[{kind:'device',source_uuid:expected.deviceUuid,target_uuid:c.component.uuid},
          {kind:'symbol',source_uuid:expected.symbolUuid,target_uuid:c.symbol.uuid},
          {kind:'footprint',source_uuid:expected.footprintUuid,target_uuid:c.footprint.uuid}];
        if(mapping.some(item=>item.source_uuid!==item.target_uuid)){
          r.identity_mapping_candidate={status:'observed-unverified',archive_sha256:request.file.sha256,
            target_project_uuid:page.project_uuid,primitive_id:added.primitiveId,mapping,
            content_equivalence_verified:false,engineering_verified:false};
          r.page_source_observation={state:'unsupported'};
          if(typeof api.sys_FileManager.getDocumentSource==='function'){
            try{
              const value=await call('import-page-source',()=>api.sys_FileManager.getDocumentSource());
              if(value===undefined)r.page_source_observation={state:'undefined'};
              else if(typeof value!=='string'||value.length>2*1024*1024)r.page_source_observation={state:'error',error:'Page source exceeds bounded string contract'};
              else r.page_source_observation={state:'value',value};
            }catch(error){r.page_source_observation={state:'error',error:error instanceof Error?error.message:String(error)};}
          }
          // Public read APIs only. Preserve unavailable/error states independently;
          // these samples diagnose access and never authorize identity substitution.
          r.library_content_observations=[];
          for(const scope of ['target-reference','target-project','source-project'])for(const item of mapping){
            const side=scope==='source-project'?'source':'target';
            const uuid=side==='target'?item.target_uuid:item.source_uuid;
            const ref=item.kind==='device'?c.component:item.kind==='symbol'?c.symbol:c.footprint;
            const libraryUuid=scope==='target-reference'?ref?.libraryUuid:page.project_uuid;
            const target=item.kind==='device'?api.lib_Device:item.kind==='symbol'?api.lib_Symbol:api.lib_Footprint;
            const method=item.kind==='device'?'get':'getDocumentSource';
            const observation:any={side,lookup_scope:scope,kind:item.kind,uuid,library_uuid:libraryUuid??null,method,state:'unsupported'};
            r.library_content_observations.push(observation);
            if(typeof target?.[method]!=='function'||typeof libraryUuid!=='string'||!libraryUuid)continue;
            try{
              const value=await call('library-content-'+scope+'-'+item.kind,()=>target[method](uuid,libraryUuid));
              if(value===undefined)observation.state='undefined';
              else{observation.state='value';observation.value=JSON.parse(JSON.stringify(value));}
            }catch(error){observation.state='error';observation.error=error instanceof Error?error.message:String(error);}
          }
          // Prefer the public whole-project export when present. Its fixed
          // EPRO2 path retains project libraries without the device export's
          // category attachment route. Unsupported hosts keep the older probe.
          const projectExport=typeof api.sys_FileManager.getProjectFileByProjectUuid==='function';
          const archiveKind=projectExport?'epro2':'elibz2';
          r.target_archive_observation={state:'unsupported',archive_kind:archiveKind};
          if(projectExport||typeof api.sys_FileManager.getDeviceFileByDeviceUuid==='function'){
            try{
              const file=await call('target-'+archiveKind+'-export',()=>projectExport
                ?api.sys_FileManager.getProjectFileByProjectUuid(page.project_uuid,'import-evidence',undefined,'epro2')
                :api.sys_FileManager.getDeviceFileByDeviceUuid(c.component.uuid,page.project_uuid,'elibz2'));
              if(file===undefined)r.target_archive_observation={state:'undefined',archive_kind:archiveKind};
              else if(!Number.isSafeInteger(file.size)||file.size<1||file.size>512*1024||typeof file.name!=='string'||!file.name.endsWith('.'+archiveKind))
                r.target_archive_observation={state:'error',archive_kind:archiveKind,error:'Target archive outside bounded contract'};
              else{
                const bytes=new Uint8Array(await call('target-device-export-bytes',()=>file.arrayBuffer()));
                if(bytes.length!==file.size)throw Error('Target archive byte length changed');
                let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
                const info=await call('target-'+archiveKind+'-export-info',()=>projectExport
                  ?api.sys_FileManager.extractProjectInfo(file):api.sys_FileManager.extractLibInfo(file));
                r.target_archive_observation={state:'value',archive_kind:archiveKind,name:file.name,size:file.size,base64:btoa(binary),
                  ...(projectExport?{project_info:info}:{library_info:info})};
              }
            }catch(error){r.target_archive_observation={state:'error',archive_kind:archiveKind,error:error instanceof Error?error.message:String(error)};}
          }
          throw Error('Library identities remapped; observed mapping is not content equivalence evidence');
        }
      }
      return verifyObservation(request,r.before,after,{before:r.old_wires,current:wires},added,s);
    };
    r.immediate=await call('immediate-read',()=>read(api,page));r.immediate_check=await verify(r.immediate);
    await context();r.saved=await call('save',()=>api.sch_Document.save());if(r.saved!==true)throw Error('Save must return true');
    await context();r.closed=await call('close',()=>api.dmt_EditorControl.closeDocument(doc.tabId));if(r.closed!==true)throw Error('Close must return true');
    r.reopened=await call('reopen',()=>read(api,page));r.reopened_check=await verify(r.reopened);
    if(canonical(r.immediate_check)!==canonical(r.reopened_check))throw Error('Import identity changed after reopen');
    r.drc=await call('drc-details',()=>api.sch_Drc.check(true,false,true));r.drc_passed=await call('drc-gate',()=>api.sch_Drc.check(true,false,false));
    if(!Array.isArray(r.drc)||typeof r.drc_passed!=='boolean')throw Error('Import DRC evidence missing');
    r.mutation_state='saved-closed-reopened-import-matched';
    r.status=r.drc_passed&&r.drc.length===0?'library-import-persisted-drc-clean':'library-import-persisted-drc-findings';
  } catch(error){r.error=error instanceof Error?error.message:String(error);}
  return r;
}
