/** Active-editor source is an observation. The SDK does not attest a saved project revision. */
export type ActiveDocumentSourceRequest = {
  side: 'schematic' | 'pcb'; project_uuid: string; document_uuid: string; tab_id: string;
};
type Identity = ActiveDocumentSourceRequest & {document_type: 1 | 3};
export type ActiveDocumentSourceObservation = Identity & {schema_version: 1; kind: 'active-document-source'} & (
  {state: 'value'; source: string; byte_length: number} |
  {state: 'unsupported' | 'undefined' | 'empty' | 'error' | 'oversized'}
);

/** Self-contained when compiled and serialized into the official renderer context. */
export async function observeActiveDocumentSource(eda: any, request: ActiveDocumentSourceRequest): Promise<ActiveDocumentSourceObservation> {
  const id=(v: unknown) => typeof v==='string' && /^(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})$/u.test(v);
  if (!request || (request.side!=='schematic' && request.side!=='pcb') || !id(request.project_uuid) || !id(request.document_uuid) ||
      typeof request.tab_id!=='string' || !request.tab_id.trim() || request.tab_id.trim()!==request.tab_id ||
      request.tab_id.length>256 || /[\x00-\x1f\x7f]/u.test(request.tab_id)) throw Error('Invalid active document source request');
  const {side,project_uuid,document_uuid,tab_id}=request;
  const document_type=side==='schematic'?1:3;
  const basis={schema_version:1 as const,kind:'active-document-source' as const,side,project_uuid,document_uuid,tab_id,document_type} as const;
  const timeout=Symbol('document-source-deadline');
  const call=async <T>(fn:()=>T|Promise<T>):Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([Promise.resolve().then(fn),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(timeout),5000);})]);
    } finally {if(timer!==undefined)clearTimeout(timer);}
  };
  const checkIdentity=async()=>{
    let doc: any;
    try {doc=await call(()=>eda.dmt_SelectControl.getCurrentDocumentInfo());}
    catch {throw Error('Active source document identity unavailable');}
    if(doc?.uuid!==document_uuid || doc.parentProjectUuid!==project_uuid || doc.documentType!==document_type || doc.tabId!==tab_id)
      throw Error('Active source document identity changed');
  };
  await checkIdentity();
  const manager=eda.sys_FileManager;
  let observation: ActiveDocumentSourceObservation;
  if(typeof manager?.getDocumentSource!=='function') observation={...basis,state:'unsupported'};
  else {
    const maxBytes=4*1024*1024;
    try {
      const source: unknown=await call(()=>manager.getDocumentSource());
      if(source===undefined) observation={...basis,state:'undefined'};
      else if(typeof source!=='string') observation={...basis,state:'error'};
      else if(!source.length) observation={...basis,state:'empty'};
      else if(source.length>maxBytes) observation={...basis,state:'oversized'};
      else {
        const byte_length=new TextEncoder().encode(source).byteLength;
        observation=byte_length>maxBytes?{...basis,state:'oversized'}:{...basis,state:'value',source,byte_length};
      }
    } catch (error) {
      // A pending call cannot be cancelled. Reject a timeout so the owner stops the run.
      if(error===timeout) throw Error('Active document source read timed out; not retried');
      observation={...basis,state:'error'};
    }
  }
  await checkIdentity();
  return observation;
}

export function buildActiveDocumentSourceScript(request: ActiveDocumentSourceRequest) {
  const args=JSON.stringify(request).replace(/[\u2028\u2029]/gu,c=>`\\u${c.charCodeAt(0).toString(16)}`);
  return `return await (${observeActiveDocumentSource.toString()})(eda, ${args});`;
}
