/** Differential ENET experiment: classify endpoint coverage, without granting host authority. */
import {createHash} from 'node:crypto';
import {ENET_V2_MAX_BYTES,normalizeEnetV2} from './enet-v2.js';

type Endpoint = Readonly<{ref:string;pin:string;net:string}>;
type DocumentControl = Readonly<{document_uuid:string;endpoints:readonly Endpoint[]}>;
type Capture = Readonly<{document_uuid:string;bytes:Uint8Array}>;
type Shape = 'selected-only'|'project-union'|'other-document-only'|'unmatched';
type Sample = {document_uuid:string;shape:Shape;source_sha256:string;endpoint_count:number};
const label = (v:unknown):v is string => typeof v==='string' && v.trim().length>0 && !/[\x00-\x1f\x7f]/u.test(v);
const key = ({ref,pin}:Endpoint) => JSON.stringify([ref,pin]);

function index(rows:readonly Endpoint[]) {
  if (!Array.isArray(rows)||rows.length===0) throw Error('Endpoint set missing');
  const index=new Map<string,string>(), refs=new Set<string>();
  for (const row of rows) {
    if (!row||!label(row.ref)||!label(row.pin)||(row.net!==''&&!label(row.net))) throw Error('Invalid endpoint');
    const k=key(row);
    if (index.has(k)) throw Error('Ambiguous endpoint');
    index.set(k,row.net); refs.add(row.ref);
  }
  return {index,refs};
}
const same = (a:Map<string,string>,b:Map<string,string>) => a.size===b.size && [...a].every(([k,v])=>b.get(k)===v);

function prepareControls(expected:readonly DocumentControl[]) {
  if (!Array.isArray(expected)||expected.length!==2||expected.some(doc=>!doc||!label(doc.document_uuid))||
      expected[0]!.document_uuid===expected[1]!.document_uuid) return 'invalid-document-controls';
  const first=expected[0]!, second=expected[1]!;
  const a=index(first.endpoints),b=index(second.endpoints);
  if (![a,b].every(control=>[...control.index.values()].some(net=>net!=='')) || [...a.refs].some(ref=>b.refs.has(ref)))
    return 'controls-not-discriminating';
  return {first,second,a,b};
}

export function canDistinguishEnetBoardScope(expected:readonly DocumentControl[]):boolean {
  try { return typeof prepareControls(expected)!=='string'; } catch { return false; }
}

/** Caller must supply independently extracted *complete* controls from one unchanged fixture.
 * This helper cannot verify custody, active tab, capture independence or fixture completeness. */
export function diagnoseEnetBoardScope(expected:readonly DocumentControl[],captures:readonly Capture[]) {
  const limits={host_scope_verified:false,source_authenticated:false,engineering_verified:false} as const;
  const incomplete=(reason:string,samples:Sample[]=[])=>({...limits,state:'inconclusive' as const,reason,samples});
  try {
    const controls=prepareControls(expected);
    if (typeof controls==='string') return incomplete(controls);
    const {first,second,a,b}=controls;
    const union=new Map([...a.index,...b.index]);
    if (!Array.isArray(captures)||captures.length!==2||new Set(captures.map(c=>c?.document_uuid)).size!==2)
      return incomplete('invalid-capture-pair');
    const samples:Sample[]=[];
    for (const [doc,selected,other] of [[first,a,b],[second,b,a]] as const) {
      const capture=captures.find(c=>c?.document_uuid===doc.document_uuid);
      if (!capture||!(capture.bytes instanceof Uint8Array)||!capture.bytes.byteLength||capture.bytes.byteLength>ENET_V2_MAX_BYTES)
        return incomplete('invalid-capture-pair',samples);
      const bytes=Buffer.from(capture.bytes);
      let observed:Map<string,string>;
      try {
        const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
        const result=normalizeEnetV2(text);
        if (result.state!=='normalized'||!result.graph) throw Error('Invalid ENET');
        const refs=new Set<string>();
        const endpoints:Endpoint[]=[];
        for (const component of result.graph.components) {
          const ref=component.props.Designator;
          if (!label(ref)||refs.has(ref)||!component.pins.length) throw Error('Ambiguous component');
          refs.add(ref);
          for (const pin of component.pins) endpoints.push({ref,pin:pin.number,net:pin.net});
        }
        observed=index(endpoints).index;
      } catch { return incomplete('invalid-or-ambiguous-enet',samples); }
      const shape:Shape=same(observed,selected.index)?'selected-only':same(observed,union)?'project-union':
        same(observed,other.index)?'other-document-only':'unmatched';
      samples.push({document_uuid:doc.document_uuid,shape,source_sha256:createHash('sha256').update(bytes).digest('hex'),endpoint_count:observed.size});
    }
    if (samples.every(s=>s.shape==='selected-only')) return {...limits,state:'selected-documents-only' as const,reason:null,samples};
    if (samples.every(s=>s.shape==='project-union')) return {...limits,state:'project-endpoints-in-both' as const,reason:null,samples};
    return incomplete('coverage-does-not-distinguish-one-rule',samples);
  } catch { return incomplete('invalid-document-controls'); }
}
