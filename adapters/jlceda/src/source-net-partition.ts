import type { observeCorrespondence } from './source-correspondence.js';

type Component=ReturnType<typeof observeCorrespondence>['components'][number];
type Binding={unique_id:string;state:string;pad_candidates:{number:string;state:string;net_comparison:string}[]};
type Export={id:string;pins:{number:string;net:string;source_pointer:string}[]};
type Member={uid:string|null;number:string;source:unknown;peer:string|null};
type Groups=Map<string,Member[]>;
const key=(uid:string,number:string)=>JSON.stringify([uid,number]);

// Each accepted endpoint occurs exactly once on each side. A reciprocal single
// neighbour with no unresolved members therefore implies equal endpoint sets.
function describe(groups:Groups,other:Groups) {
  const incomplete=new Set([...other].filter(([,rows])=>rows.some(m=>m.peer===null)).map(([net])=>net));
  const result=[...groups].map(([net,members])=>{
    const peers=[...new Set(members.flatMap(m=>m.peer===null?[]:[m.peer]))].sort();
    const unresolved=members.filter(m=>m.peer===null).length;
    const peer=peers.length===1?other.get(peers[0]!) : undefined;
    const state=unresolved?'incomplete':peers.length>1?'multiple-peer-nets':
      !peer||incomplete.has(peers[0]!)?'incomplete':peer.length!==members.length?'partial-overlap':
      peers[0]===net?'equal-members':'rename-candidate';
    return {net,state,peers,unresolved,members};
  });
  return result.sort((a,b)=>a.net<b.net?-1:a.net>b.net?1:0);
}

export function comparePartitions(exports:Export[],components:Component[],bindings:Binding[]) {
  const allowed=new Set<string>();
  for(const b of bindings) if(b.state==='identity-candidate') for(const p of b.pad_candidates) {
    if(p.state==='number-candidate'&&['equal-export-declaration','conflicting-export-declaration'].includes(p.net_comparison))
      allowed.add(key(b.unique_id,p.number));
  }
  const enet:Groups=new Map(),pcb:Groups=new Map();
  const empty={enet:0,pcb:0};
  function add(groups:Groups,net:string,m:Member) {
    const group=groups.get(net)??[];group.push(m);groups.set(net,group);
  }
  const pins=new Map<string,{net:string;member:Member}>();
  for(const c of exports) for(const p of c.pins) {
    if(p.net===''){empty.enet++;continue;}
    const member:Member={uid:c.id,number:p.number,source:p.source_pointer,peer:null};
    add(enet,p.net,member);pins.set(key(c.id,p.number),{net:p.net,member});
  }
  // Include declarations even when the component failed the identity join.
  for(const c of components) if(c.source.document_type==='PCB') {
    const id=c.identifiers.unique_id,uid=id.state==='explicit'?id.value!:null;
    for(const d of c.pad_net_declarations) {
      if(d.net_name===''){empty.pcb++;continue;}
      const k=uid===null?null:key(uid,d.pad_number);
      const pin=k!==null&&allowed.has(k)&&d.state==='exact-template-reference'?pins.get(k):undefined;
      if(pin) pin.member.peer=d.net_name;
      add(pcb,d.net_name,{uid,number:d.pad_number,source:d.source,peer:pin?.net??null});
    }
  }
  return {scope:'named-declarations-only',empty,enet:describe(enet,pcb),pcb:describe(pcb,enet),
    copper_verification:'not-run',revision_verification:'not-run'};
}
