import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {parseStrictJson} from './probe.js';
import {observeNativeE5EndpointReadback} from './native-e5-endpoint-readback.js';

async function main(){
  const [run,selection,...extra]=process.argv.slice(2);
  if(!run||!selection||selection.length>32768||extra.length)throw Error('Expected native D: run root and JSON primitive ID array');
  const result=await observeNativeE5EndpointReadback(run,parseStrictJson(selection));
  const output=path.join(run,'native-endpoint-readback.json');
  await writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({state:result.state,engineering_gate:result.engineering_gate,engineering_verified:false,
    summary:result.pin_pad_net_candidates.summary,blockers:result.blockers,output}));
}
main().catch((error:unknown)=>{console.error(JSON.stringify({state:'blocked',engineering_verified:false,error:error instanceof Error?error.message:String(error)}));process.exitCode=1;});
