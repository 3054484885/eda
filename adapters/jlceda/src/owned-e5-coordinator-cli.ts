import {pairModes,pairSpec} from './pair-modes.cjs';
import {readOwnedE5CoordinatorRequest,runOwnedE5Coordinator,runSealedPcbReader} from './owned-e5-coordinator.js';

async function main(){
  const paired=pairModes.find(m=>m.flag===process.argv[2])?.key??false;
  const pad=!!paired||process.argv[2]==='--sealed-pcb';
  if(process.argv.length!==(pad?6:3))throw Error('Usage: node owned-e5-coordinator-cli.js [--sealed-pcb|'+pairModes.map(m=>m.flag).join('|')+'] D:\\request.json [pcb_uuid saved_inventory_sha256]');
  const request=await readOwnedE5CoordinatorRequest(process.argv[pad?3:2]!);
  const result=pad ? await runSealedPcbReader(request,process.argv[4]!,process.argv[5]!,paired) : await runOwnedE5Coordinator(request);
  console.log(JSON.stringify({state:result.state,engineering_gate:result.engineering_gate,engineering_verified:false,
    output_root:result.request.output_root,comparison:result.declaration_comparison,bindings:result.bindings?.summary,
    placement:result.bindings?.placement_summary,unit_pins:result.bindings?.unit_pins?.summary,
    netlists:result.netlists?.counts,census:result.netlists?.census?.summary,instance_pins:result.netlists?.instance_pins?.summary,netlist_file:result.netlists?.netlist_file,
    ipc_observation:result.ipc_observation,error:result.error??null}));
  if(result.state!==(pairSpec(paired)?.state??(pad?'pcb-readback-candidate':'candidate-chain-observed')))process.exitCode=1;
}
main().catch((error:unknown)=>{console.error(JSON.stringify({state:'blocked',error:error instanceof Error?error.message:String(error)}));process.exitCode=1;});
