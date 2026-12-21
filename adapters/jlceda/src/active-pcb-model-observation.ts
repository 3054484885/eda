/** Read the exact RA6E2 H2 instance; serialized into the official host call. */
export async function observeRa6e2H2Model(api: any) {
  const component_primitive_id = '6e70fceab5db871c';
  const source_reference = '3a23733f0ee3481e9756e4311e8a6823|0819f05c4eef4c71ace90d822a990e87';
  const base = {schema_version:1,kind:'ra6e2-h2-model-observation',designator:'H2',component_primitive_id,
    source_reference,model_bytes:'unknown',source_revision_verified:false,engineering_verified:false,migration_authorized:false};
  const uuid = (s:unknown): s is string => typeof s==='string' && /^[a-f0-9]{32}$/u.test(s);
  const boundedName = (s:unknown) => typeof s==='string' && s.length<=256 ? s : null;
  const timeout = Symbol('timeout');
  const bounded = async (fn:()=>unknown) => {
    let timer:ReturnType<typeof setTimeout>|undefined;
    try { return await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(timeout),3500);
    })]); }
    finally { if (timer!==undefined) clearTimeout(timer); }
  };
  let phase = 'component';
  try {
    if (typeof api.pcb_PrimitiveComponent?.get!=='function') return {...base,phase,state:'api-unavailable'};
    const component:any = await bounded(()=>api.pcb_PrimitiveComponent.get(component_primitive_id));
    if (!component || component.getState_PrimitiveId()!==component_primitive_id || component.getState_Designator()!=='H2')
      return {...base,phase,state:'instance-not-confirmed'};
    phase='binding';
    if (typeof component.getState_Model3D!=='function') return {...base,phase,state:'api-unavailable'};
    const model=component.getState_Model3D();
    if (model==null) return {...base,phase,state:'binding-not-returned'};
    const [modelCandidate, libraryCandidate] = source_reference.split('|');
    // 4.1.128 returned the exact serialized pair in uuid and repeated the second member in libraryUuid.
    // Normalize only this known H2 pair; never split an arbitrary host string into a library query.
    const composite = model.uuid === source_reference && model.libraryUuid === libraryCandidate;
    const modelUuid = composite ? modelCandidate : model.uuid;
    if (!uuid(modelUuid) || !uuid(model.libraryUuid)) {
      const describe = (value:unknown) => ({
        form: uuid(value) ? 'uuid' : value === undefined ? 'undefined' : value === null ? 'null' :
          typeof value === 'string' ? (value.trim() ? 'other-string' : 'blank-string') : typeof value,
        source_candidate: value === source_reference.split('|')[0] ? 'model' :
          value === source_reference.split('|')[1] ? 'library' : value === source_reference ? 'full-source-reference' : null,
      });
      return {...base,phase,state:'binding-invalid',binding_shape:{
        returned_type:typeof model, model_uuid:describe(model.uuid), library_uuid:describe(model.libraryUuid),
      }};
    }
    const binding={model_uuid:modelUuid,library_uuid:model.libraryUuid,name:boundedName(model.name),
      encoding:composite ? 'exact-source-pair' : 'separate-fields'};
    // Treat serialized order as the expected roles for this fixture only; the SDK supplies the observed roles.
    if ([binding.model_uuid,binding.library_uuid].join('|')!==source_reference)
      return {...base,phase,state:'binding-reference-mismatch',binding};
    phase='library';
    if (typeof api.lib_3DModel?.get!=='function') return {...base,phase,state:'api-unavailable',binding};
    let record:any;
    try { record=await bounded(()=>api.lib_3DModel.get(binding.model_uuid,binding.library_uuid)); }
    catch (error) { return {...base,phase,state:error===timeout?'host-timeout':'host-error',binding}; }
    if (record==null) return {...base,phase,state:'library-item-not-returned',binding};
    if (record.uuid!==binding.model_uuid || record.libraryUuid!==binding.library_uuid)
      return {...base,phase,state:'library-item-mismatch',binding};
    return {...base,phase,state:'library-metadata-matched',binding,
      library_item:{model_uuid:binding.model_uuid,library_uuid:binding.library_uuid,name:boundedName(record.name)}};
  } catch(error) { return {...base,phase,state:error===timeout?'host-timeout':'host-error'}; }
}
