import type {observePageSelection} from './enet-page-census.js';
import {componentClaim,type observeCorrespondence} from './source-correspondence.js';
import type {ScopedBoundProject} from './source-context.js';

type Selection=ReturnType<typeof observePageSelection>;
type Component=ReturnType<typeof observeCorrespondence>['components'][number];
const uuid=(id:unknown):id is string=>typeof id==='string'&&/^[0-9a-f]{16,64}$/.test(id);

// Called only after checking the complete same-page unit witness. No export or PCB
// field supplies a missing source instance attribute. This is not pin-pad authority.
export function pcbIdentityIndex(project:ScopedBoundProject,components:Component[],{census,projection}:Selection){
  const board=census.active_board;
  const layouts=project.bindings.filter(b=>b.doc_type==='PCB'&&b.board===board);
  const layout=layouts.length===1?layouts[0]:undefined;
  const doc=layout?.observation.documents.find(d=>d.uuid===layout.uuid);
  const meta=doc?.atoms.filter(a=>a.type==='META'&&!a.deleted);
  const header=meta?.length===1&&meta[0]!.id==='META'?meta[0]:null;
  const byUid=new Map<string,Set<Component>>(),byName=new Map<string,Set<Component>>();
  for(const c of components)if(c.board===board){
    for(const [index,claim] of [[byUid,c.identifiers.unique_id],[byName,c.identifiers.designator]] as const){
      for(const {value} of claim.claims)if(typeof value==='string'){
        const owners=index.get(value)??new Set<Component>();
        owners.add(c);index.set(value,owners);
      }
    }
  }
  const entries=new Map(census.components.map(c=>[c.uid,c]));
  const exports=new Map(projection.components.map(c=>[c.primitive_id,c.enet_component]));
  const pins=new Map<string,typeof census.pins>();
  for(const p of census.pins){
    const rows=pins.get(p.uid)??[];
    rows.push(p);pins.set(p.uid,rows);
  }
  return (rows:Component[])=>{
    const first=rows[0]!,uid=first.identifiers.unique_id.value!,name=first.identifiers.designator.value;
    const entry=entries.get(uid),enet=exports.get(first.source.atom_id),props=enet?.identity;
    const owners=byUid.get(uid),names=name?byName.get(name):undefined;
    if(!layout||!doc||header?.data?.board!==board||header.data.parent!==''||typeof header.data.title!=='string'||
      layout.path!=='pcb/'+header.data.title+'.epcb2'||entry?.state!=='active-page'||entry.footprint_conflict||
      !props||!uuid(props.Footprint)||!uuid(props.Symbol)||!uuid(props.Device)||
      !owners||owners.size!==rows.length+1||names?.size!==owners.size||
      !rows.every(c=>owners.has(c))||![...owners].every(c=>names.has(c)))return;
    const pcb=[...owners].find(c=>c.source.document_type==='PCB');
    if(!pcb||pcb.source.document_uuid!==layout.uuid||pcb.identifiers.footprint.value!==props.Footprint||
      pcb.pads.state!=='observed')return;
    // A reported channel can disqualify a match. A string prefix cannot establish ownership.
    const channel=componentClaim(layout,doc,pcb.component,'Channel ID');
    if((channel.state!=='missing'||Object.hasOwn(props,'Channel ID'))&&
      (!channel.value?.trim()||channel.value!==props['Channel ID']))return;
    for(const c of owners){
      const id=c.identifiers,m=c.device.metadata;
      const attrs=m.length===1&&m[0]!.atom.id==='META'?m[0]!.atom.data?.attributes:null;
      if(id.unique_id.value!==uid||id.designator.value!==name||id.device.value!==props.Device||
        (id.symbol.state!=='missing'&&id.symbol.value!==props.Symbol)||
        (id.footprint.state!=='missing'&&id.footprint.value!==props.Footprint)||
        !attrs||typeof attrs!=='object'||Array.isArray(attrs)||!('Symbol' in attrs)||attrs.Symbol!==props.Symbol||
        !('Footprint' in attrs)||attrs.Footprint!==props.Footprint)return;
    }
    const source=pins.get(uid)??[],decl=pcb.pad_net_declarations,pads=pcb.pads.pads;
    const byNumber=new Map(decl.map(d=>[d.pad_number,d]));
    if(!source.length||source.length!==pads.length||source.length!==decl.length||
       byNumber.size!==decl.length||new Set(source.map(p=>p.number)).size!==source.length)return;
    const matches=[];
    for(const p of source){
      const d=byNumber.get(p.number);
      if(!p.source||!p.net.trim()||d?.state!=='exact-template-reference'||d.net_name!==p.net||
        d.template_pad?.document_uuid!==props.Footprint)return;
      matches.push({number:p.number,net:p.net,export_pointer:p.pointer,pin:p.source,
        pad:d.template_pad,declaration:d.source});
    }
    return {state:'identity-candidate',source_locator:pcb.source,pcb_meta_line:header.line,
      identifiers:pcb.identifiers,device_meta:[first.device.metadata[0]!.source,pcb.device.metadata[0]!.source],
      units:rows.map(c=>c.source),export_pointer:entry.pointer,matches,
      evidence_refs:[first.source.sha256,pcb.source.sha256,census.export_source.sha256],
      revision_authority:'unknown',pin_pad_mapping:'unverified',engineering_verified:false};
  };
}
