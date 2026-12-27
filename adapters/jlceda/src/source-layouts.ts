import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {componentClaim,describeBindings} from './source-correspondence.js';
import {observeSource} from './source-snapshot.js';
import type {ScopedBoundProject,SourceBinding} from './source-context.js';

type Component=ReturnType<typeof describeBindings>['components'][number];
type Fields=Record<string,unknown>;
const valid=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
const object=(v:unknown):v is Fields=>!!v&&typeof v==='object'&&!Array.isArray(v);
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex');

function byUid(rows:Component[]){
  const result=new Map<string,Component[]>();
  for(const c of rows)for(const uid of new Set(c.identifiers.unique_id.claims.map(x=>x.value))){
    if(!valid(uid))continue;
    const bucket=result.get(uid)??[];
    bucket.push(c);result.set(uid,bucket);
  }
  return result;
}

function footprint(c:Component,binding:SourceBinding){
  const id=c.identifiers.footprint.value;
  const doc=binding.observation.documents.find(d=>d.doc_type==='FOOTPRINT'&&d.uuid===id);
  const meta=doc?.atoms.filter(a=>a.type==='META'&&!a.deleted)??[];
  const device=c.device.metadata.length===1?c.device.metadata[0]:undefined;
  const attrs=device?.atom.data?.attributes;
  const claim=device?.atom.id==='META'&&object(attrs)?attrs.Footprint:null;
  return {id,head:doc?.start_line??null,metadata:meta.map(a=>({id:a.id,line:a.line,source:a.data?.source??null})),
    device_footprint:valid(claim)?claim:null,device_meta:device?.source??null};
}

function changes(a:Fields,b:Fields){
  const fields=[...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>
    !Object.hasOwn(a,k)||!Object.hasOwn(b,k)||!isDeepStrictEqual(a[k],b[k])).sort();
  const values=(data:Fields)=>Object.fromEntries(fields.filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]]));
  return {fields,delta:fields.length?{reference:values(a),observed:values(b)}:null};
}
function compareNet(a:string|null|undefined,b:string|null|undefined){
  if(a==null||b==null)return 'unknown';
  if(a===''||b==='')return a===b?'blank':'one-blank';
  return !valid(a)||!valid(b)?'unknown':a===b?'equal':'different';
}
function padsOf(c:Component){
  const pads=new Map(c.pads.pads.map(p=>[p.atom.id,p]));
  const declarations=new Map<string,Component['pad_net_declarations']>();
  for(const d of c.pad_net_declarations){
    const list=declarations.get(d.local_pad_id)??[];
    list.push(d);declarations.set(d.local_pad_id,list);
  }
  return new Map([...new Set([...pads.keys(),...declarations.keys()])].map(id=>{
    const pad=pads.get(id),claims=declarations.get(id)??[],d=claims.length===1?claims[0]:undefined;
    const net=d?.state==='exact-template-reference'&&isDeepStrictEqual(d.template_pad,pad?.source)?d.net_name:null;
    return [id,{pad,net,number:pad?.number.value??null,source:pad?.source??null,
      claims:claims.map(x=>({source:x.source,number:x.pad_number,net:x.net_name,state:x.state}))}];
  }));
}
function comparePads(c:Component,baseline?:Component){
  const right=padsOf(c),left=baseline?padsOf(baseline):new Map() as typeof right;
  return [...new Set([...right.keys(),...left.keys()])].map(id=>{
    const a=left.get(id),b=right.get(id);
    const same=valid(a?.number)&&a.number===b?.number;
    const x=a?.claims.length===1?a.claims[0]:undefined,y=b?.claims.length===1?b.claims[0]:undefined;
    const declaration_net=valid(x?.number)&&x.number===y?.number?compareNet(x.net,y.net):'unknown';
    const diff=a?.pad&&b?.pad?changes(a.pad.atom.data!,b.pad.atom.data!):{fields:null,delta:null};
    const net=same?compareNet(a?.net,b?.net):'unknown';
    const evidence=(p:typeof a)=>p?{number:p.number,source:p.source,claims:p.claims}:null;
    return {id,reference:evidence(a),observed:evidence(b),...diff,declaration_net,net};
  });
}

function layoutBindings(project:ScopedBoundProject,files:ReadonlyMap<string,Buffer>,board:string|null){
  const profile=project.manifest.profile as {pcbs:Record<string,Fields>};
  const manifest=files.get(project.manifest_path);
  if(!manifest||hash(manifest)!==project.revision_witness.manifest.sha256)throw Error('Layout manifest mismatch');
  const bindings:SourceBinding[]=project.bindings.filter(b=>b.doc_type==='PCB');
  for(const e of project.excluded_design_files)if(e.reason==='unassigned-pcb-not-analyzed'){
    const bytes=files.get(e.path);
    if(!bytes||hash(bytes)!==e.sha256||e.board!==null)throw Error('Unassigned layout digest mismatch');
    bindings.push({path:e.path,uuid:e.uuid,doc_type:'PCB',board:null,parent:null,observation:observeSource(bytes)});
  }
  if(bindings.length!==Object.keys(profile.pcbs).length||new Set(bindings.map(b=>b.uuid)).size!==bindings.length)
    throw Error('Incomplete layout inventory');
  for(const b of bindings){
    const p=profile.pcbs[b.uuid],bytes=files.get(b.path);
    const doc=b.observation.documents.find(d=>d.uuid===b.uuid&&d.doc_type==='PCB');
    const meta=doc?.atoms.filter(a=>!a.deleted&&a.type==='META')??[],m=meta[0]?.data;
    if(!p||p.uuid!==b.uuid||p.board!==(b.board??'')||b.path!=='pcb/'+p.title+'.epcb2'||!bytes||
      hash(bytes)!==b.observation.source.sha256||meta.length!==1||meta[0]?.id!=='META'||
      m?.board!==p.board||m?.title!==p.title||m?.parent!=='')throw Error('PCB layout identity mismatch');
  }
  const active=bindings.filter(b=>b.board===board),base=active[0];
  if(!board||!base||active.length!==1)throw Error('One active reference PCB required');
  return {base,bindings};
}

/** Literal "$1" + schematic atom ID is a sample hypothesis, never a channel decoder. */
export function observeLayoutChannels(project:ScopedBoundProject,files:ReadonlyMap<string,Buffer>,board:string|null){
  const {base,bindings}=layoutBindings(project,files,board);
  const {sheets,schematics}=project.manifest.profile as Record<string,Record<string,Fields>>;
  const pages=project.bindings.filter(b=>b.doc_type==='SCH_PAGE');
  if(pages.length!==Object.keys(sheets!).length||new Set(pages.map(p=>p.uuid)).size!==pages.length)
    throw Error('Incomplete channel page inventory');
  let budget=200000;
  function instances(b:SourceBinding){
    const doc=b.observation.documents.find(d=>d.uuid===b.uuid&&d.doc_type===b.doc_type);
    const view=b.observation.views.find(v=>v.uuid===b.uuid);
    if(!doc||!view)throw Error('Missing channel document');
    if(b.doc_type==='SCH_PAGE'){
      const sheet=sheets![b.uuid],parent=b.parent&&schematics![b.parent],bytes=files.get(b.path);
      const meta=doc.atoms.filter(a=>a.type==='META'&&!a.deleted);
      if(!sheet||sheet.uuid!==b.uuid||!parent||!b.board||parent.board!==b.board||sheet.schematic_uuid!==b.parent||
         b.path!=='sch/'+parent.name+'/'+sheet.title+'.esch2'||!bytes||hash(bytes)!==b.observation.source.sha256||
         meta.length!==1||meta[0]?.id!=='META'||meta[0].data?.title!==sheet.title||meta[0].data?.schematic!==b.parent)
        throw Error('Channel page identity mismatch');
    }
    if((budget-=view.components.length)<0)throw Error('Channel observation limit exceeded');
    return view.components.map(c=>{
      const get=(key:string)=>componentClaim(b,doc,c,key);
      return {board:b.board,source:{path:b.path,sha256:b.observation.source.sha256,document_uuid:b.uuid,
        document_type:b.doc_type,atom_id:c.id,line:c.line},uid:get('Unique ID'),designator:get('Designator'),
        device:get('Device'),channel:get('Channel ID')};
    });
  }
  type Row=ReturnType<typeof instances>[number];
  const units=pages.flatMap(instances),byChannel=new Map<string,Row[]>(),counts=new Map<string,number>();
  const uidKey=(c:Row)=>JSON.stringify([c.board,c.uid.value]);
  for(const c of units){
    const key='$1'+c.source.atom_id,rows=byChannel.get(key)??[];
    rows.push(c);byChannel.set(key,rows);
    if(valid(c.uid.value))counts.set(uidKey(c),(counts.get(uidKey(c))??0)+1);
  }
  const equal=(a:Row['uid'],b:Row['uid'])=>valid(a.value)&&valid(b.value)?a.value===b.value:null;
  const layouts=bindings.map(b=>{
    const pcb=instances(b),owners=new Map<string,number>();
    for(const c of pcb)for(const value of new Set(c.channel.claims.map(x=>x.value)))
      if(valid(value))owners.set(value,(owners.get(value)??0)+1);
    const components=pcb.map(c=>{
      const key=c.channel.value,hits=valid(key)?byChannel.get(key)??[]:[];
      if((budget-=hits.length)<0)throw Error('Channel observation limit exceeded');
      const matches=hits.map(s=>({board:s.board,source:s.source,uid_equal:equal(c.uid,s.uid),
        designator_equal:equal(c.designator,s.designator),device_equal:equal(c.device,s.device)}));
      const local=matches.filter(m=>m.board===b.board),hit=local[0];
      const checks=hit?[hit.uid_equal,hit.designator_equal,hit.device_equal]:[];
      const state=!valid(key)?'unknown':!b.board?'unassigned':owners.get(key)!==1?'ambiguous':
        !matches.length?'unmatched':!hit?'other-board-only':local.length!==1?'ambiguous':
        checks.includes(false)?'conflict':checks.includes(null)?'incomplete':'same-board';
      return {...c,state,matches,same_board_uid_units:b.board&&valid(c.uid.value)?counts.get(uidKey(c))??0:null};
    });
    return {uuid:b.uuid,board:b.board,path:b.path,sha256:b.observation.source.sha256,components};
  });
  return {schema_version:1,kind:'source-layout-channels',state:'candidate',reference:base.uuid,
    literal_prefix:'$1',units:units.map(({channel,...unit})=>unit),layouts,
    engineering_gate:'blocked',engineering_verified:false,revision_authority:'unknown',physical_mapping:'not-run',
    design_wide_coverage:'unverified',connectivity:'not-inferred',assignment:'not-applied'};
}

/** Compare documents in one sealed inventory. No assignment or inheritance into the board graph. */
export function observeLayouts(project:ScopedBoundProject,files:ReadonlyMap<string,Buffer>,board:string|null){
  const {base,bindings}=layoutBindings(project,files,board);
  const {components}=describeBindings(bindings);
  const rows=(b:SourceBinding)=>components.filter(c=>c.source.document_uuid===b.uuid);
  const reference=rows(base),owners=byUid(reference);
  let budget=0;
  const layouts=bindings.map(binding=>{
    const local=rows(binding),seen=byUid(local),used=new Set<Component>();
    const count=binding.observation.views.find(v=>v.uuid===binding.uuid)!.pad_nets.length;
    if(count!==local.reduce((n,c)=>n+c.pad_net_declarations.length,0))throw Error('Layout declaration census mismatch');
    const results=local.map(c=>{
      const i=c.identifiers,uid=i.unique_id.value,refs=valid(uid)?owners.get(uid):undefined;
      const r=refs?.length===1?refs[0]:undefined;
      const match=r&&uid&&seen.get(uid)?.length===1&&r.identifiers.unique_id.value===uid&&
        valid(i.device.value)&&i.device.value===r.identifiers.device.value&&
        valid(i.designator.value)&&i.designator.value===r.identifiers.designator.value?r:undefined;
      if(match)used.add(match);
      const observed=footprint(c,binding),ref=match?footprint(match,base):null;
      const source=observed.metadata.length===1&&observed.metadata[0]?.id==='META'?observed.metadata[0].source:null;
      const parts=valid(source)?source.split('|'):[];
      const known=ref?.head&&observed.head&&valid(ref.id)&&valid(observed.id)&&
        ref.device_footprint===ref.id&&observed.device_footprint===ref.id;
      const relation=!known?'unknown':observed.id===ref.id?'direct':
        parts.length===2&&parts[0]===ref.id&&valid(parts[1])?'derived':'unknown';
      budget+=c.pads.pads.length+(match?.pads.pads.length??0)+c.pad_net_declarations.length+(match?.pad_net_declarations.length??0);
      if(budget>200000)throw Error('Layout comparison limit exceeded');
      return {source:c.source,identifiers:i,state:match?'identity-candidate':'unresolved',
        reference:match?.source??null,reference_template:ref,template:observed,relation,pads:comparePads(c,match)};
    });
    return {path:binding.path,uuid:binding.uuid,board:binding.board,sha256:binding.observation.source.sha256,
      pad_net_count:count,components:results,unmatched_reference:reference.filter(c=>!used.has(c)).map(c=>c.source)};
  });
  return {schema_version:1,kind:'source-layout-comparison',state:'candidate',reference:base.uuid,layouts,
    engineering_gate:'blocked',engineering_verified:false,revision_authority:'unknown',physical_mapping:'not-run',
    design_wide_coverage:'unverified',connectivity:'not-inferred',assignment:'not-applied'};
}
