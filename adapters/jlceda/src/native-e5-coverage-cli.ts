import {observeNativeE5Coverage} from './native-e5-endpoint-readback.js';

// Stdout only. The native run stays immutable, including on repeated replays.
async function main() {
  const [run,...extra]=process.argv.slice(2);
  if(!run||extra.length)throw Error('Expected one canonical native D: run root');
  console.log(JSON.stringify(await observeNativeE5Coverage(run)));
}
main().catch((error:unknown)=>{
  console.error(JSON.stringify({state:'blocked',engineering_verified:false,error:error instanceof Error?error.message:String(error)}));
  process.exitCode=1;
});
