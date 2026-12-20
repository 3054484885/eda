/** Compare observed connectivity only; the caller binds inputs to supervisor receipts. */
import type {EnetV2Graph} from './enet-v2.js';

export type ObservedCandidatePad = Readonly<{ref:string;pin:string;net:string}>;
type Endpoint = Readonly<{ref:string;pin:string}>;
const candidate = [
  {ref:'R1',pin:'1'}, {ref:'R1',pin:'2'}, {ref:'LED1',pin:'1'}, {ref:'LED1',pin:'2'},
] as const;
const key = ({ref,pin}:Endpoint) => JSON.stringify([ref,pin]);
const wanted = new Set<string>(candidate.map(key));
const ordinal = (a:string,b:string) => a<b?-1:a>b?1:0;
const compareEndpoint = (a:Endpoint,b:Endpoint) => ordinal(a.ref,b.ref)||ordinal(a.pin,b.pin);
const label = (value:unknown):value is string =>
  typeof value==='string' && value.trim().length>0 && !/[\x00-\x1f\x7f]/u.test(value);

function index(graph:EnetV2Graph, side:'schematic'|'pcb') {
  const endpoints = new Map<string,ObservedCandidatePad>();
  const byNet = new Map<string,Endpoint[]>();
  const designators = new Set<string>();
  if (graph?.scope!=='single-export-net-names'||!Array.isArray(graph.components)) throw Error(`${side}: expected normalized ENET v2 graph`);
  for (const component of graph.components) {
    const ref = component?.props?.Designator;
    if (!label(ref)||!Object.hasOwn(component.props,'Designator')) throw Error(`${side}: missing or invalid Designator`);
    if (designators.has(ref)) throw Error(`${side}: duplicate Designator ${ref}`);
    designators.add(ref);
    if (!Array.isArray(component.pins)) throw Error(`${side}: missing endpoint collection for ${ref}`);
    for (const observed of component.pins) {
      const pin=observed?.number, net=observed?.net;
      if (!label(pin)||observed.id!==pin||(net!==''&&!label(net))) throw Error(`${side}: invalid pin or net for ${ref}`);
      const endpoint={ref,pin};
      const id=key(endpoint);
      if (endpoints.has(id)) throw Error(`${side}: duplicate endpoint ${ref}.${pin}`);
      endpoints.set(id,{...endpoint,net});
      if (net!=='') {
        const rows=byNet.get(net);
        if (rows) rows.push(endpoint); else byNet.set(net,[endpoint]);
      }
    }
  }
  if (graph.summary?.pin_count!==endpoints.size||graph.summary.component_count!==designators.size) throw Error(`${side}: inconsistent graph totals`);
  return {endpoints,byNet};
}

/** Identity is the exact Designator and pin number. Empty net reports never imply intent. */
export function compareObservedCandidateEnet(schematic:EnetV2Graph,pcb:EnetV2Graph,pads:readonly ObservedCandidatePad[]) {
  try {
    const s=index(schematic,'schematic'), p=index(pcb,'pcb');
    const padNets=new Map<string,string>();
    if (!Array.isArray(pads)||pads.length!==candidate.length) throw Error('Expected exactly four scoped pad observations');
    for (const row of pads) {
      if (!row||!label(row.ref)||!label(row.pin)||(row.net!==''&&!label(row.net))) throw Error('Malformed scoped pad observation');
      const id=key(row);
      if (!wanted.has(id)||padNets.has(id)) throw Error(`Duplicate or out-of-scope pad ${row.ref}.${row.pin}`);
      padNets.set(id,row.net);
    }
    const endpoints=candidate.map(endpoint=>{
      const id=key(endpoint);
      const schematic_net=s.endpoints.get(id)?.net??null, pcb_net=p.endpoints.get(id)?.net??null, pad_net=padNets.get(id)!;
      return {...endpoint,schematic_net,pcb_net,pad_net,matched:schematic_net!==null&&schematic_net!==''&&schematic_net===pcb_net&&pcb_net===pad_net};
    });
    const touched=new Set<string>();
    for (const endpoint of endpoints)
      for (const net of [endpoint.schematic_net,endpoint.pcb_net,endpoint.pad_net]) if (net!==null&&net!=='') touched.add(net);
    const nets=[...touched].sort(ordinal).map(net=>{
      const schematic_endpoints=(s.byNet.get(net)??[]).sort(compareEndpoint), pcb_endpoints=(p.byNet.get(net)??[]).sort(compareEndpoint);
      const matched=schematic_endpoints.length>0&&schematic_endpoints.length===pcb_endpoints.length&&
        schematic_endpoints.every((endpoint,i)=>key(endpoint)===key(pcb_endpoints[i]!));
      const scope=!matched?'unresolved' as const:schematic_endpoints.every(endpoint=>wanted.has(key(endpoint)))?'internal' as const:'boundary' as const;
      return {net,schematic_endpoints,pcb_endpoints,matched,scope};
    });
    const has_internal_link=nets.some(n=>n.scope==='internal'&&new Set(n.schematic_endpoints.map(e=>e.ref)).size===2);
    let common=0,different=0,different_both_nonempty=0;
    for (const [id,ep] of s.endpoints) {
      const other=p.endpoints.get(id);
      if (!other) continue;
      common++;
      if (ep.net!==other.net) {
        different++;
        if (ep.net!==''&&other.net!=='') different_both_nonempty++;
      }
    }
    const matched=has_internal_link&&endpoints.every(e=>e.matched)&&nets.every(n=>n.matched);
    return {
      state:matched?'observed-candidate-match' as const:'observed-candidate-mismatch' as const,
      endpoints,nets,has_internal_link,
      board:{schematic_endpoints:s.endpoints.size,pcb_endpoints:p.endpoints.size,common,different,different_both_nonempty,
        schematic_only:s.endpoints.size-common,pcb_only:p.endpoints.size-common},
      engineering_verified:false as const,
    };
  } catch (error) {
    return {state:'blocked' as const,reason:(error instanceof Error?error.message:String(error)).slice(0,512), engineering_verified:false as const};
  }
}
