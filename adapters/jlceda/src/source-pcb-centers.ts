/** Source-to-kernel transport. Never infer copper contact from pad centers. */
import {extractPcbModule} from './source-pcb-module.js';
import type {BoundProject} from './source-context.js';

const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
// Preserve the shortest JSON decimal exactly at 0.0001 mil. Never round coordinates.
export function pcbCoordinateTicks(v:unknown):number|null{
 if(typeof v!=='number'||!Number.isFinite(v))return null;
 const match=/^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(v));
 if(!match)return null;
 let n=BigInt(match[2]!+(match[3]??''));
 const power=4+(Number(match[4]??0))-(match[3]?.length??0);
 if(power>=0){if(power>20)return v===0?0:null;n*=10n**BigInt(power);}
 else{if(power< -320)return null;const d=10n**BigInt(-power);if(n%d!==0n)return null;n/=d;}
 if(match[1])n=-n;
 return n< -1000000000n||n>1000000000n?null:Number(n);
}
const scaled=pcbCoordinateTicks;
export function preparePcbCenters(project:BoundProject,pcbUuid:string,componentIds:unknown,profile:unknown){
 return prepareCenters(project,pcbUuid,componentIds,profile,false);
}
export function prepareFixedCenters(project:BoundProject,pcbUuid:string,componentIds:unknown,profile:unknown){
 return prepareCenters(project,pcbUuid,componentIds,profile,true);
}
function prepareCenters(project:BoundProject,pcbUuid:string,componentIds:unknown,profile:unknown,fixed:boolean){
 if(!object(profile)||Object.keys(profile).length!==3||profile.schema_version!==1||
   profile.convention!=='top-origin-plus-ccw-local'||typeof profile.evidence!=='string'||!profile.evidence.trim()||profile.evidence.length>8192)
  throw new Error('Explicit PCB transform convention and evidence required');
 const module=extractPcbModule(project,pcbUuid,componentIds);
 const pads:Array<{id:string;net:string;origin:number[];local:number[];rotation:number;mirror_x:boolean;layer:number}>=[];
 const unsupported:Array<{id:string;issues:string[]}>=[];
 const padSources=[];
 for(const c of module.components){
  const d=c.component.data??{},x=scaled(d.x),y=scaled(d.y);
  const issues:string[]=[];
  if(x===null||y===null)issues.push('unsupported-instance-coordinate');
  if(d.layerId!==1)issues.push('non-top-instance');
  if(typeof d.angle!=='number'||!Number.isInteger(d.angle)||d.angle%90!==0||Math.abs(d.angle)>3600)issues.push('non-cardinal-angle');
  const known=new Set(['partitionId','groupId','layerId','x','y','angle','attrs','locked','zIndex','footprintPrimitives','specialColor','pinSwap','pinSwapInfo']);
  if(Object.keys(d).some(k=>!known.has(k)))issues.push('uninterpreted-instance-field');
  const emptyClasses=fixed&&d.pinSwap===false&&object(d.pinSwapInfo)&&Object.values(d.pinSwapInfo).every(v=>
    object(v)&&Object.keys(v).length===2&&v.pinClass===''&&v.differentialPairClass==='');
  if((Object.hasOwn(d,'pinSwap')&&d.pinSwap!==false)||
    (Object.hasOwn(d,'pinSwapInfo')&&!emptyClasses&&(!object(d.pinSwapInfo)||Object.keys(d.pinSwapInfo).length)))issues.push('uninterpreted-pin-swap');
  const library=module.library_documents.find(l=>l.document.uuid===c.footprint.reference.value);
  const canvases=library?.document.atoms.filter(a=>!a.deleted&&a.type==='CANVAS')??[];
  if(canvases.length!==1||canvases[0]!.data?.originX!==0||canvases[0]!.data?.originY!==0)issues.push('unproved-footprint-origin');
  if(c.footprint.state!=='observed'||!c.pads.length)issues.push('unresolved-pad-inventory');
  if(issues.length)unsupported.push({id:c.component.id,issues});
  for(const p of c.pads){
   const id=JSON.stringify([c.component.id,p.atom.id]),q=p.atom.data??{},px=scaled(q.centerX),py=scaled(q.centerY);
   const problems=[...issues];
   if(px===null||py===null)problems.push('unsupported-local-coordinate');
   if(q.layerId!==1&&!(fixed&&q.layerId===12))problems.push('non-top-template-pad');
   if(!fixed&&p.state!=='named-declaration')problems.push(p.state);
   if(!fixed&&module.unresolved.some(u=>'pad_id' in u&&u.component_id===c.component.id&&u.pad_id===p.atom.id))problems.push('unresolved-pad-identity');
   const overrides=module.remaining_board_atoms.filter(a=>a.atom.data?.parentId===c.component.id||a.atom.data?.parentId===c.component.id+'-'+p.atom.id);
   if(overrides.length)problems.push('uninterpreted-instance-pad-override');
   padSources.push({id,component:c.source,pad:p.source,number:p.number,declarations:p.declarations,issues:problems});
   if(problems.length)unsupported.push({id,issues:problems});
   else pads.push({id,net:fixed?'':p.declarations[0]!.net_name,origin:[x!,y!],local:[px!,py!],
    rotation:((d.angle as number)%360+360)%360,mirror_x:false,layer:1});
  }
 }
 const endpoints:Array<{id:string;net:string;point:number[];layer:number}>=[],endpointSources=[];
 for(const n of fixed?[]:module.net_context)for(const a of n.atoms){
  if(a.atom.type!=='LINE')continue;
  const d=a.atom.data??{},coords=[d.startX,d.startY,d.endX,d.endY].map(scaled);
  if(coords.some(x=>x===null)||!Number.isInteger(d.layerId)||Number(d.layerId)<1||Number(d.layerId)>4096){
   unsupported.push({id:a.atom.id,issues:['unsupported-line-endpoints']});continue;
  }
  for(const end of [0,1]){
   const id=JSON.stringify([a.atom.id,end]);
   endpoints.push({id,net:n.name,point:coords.slice(end*2,end*2+2) as number[],layer:d.layerId as number});
   endpointSources.push({id,source:a.source,end:end===0?'start':'end'});
  }
 }
 if(pads.length>4096||endpoints.length>8192)throw new Error('PCB center transport budget exceeded');
 return {schema_version:1,kind:fixed?'jlceda-fixed-geometry-only':'jlceda-source-pcb-center-preparation',module,profile:structuredClone(profile),
  request:{schema_version:1,unit:'pcb-mil-1e-4',frame:'explicit-cartesian',tolerance:2,pads,endpoints},
  pad_sources:padSources,endpoint_sources:endpointSources,unsupported,
  summary:{selected_components:module.components.length,observed_pads:padSources.length,supported_pad_centers:pads.length,
   supported_line_endpoints:endpoints.length,unsupported_entries:unsupported.length},
  assessment:{coordinate_convention:'caller-candidate-not-host-verified',copper_contact:'not-computed',
   layer_coverage:'top-pad-centers-only',host_write:'not-run'},
  limits:['Explicit top-side, zero-library-origin, cardinal-rotation candidate convention only. No inferred bottom mirroring or instance overrides.',
   'Coordinates must exactly fit 0.0001 mil integers. Tolerance is 0.0002 mil Euclidean center-to-endpoint distance, not pad copper tolerance.',
   'Near/exact center-to-line-endpoint agreement supports only this sample convention. It is not complete copper contact, connectivity, module boundary or DRC.',
   'Non-LINE copper remains in the embedded source module; missing hits do not establish open circuits. No geometry clipping or host migration.']};
}
