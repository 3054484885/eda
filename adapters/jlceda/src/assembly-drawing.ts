import {assembleModuleConnectivity, type AssemblyModule, type AssemblyBindings} from './module-assembly.js';
import {validateSchematicSourcePlan, type SchematicSourcePlan} from './schematic-source.js';
import {generateSchematicProject} from './schematic-project.js';
import {compareNativeSchematicToPlan} from './schematic-readback.js';

type Layout = Pick<SchematicSourcePlan,'symbols'|'components'|'title'|'namespace'> & {
  routes: Array<{netId:string;paths:[number,number][][]}>;
  stubLength:number;
};

// Prefer vertical runs so horizontal text does not overprint the wire.
function labelPoint(paths:[number,number][][]):[number,number]{
  let best:[number,number]|undefined,score=-1;
  for(const path of paths)for(let i=1;i<path.length;i++){
    const [x,y]=path[i-1]!,[u,v]=path[i]!;
    const length=Math.abs(u-x)+Math.abs(v-y);
    const rank=(x===u&&length>1?3000000:0)+length;
    if(rank>score){score=rank;best=[Math.floor((x+u)/2),Math.floor((y+v)/2)];}
  }
  if(!best)throw new Error('Missing boundary route segment');
  return best;
}

/** In-process inputs only. Geometry is a proposed drawing, not target library evidence. */
export function drawAssembly(modules:AssemblyModule[],bindings:AssemblyBindings,layout:Layout){
  const assembly=assembleModuleConnectivity(modules,bindings);
  const {components,nets,connections}=assembly.connectivity;
  if(!Number.isSafeInteger(layout.stubLength)||layout.stubLength<=0||layout.stubLength>1000000)
    throw new Error('Invalid boundary length');
  if(components.length!==layout.components.length||components.length>256||nets.length>256||layout.symbols.length>64)
    throw new Error('Incorrect or unsupported assembly inventory');
  const anchors=new Map<string,{x:number;y:number;rotation:number}>();
  const key=(id:string,pin:string)=>JSON.stringify([id,pin]);
  for(const c of components){
    const instance=layout.components.find(i=>i.id===c.id);
    const symbol=layout.symbols.find(s=>s.id===instance?.symbol);
    if(!instance||instance.designator!==c.ref||!symbol||symbol.pins.length!==c.pins.length||symbol.pins.length>128)
      throw new Error('Component or symbol inventory mismatch');
    for(const pin of c.pins){
      const p=symbol.pins.find(s=>s.number===pin.number&&s.name===pin.name);
      if(!p)throw new Error('Missing or renamed pin');
      anchors.set(key(c.id,p.number),{x:instance.x+p.x,y:instance.y+p.y,rotation:p.rotation});
    }
  }
  if(anchors.size!==connections.length)throw new Error('Open or NC pins require separate drawing support');
  const routes=new Map(layout.routes.map(r=>[r.netId,r.paths]));
  if(routes.size!==layout.routes.length)throw new Error('Duplicate route');
  const boundaries=bindings.nets.flatMap(binding=>{
    const m=modules.find(m=>m.id===binding.moduleId)!;
    return m.candidate.provenance.boundary_ports.filter(p=>p.netId===binding.netId).map(port=>({
      moduleId:m.id,targetNetId:binding.id,source:structuredClone(port)}));
  });
  const drawn=nets.map(net=>{
    const pins=connections.filter(c=>c.netId===net.id).map(c=>({component:c.componentId,pin:c.pinNumber}));
    if(pins.length===1){
      const peers=boundaries.filter(b=>b.targetNetId===net.id);
      if(peers.length!==1||!peers[0]!.source.external_pins.length)throw new Error('Missing unique external peer evidence');
      const pin=pins[0]!,a=anchors.get(key(pin.component,pin.pin))!;
      if(a.rotation!==0&&a.rotation!==180)throw new Error('Unsupported boundary pin orientation');
      const dx=a.rotation===0?-layout.stubLength:layout.stubLength;
      return {name:net.name,pins,boundary:'external-stub',paths:[[[a.x,a.y],[a.x+dx,a.y]]]};
    }
    const paths=routes.get(net.id);
    if(!paths)throw new Error('Missing multi-pin route');
    routes.delete(net.id);
    const external=boundaries.some(b=>b.targetNetId===net.id&&b.source.external_pins.length);
    return {name:net.name,pins,paths,...(external?{externalLabel:labelPoint(paths)}:{})};
  });
  if(routes.size)throw new Error('Unexpected route');
  const plan=validateSchematicSourcePlan({schema_version:1,kind:'jlceda-schematic-source-plan',unit:'0.01inch',y_axis:'up',
    namespace:layout.namespace,title:layout.title,components:layout.components,symbols:layout.symbols,nets:drawn});
  const project=generateSchematicProject(plan);
  const comparison=compareNativeSchematicToPlan(project.files['sch/Schematic1/P1.esch2']!,plan);
  return {plan,project,comparison,boundaries,assembly,host_write:'not-authorized-by-this-result',
    limits:['Wire labels are not hierarchical ports. No host, collision, library, electrical or PCB verification.']};
}
