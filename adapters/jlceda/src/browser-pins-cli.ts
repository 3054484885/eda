/** Offline validation only. A pasted payload has no trusted host identity. */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseStrictJson} from './probe.js';
import {projectReceipt,id} from './browser-pins.js';
import {parseEnetV2Document} from './enet-v2.js';

function compare(receipt:ReturnType<typeof projectReceipt>, enet:unknown) {
  const part=receipt.component;
  if(typeof enet!=='string') throw Error();
  const {report,document}=parseEnetV2Document(enet);
  const source=report.graph?.components.find(c=>c.id===part.unique_id);
  if(!source || !document || source.props['Unique ID']!==part.unique_id ||
    source.props.Designator!==part.designator || !source.pins.length ||
    source.pins.some(p=>(p.props && Object.hasOwn(p.props,'Pin Name') && p.props['Pin Name']!==p.name) ||
      !p.number.trim() || (p.net!=='' && !p.net.trim()) ||
      /\p{Cc}/u.test(p.net) || /\p{Cc}/u.test(p.number))) throw Error();
  const byNumber=new Map(source.pins.map(p=>[p.number,p]));
  const numbers=new Set(part.pins.map(p=>p.number));
  let missing=0, same=0, different=0, markedWithNamedNet=0;
  for(const p of part.pins) {
    const peer=byNumber.get(p.number);
    if(!peer){missing++;continue;}
    if(peer.name===p.name) same++; else different++;
    if(p.no_connected===true && peer.net!=='') markedWithNamedNet++;
  }
  // ENET properties don't establish the library namespace or effective revision.
  const relation=(ref:{uuid:string}|null, raw:unknown)=>
    !ref || !id(raw) ? 'unknown' : ref.uuid===raw ? 'equal-uuid' : 'different-uuid';
  const refs='bindings' in receipt ? receipt.bindings : undefined;
  return {...(refs ? {bindings:{device:relation(refs.device,source.props.Device),
    symbol:relation(refs.symbol,source.props.Symbol),footprint:relation(refs.footprint,source.props.Footprint)}} : {}),
    scope:'uid-designator-candidate',source_sha256:report.source_sha256,
    enet_numbers:byNumber.size,instances_missing_in_enet:missing,
    enet_numbers_missing_in_selection:source.pins.filter(p=>!numbers.has(p.number)).length,
    matching_names:same,different_names:different,marked_with_named_net:markedWithNamedNet,
    common_revision:'unknown',same_project:'unknown',physical_mapping:'not-run'};
}
async function main(){
  const paired=process.argv[2]==='--compare-enet';
  if(process.argv.length!==(paired?3:2)) throw Error();
  const chunks:Buffer[]=[];
  let size=0;
  for await(const chunk of process.stdin){
    size+=chunk.length;
    if(size>(paired?10:1)*1024*1024) throw Error();
    chunks.push(chunk);
  }
  const input=parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  const envelope=input as {receipt:unknown;enet:string};
  if(paired && !isDeepStrictEqual(Object.keys(envelope).sort(),['enet','receipt'])) throw Error();
  const raw=paired?envelope.receipt:input;
  const receipt=projectReceipt(raw);
  if(!isDeepStrictEqual(raw,receipt)) throw Error();
  const {pins}=receipt.component;
  const comparison=paired?compare(receipt,envelope.enet):null;
  console.log(JSON.stringify({schema_version:1,state:'candidate-checked',host_authenticated:false,
    canonical_sha256:createHash('sha256').update(JSON.stringify(receipt)).digest('hex'),
    pin_instances:pins.length,distinct_numbers:new Set(pins.map(p=>p.number)).size,
    no_connected:{marked:pins.filter(p=>p.no_connected===true).length,
      unmarked:pins.filter(p=>p.no_connected===false).length,unknown:pins.filter(p=>p.no_connected===null).length},
    comparison,revision_authority:'unknown',engineering_verified:false}));
}
main().catch(()=>{console.error('{"state":"rejected","engineering_verified":false}');process.exitCode=1;});
