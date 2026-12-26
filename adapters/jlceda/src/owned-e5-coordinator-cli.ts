import {readOwnedE5CoordinatorRequest,runOwnedE5Coordinator,runSealedPcbReader} from './owned-e5-coordinator.js';

async function main(){
  const paired=process.argv[2]==='--sealed-instance-pins'?'pins':process.argv[2]==='--sealed-netlist-file'?'file':process.argv[2]==='--sealed-netlists';
  const pad=!!paired||process.argv[2]==='--sealed-pcb';
  if(process.argv.length!==(pad?6:3))throw Error('Usage: node owned-e5-coordinator-cli.js [--sealed-pcb|--sealed-netlists|--sealed-netlist-file|--sealed-instance-pins] D:\\request.json [pcb_uuid saved_inventory_sha256]');
  const request=await readOwnedE5CoordinatorRequest(process.argv[pad?3:2]!);
  const result=pad ? await runSealedPcbReader(request,process.argv[4]!,process.argv[5]!,paired) : await runOwnedE5Coordinator(request);
  console.log(JSON.stringify({state:result.state,engineering_gate:result.engineering_gate,engineering_verified:false,
    output_root:result.request.output_root,comparison:result.declaration_comparison,netlists:result.netlists?.counts,instance_pins:result.netlists?.instance_pins?.summary,netlist_file:result.netlists?.netlist_file,error:result.error??null}));
  if(result.state!==(paired==='pins'?'instance-pins-candidate':paired==='file'?'netlist-file-candidate':paired?'paired-netlists-candidate':pad?'pcb-readback-candidate':'candidate-chain-observed'))process.exitCode=1;
}
main().catch((error:unknown)=>{console.error(JSON.stringify({state:'blocked',error:error instanceof Error?error.message:String(error)}));process.exitCode=1;});
