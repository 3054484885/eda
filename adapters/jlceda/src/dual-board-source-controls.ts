/** Independent endpoint controls for a deliberately simple E5 folder fixture. */
import {createHash} from 'node:crypto';
import {canDistinguishEnetBoardScope} from './enet-board-scope-diagnostic.js';
import {observeSourceContacts} from './source-contacts.js';
import {observeCorrespondence} from './source-correspondence.js';
import {prepareSourceEndpoints} from './source-endpoints.js';
import {observeProject} from './source-project.js';
import {sourceBoardIds} from './source-context.js';

type Request = {inventory_sha256:string;board_uuids:readonly [string,string]};
type Geometry = ReturnType<typeof prepareSourceEndpoints>['request'];
type Component = ReturnType<typeof observeCorrespondence>['components'][number];
const sha = (value:string) => createHash('sha256').update(value,'utf8').digest('hex');
const uuid = (s:unknown) => typeof s==='string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32})$/u.test(s);
const explicit = ({state,value}:Component['identifiers']['designator'], label:string):string => {
  if(state!=='explicit'||typeof value!=='string'||!value||value.trim()!==value||/[\x00-\x1f\x7f]/u.test(value))
    throw Error(`Incomplete source control: ${label}`);
  return value;
};
const order = (a:{ref:string;pin:string},b:{ref:string;pin:string}) => {
  const x=JSON.stringify([a.ref,a.pin]),y=JSON.stringify([b.ref,b.pin]);
  return x<y?-1:x>y?1:0;
};
const tuple = ({ref,pin,net}:{ref:string;pin:string;net:string})=>({ref,pin,net});
const netName=(s:unknown):s is string => typeof s==='string' && s.trim()===s && s.length>0 && !/[\x00-\x1f\x7f]/u.test(s);

/** No ENET input. The caller supplies the bounded, pinned geometry evaluator.
 * Output describes a limited offline fixture; it grants no host or electrical authority. */
export function prepareDualBoardSourceControls(manifest:string,files:ReadonlyMap<string,Buffer>,request:Request,evaluate:(geometry:Geometry)=>unknown) {
  if (!request||typeof request.inventory_sha256!=='string'||!/^[a-f0-9]{64}$/u.test(request.inventory_sha256)||
      !Array.isArray(request.board_uuids)||request.board_uuids.length!==2||request.board_uuids.some(b=>!uuid(b))||
      new Set(request.board_uuids).size!==2||typeof evaluate!=='function') throw Error('Explicit dual board identities and source inventory required');
  const ids=[...request.board_uuids];
  const project=observeProject(manifest,files);
  const inventory_sha256=sha(JSON.stringify(project.inventory));
  if(inventory_sha256!==request.inventory_sha256) throw Error('Dual board source inventory digest mismatch');
  const boards=sourceBoardIds(project);
  if(boards.length!==2||ids.some(id=>!boards.includes(id))||project.bindings.length!==6||project.excluded_design_files.length)
    throw Error('Control project must have exactly two ordinary boards');
  const selection=ids.map(board=>{
    const pick=(kind:string)=>{
      const found=project.bindings.filter(b=>b.board===board&&b.doc_type===kind);
      if(found.length!==1||!uuid(found[0]!.uuid)) throw Error(`Control board requires exactly one ${kind}`);
      return found[0]!;
    };
    const sch=pick('SCH'),page=pick('SCH_PAGE'),pcb=pick('PCB');
    if(page.parent!==sch.uuid || pcb.parent!==null) throw Error('Unexpected control document ancestry');
    return {board,sch,page,pcb};
  });
  const correspondence=observeCorrespondence(project);
  const evidence=selection.map(({board,sch,page,pcb})=>{
    const doc=page.observation.documents.find(d=>d.uuid===page.uuid)!;
    // This profile only interprets ordinary components and straight WIRE lines.
    if(doc.atoms.some(a=>!a.deleted&&!['META','COMPONENT','ATTR','WIRE','LINE'].includes(a.type)))
      throw Error('Unsupported schematic control atom');
    const components=(document_uuid:string)=>correspondence.components.filter(c=>c.board===board&&c.source.document_uuid===document_uuid);
    const schParts=components(page.uuid),pcbParts=components(pcb.uuid);
    const checkRefs=(parts:Component[])=>{
      const refs=parts.map(c=>explicit(c.identifiers.designator,'designator'));
      if(refs.length<2||new Set(refs).size!==refs.length) throw Error('Incomplete or ambiguous control designators');
    };
    checkRefs(schParts); checkRefs(pcbParts);
    const prepared=prepareSourceEndpoints(project,page.uuid);
    if(!prepared.groups.length||prepared.request.points.length||prepared.lines.length!==prepared.request.segments.length||
       prepared.components.some(c=>c.issues.length||!c.pins.length||c.other_part_pins.length||c.orphan_pins.length||
         c.labels.template_claims.length||c.labels.instance.some(claim=>claim.state!=='missing')||
         c.pins.some(p=>p.issues.length||p.no_connect.instance_claims.length||p.no_connect.template_claims.length)))
      throw Error('Unsupported or incomplete schematic control geometry');
    const contacts=observeSourceContacts(prepared,evaluate(structuredClone(prepared.request)));
    if(!contacts.cross_group_intersections || contacts.cross_group_intersections.length || contacts.same_name_groups.length||contacts.groups.some(g=>
       g.net.state!=='single-nonempty-claim'||!netName(g.net.value)||g.geometry_members.length!==1||
       g.geometry_members[0]!.geometry_kind!=='segment'||g.pins.length!==2))
      throw Error('Control wire requires one named segment and two distinct endpoint pins');
    const segments=new Map(prepared.request.segments.map(segment=>[segment.id,segment]));
    const matchesEndpoint=(point:number[],raw:number[],axis:'up'|'down')=>
      point[0]===raw[0] && point[1]===(axis==='up'?raw[1]:-raw[1]!);
    const schematic=contacts.pins.map(pin=>{
      const part=schParts.find(c=>c.component.id===pin.component_source.atom_id)!;
      const contact=pin.contacts[0], hit=contact?.hits[0];
      if (pin.state!=='single-wire-candidate'||contact?.hits.length!==1||hit?.kind!=='endpoint'||!pin.point)
        throw Error('Incomplete schematic control pin contact');
      const segment=segments.get(hit.geometry_id);
      if(!segment||![segment.start,segment.end].some(raw=>matchesEndpoint(pin.point!,raw,segment.axis)))
        throw Error('Control geometry hit differs from its source endpoint');
      const group=contacts.groups.find(g=>g.id===contact.group)!;
      return {ref:explicit(part.identifiers.designator,'designator'),pin:explicit(pin.number,'pin number'),net:group.net.value!,
        source:{component:pin.component_source,pin:pin.pin_source,wire:group.source,line:hit.source,net:group.net.claims[0]!.source},point:pin.point,group:group.id};
    }).sort(order);
    for(const group of contacts.groups) {
      const pins=schematic.filter(p=>p.group===group.id);
      if(new Set(pins.map(p=>JSON.stringify(p.point))).size!==2||new Set(pins.map(p=>p.ref)).size!==2)
        throw Error('Control wire endpoints must be separate points and instances');
    }
    const pads=pcbParts.flatMap(c=>{
      const ref=explicit(c.identifiers.designator,'designator');
      if(c.pads.state!=='observed'||!c.pads.pads.length||c.pad_net_declarations.length!==c.pads.pads.length)
        throw Error('Missing control PCB pad or PAD_NET');
      return c.pads.pads.map(p=>{
        const pin=explicit(p.number,'pad number');
        const rows=c.pad_net_declarations.filter(n=>n.local_pad_id===p.atom.id);
        if(rows.length!==1||rows[0]!.state!=='exact-template-reference'||!netName(rows[0]!.net_name))
          throw Error('Incomplete or conflicting control PCB PAD_NET');
        return {ref,pin,net:rows[0]!.net_name,source:{component:c.source,pad:p.source,assignment:rows[0]!.source}};
      });
    }).sort(order);
    if(JSON.stringify(schematic.map(tuple))!==JSON.stringify(pads.map(tuple)))
      throw Error('Schematic and PCB control endpoints disagree');
    return {board_uuid:board,schematic_container_uuid:sch.uuid,
      schematic:{document_uuid:page.uuid,source_sha256:page.observation.source.sha256,rows:schematic},
      pcb:{document_uuid:pcb.uuid,source_sha256:pcb.observation.source.sha256,rows:pads}};
  });
  const classic = (side:'schematic'|'pcb')=>evidence.map(board=>({document_uuid:board[side].document_uuid,endpoints:board[side].rows.map(tuple)}));
  const schematic=classic('schematic'),pcb=classic('pcb');
  if(!canDistinguishEnetBoardScope(schematic)||!canDistinguishEnetBoardScope(pcb)) throw Error('Dual board source endpoints are not discriminating');
  return {schema_version:1 as const,kind:'dual-board-source-controls' as const,inventory_sha256,inventory:project.inventory,
    schematic,pcb,evidence,host_scope_verified:false,source_authenticated:false,engineering_verified:false} as const;
}
