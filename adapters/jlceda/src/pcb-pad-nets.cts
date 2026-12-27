/** Read PCB declarations, never selection, continuity, or schematic pin mapping. */
export type PadScope = {project_uuid:string; board_uuid:string; board_title:string};
export type PadRead = Omit<PadScope,'board_title'> & {tab_id:string; components:{
  id:string; designator:string; pads:{id:string; number:string; net:string}[];
}[]};

// Both functions are also serialized into the isolated renderer. Keep them closure-free.
export function validatePcbPadNets(value:unknown, expected:PadScope):PadRead {
  const exact = (v:any, names:string) => v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).sort().join(',')===names;
  const text = (s:unknown, allowEmpty=false) => typeof s==='string' && s.length<=512 &&
    (allowEmpty || s.trim().length>0) && !/[\x00-\x1f\x7f]/u.test(s);
  const v=value as PadRead;
  if(!exact(v,'board_uuid,components,project_uuid,tab_id') || v.project_uuid!==expected.project_uuid ||
     v.board_uuid!==expected.board_uuid || !text(v.tab_id) || !Array.isArray(v.components) ||
     v.components.length<1 || v.components.length>4096) throw Error('PCB readback scope or component list invalid');
  const components=new Set<string>();
  let total=0;
  for(const c of v.components) {
    if(!exact(c,'designator,id,pads') || !text(c.id) || components.has(c.id) || !text(c.designator,true) ||
       !Array.isArray(c.pads) || c.pads.length>4096 || (total+=c.pads.length)>65536)
      throw Error('PCB component or pad count invalid');
    components.add(c.id);
    const ids=new Set<string>();
    for(const pad of c.pads) {
      if(!exact(pad,'id,net,number') || !text(pad.id) || pad.id===c.id || ids.has(pad.id) ||
         !text(pad.number,true) || !text(pad.net,true)) throw Error('PCB pad identity or declaration invalid');
      ids.add(pad.id);
    }
  }
  if(!total) throw Error('No PCB pad observations');
  return v;
}

export async function capturePcbPadNets(eda:any, expected:PadScope, validate=validatePcbPadNets):Promise<PadRead> {
  const {board_uuid,project_uuid}=expected;
  const control=eda.dmt_EditorControl;
  const tab_id=await control.openDocument(board_uuid);
  if(typeof tab_id!=='string'||!tab_id.trim()||tab_id.length>512) throw Error('PCB tab missing');
  for(let i=0;;i++) {
    const state=await control.getDocumentReadyState(tab_id);
    if(state==='ready') break;
    if(i>=23 || (state!=='loading' && state!=='notLoaded')) throw Error('PCB not ready');
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  const context=async()=>{
    const info=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    const pcb=await eda.dmt_Pcb.getCurrentPcbInfo();
    if(info?.documentType!==3 || info.uuid!==board_uuid || info.tabId!==tab_id ||
       info.parentProjectUuid!==project_uuid || pcb?.uuid!==board_uuid ||
       pcb.parentProjectUuid!==project_uuid || pcb.itemType!=='PCB') throw Error('Active PCB changed');
  };
  await context();
  const api=eda.pcb_PrimitiveComponent;
  const list=await api.getAll();
  if(!Array.isArray(list)||!list.length||list.length>4096) throw Error('PCB components missing or over limit');
  const components:PadRead['components']=[];
  const seen=new Set<string>();
  let total=0;
  for(const c of list) {
    const id=c.getState_PrimitiveId(),designator=c.getState_Designator();
    if(typeof id!=='string'||!id.trim()||id.length>512||seen.has(id)) throw Error('Invalid PCB component ID');
    seen.add(id);
    await context();
    const pins=await api.getAllPinsByPrimitiveId(id);
    if(!Array.isArray(pins)||pins.length>4096||(total+=pins.length)>65536) throw Error('PCB pads missing or over limit');
    const pads=pins.map((p:any)=>{
      if(p.getState_ParentComponentPrimitiveId()!==id) throw Error('PCB pad parent mismatch');
      return {id:p.getState_PrimitiveId(),number:p.getState_PadNumber(),net:p.getState_Net()};
    });
    components.push({id,designator,pads});
  }
  await context();
  return validate({project_uuid,board_uuid,tab_id,components},expected);
}

/** Fixed renderer sequence, serialized without module bindings. The two reads are sequential. */
export async function captureNetlistPair(eda:any,pads:PadRead,page:import('./owned-page-read.cjs').OwnedPageRequest,
    read:typeof import('./owned-page-read.cjs').readOwnedPage,netlistFile=false,instancePins=false,census=false,bindings:boolean|'units'=false,placement=false) {
  if(placement&&bindings!==true)throw Error('Placement requires bindings');
  if(bindings&&(census||netlistFile||instancePins))throw Error('Separate bindings required');
  if(census&&(netlistFile||instancePins))throw Error('Separate census required');
  if(instancePins&&netlistFile)throw Error('Separate instance and file observations required');
  if(page.project_uuid!==pads.project_uuid || !page.board_uuid || !page.schematic_uuid || !page.page_uuid ||
      !page.board_title || page.source_identity) throw Error('Paired netlists require manifest-bound context');
  const check=async()=>{
    const pcb=await eda.dmt_Pcb.getCurrentPcbInfo();
    const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if(pcb?.itemType!=='PCB'||pcb.uuid!==pads.board_uuid||pcb.parentProjectUuid!==pads.project_uuid||
       doc?.documentType!==3||doc.uuid!==pads.board_uuid||doc.parentProjectUuid!==pads.project_uuid||
       doc.tabId!==pads.tab_id) throw Error('PCB netlist context changed');
  };
  const sample=async()=>{
    let remaining=524288;
    const copy=(value:unknown,list=true)=>{
      if(list?!Array.isArray(value):!value||typeof value!=='object')throw Error('Census API observation missing');
      const json=JSON.stringify(value);
      if((remaining-=new TextEncoder().encode(json).byteLength)<0)throw Error('Census over budget');
      return JSON.parse(json);
    };
    return {project:copy(await eda.dmt_Project.getCurrentProjectInfo(),false),
      boards:copy(await eda.dmt_Board.getAllBoardsInfo()),
      pages:copy(await eda.dmt_Schematic.getAllSchematicPagesInfo()),
      pcbs:copy(await eda.dmt_Pcb.getAllPcbsInfo())};
  };
  const readRefs=async(sch:boolean)=>{
    const parts=sch?await eda.sch_PrimitiveComponent.getAll('part',false):await eda.pcb_PrimitiveComponent.getAll();
    if(!Array.isArray(parts)||!parts.length||parts.length>512)throw Error('Invalid binding inventory');
    const seen=new Set<string>();
    const field=(v:unknown)=>{
      if(typeof v!=='string'||!v.trim()||v.length>128||/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(v))
        throw Error('Invalid binding field: '+(typeof v==='string'?'length '+v.length:typeof v));
      return v;
    };
    const ref=(v:any,pcbDevice=false)=>{
      if(v===undefined)return null;
      if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Invalid binding reference');
      const {libraryUuid,uuid}=v;
      // Desktop can return a descriptor inside uuid. Keep that path distinct from a string ID.
      const nested=uuid&&typeof uuid==='object'&&!Array.isArray(uuid);
      if(nested&&(!pcbDevice||!Object.hasOwn(uuid,'uuid')))throw Error('Invalid nested binding');
      return {library_uuid:field(libraryUuid),uuid:nested?{uuid:field(uuid.uuid)}:field(uuid)};
    };
    const position=(p:any)=>{
      const x=p.getState_X(),y=p.getState_Y(),angle=p.getState_Rotation(),layer=p.getState_Layer();
      if(![x,y,angle].every(Number.isFinite)||!Number.isSafeInteger(layer)||layer<1)
        throw Error('Invalid placement getter');
      return {x,y,angle,layer};
    };
    const owners=placement&&!sch?new Map(pads.components.map(c=>[c.id,c])):undefined;
    const rows=[];
    let total=0;
    for(const c of parts){
      const primitive_id=field(c.getState_PrimitiveId());
      if(seen.has(primitive_id)||(sch?c.getState_ComponentType()!=='part':c.getState_PrimitiveType()!=='Component'))
        throw Error('Invalid or duplicate binding primitive');
      seen.add(primitive_id);
      const row={primitive_id,unique_id:field(c.getState_UniqueId()),designator:field(c.getState_Designator()),
        device:ref(c.getState_Component(),!sch),footprint:ref(c.getState_Footprint()),...(sch?{symbol:ref(c.getState_Symbol())}:{})};
      if(!owners){rows.push(row);continue;}
      const owner=owners.get(primitive_id);
      if(!owner||owner.designator!==row.designator)throw Error('Placement owner changed');
      owners.delete(primitive_id);
      const anchor=position(c);
      await check();
      const pins=await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(primitive_id);
      if(!Array.isArray(pins)||pins.length!==owner.pads.length||pins.length>4096||(total+=pins.length)>4096)
        throw Error('Invalid placement pad count');
      const expected=new Map(owner.pads.map(p=>[p.id,p]));
      const placed=Array.from(pins,p=>{
        const id=p.getState_PrimitiveId(),number=p.getState_PadNumber(),net=p.getState_Net(),pad=expected.get(id);
        if(p.getState_ParentComponentPrimitiveId()!==primitive_id||!pad||pad.number!==number||pad.net!==net)
          throw Error('Placement pad identity changed');
        expected.delete(id);
        return {id,number,net,...position(p)};
      }).sort((a,b)=>a.id<b.id?-1:1);
      rows.push({...row,placement:{...anchor,pads:placed}});
    }
    if(owners?.size)throw Error('Missing placement owner');
    return rows.sort((a,b)=>a.primitive_id<b.primitive_id?-1:1);
  };
  await check();
  const pcb=bindings?await readRefs(false):undefined;
  if(pcb)await check();
  const before=census?await sample():undefined;
  if(census)await check();
  const pcb_raw=await eda.pcb_Net.getNetlist('JLCEDA');
  await check();
  if(typeof pcb_raw!=='string'||!pcb_raw.trim()||pcb_raw.length>1048576||
      new TextEncoder().encode(pcb_raw).byteLength>1048576) throw Error('PCB netlist missing or over budget');
  if(pcb){
    if(JSON.stringify(pcb)!==JSON.stringify(await readRefs(false)))throw Error('PCB bindings changed');
    await check();
  }
  const schematic=await read(eda,page,census?{scopeControl:true,census:true}:instancePins||bindings==='units'?{scopeControl:true,instancePins:true}:netlistFile?{scopeControl:true,netlistFile:true}:{scopeControl:true});
  if(pcb){
    const checkPage=async()=>{
      const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
      if(doc?.documentType!==1||doc.uuid!==page.page_uuid||doc.parentProjectUuid!==page.project_uuid||
         !('tab_id' in schematic)||!schematic.tab_id||doc.tabId!==schematic.tab_id)throw Error('Binding page changed');
    };
    await checkPage();
    const rows=await readRefs(true);
    await checkPage();
    if(JSON.stringify(rows)!==JSON.stringify(await readRefs(true)))throw Error('Schematic bindings changed');
    await checkPage();
    return {pcb_raw,schematic,bindings:{pcb,schematic:rows}};
  }
  if(!census)return {pcb_raw,schematic};
  const after=await sample(),doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if(doc?.documentType!==1||doc.uuid!==page.page_uuid||doc.parentProjectUuid!==page.project_uuid||
     !('tab_id' in schematic)||!schematic.tab_id||doc.tabId!==schematic.tab_id)throw Error('Census schematic context changed');
  return {pcb_raw,schematic,census:{before,after}};
}

/** Test an observed host ID convention against every active declaration in one PCB.
 * Never split IDs or match by designator/number alone. */
export function comparePcbPadNets(read:PadRead, source:{
  uuid:string; doc_type:string;
  components:readonly {id:string;data?:Record<string,unknown>|null;attributes:readonly {data?:Record<string,unknown>|null}[]}[];
  pad_nets:readonly {component_id:string;local_pad_id:string;pad_number:string;net_name:string;line:number}[];
}) {
  if(source.uuid!==read.board_uuid || source.doc_type!=='PCB') throw Error('Wrong PCB source view');
  const owners=new Map(read.components.map(c=>[c.id,c]));
  const pads=new Map(read.components.map(c=>[c.id,new Map(c.pads.map(p=>[p.id,p]))]));
  for(const c of source.components){
    const claims=c.attributes.filter(a=>a.data?.key==='Designator').map(a=>a.data?.value);
    const embedded=c.data?.attrs;
    if(embedded && typeof embedded==='object' && Object.hasOwn(embedded,'Designator'))
      claims.push((embedded as Record<string,unknown>).Designator);
    if(!owners.has(c.id)||claims.length!==1||typeof claims[0]!=='string'||!claims[0].trim()||claims[0]!==owners.get(c.id)?.designator)
      throw Error('PCB component set or designator mismatch');
    owners.delete(c.id);
  }
  if(owners.size) throw Error('Extra PCB components returned');
  let blank=0;
  for(const d of source.pad_nets){
    const id=d.component_id+d.local_pad_id, group=pads.get(d.component_id), pad=group?.get(id);
    if(!d.local_pad_id || !group || !pad || pad.number!==d.pad_number || pad.net!==d.net_name)
      throw Error('PCB pad identity, number or network mismatch at source line '+d.line);
    group.delete(id);
    if(pad.net==='')blank++;
  }
  for(const group of pads.values()) if(group.size) throw Error('Extra PCB pads returned');
  return {matched_components:source.components.length,matched_declarations:source.pad_nets.length,blank_nets:blank,
    id_comparison:'component-id-plus-local-pad-id',engineering_verified:false};
}
