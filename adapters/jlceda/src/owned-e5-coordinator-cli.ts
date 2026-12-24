import {readOwnedE5CoordinatorRequest,runOwnedE5Coordinator} from './owned-e5-coordinator.js';

async function main(){
  if(process.argv.length!==3)throw Error('Usage: node owned-e5-coordinator-cli.js D:\\request.json');
  const result=await runOwnedE5Coordinator(await readOwnedE5CoordinatorRequest(process.argv[2]!));
  console.log(JSON.stringify({state:result.state,engineering_gate:result.engineering_gate,engineering_verified:false,
    output_root:result.request.output_root,error:result.error??null}));
  if(result.state!=='candidate-chain-observed')process.exitCode=1;
}
main().catch((error:unknown)=>{console.error(JSON.stringify({state:'blocked',error:error instanceof Error?error.message:String(error)}));process.exitCode=1;});
