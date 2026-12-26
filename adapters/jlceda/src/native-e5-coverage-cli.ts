import {observeNativeE5ArchiveTree,observeNativeE5Coverage,observeNativeE5ProjectTree,observeNativeE5WireTrace} from './native-e5-endpoint-readback.js';
import {focusSourceConflicts} from './source-coverage.js';

// Stdout only. The native run stays immutable, including on repeated replays.
async function main() {
  const [run,...extra]=process.argv.slice(2);
  if(!run||extra.length>1||(extra.length===1&&!['--conflicts','--wire-trace','--project-tree','--archive-tree','--archive-geometry'].includes(extra[0]!)))
    throw Error('Expected one canonical native D: run root and optional --conflicts or --wire-trace or --project-tree or --archive-tree or --archive-geometry');
  if(extra[0]==='--archive-tree'||extra[0]==='--archive-geometry'){
    console.log(JSON.stringify(await observeNativeE5ArchiveTree(run,extra[0]==='--archive-geometry')));
    return;
  }
  if(extra[0]==='--project-tree'){
    console.log(JSON.stringify(await observeNativeE5ProjectTree(run)));
    return;
  }
  if(extra[0]==='--wire-trace'){
    console.log(JSON.stringify(await observeNativeE5WireTrace(run)));
    return;
  }
  const report=await observeNativeE5Coverage(run);
  const {artifact,provenance,lifecycle}=report;
  console.log(JSON.stringify(extra.length?{...focusSourceConflicts(report),artifact,provenance,lifecycle}:report));
}
main().catch((error:unknown)=>{
  console.error(JSON.stringify({state:'blocked',engineering_verified:false,error:error instanceof Error?error.message:String(error)}));
  process.exitCode=1;
});
