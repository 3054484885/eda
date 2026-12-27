import {observeNativeE5ArchiveTree,observeNativeE5Coverage,observeNativeE5FootprintClaims,observeNativeE5PageCensus,observeNativeE5ProjectTree,observeNativeE5WireTrace} from './native-e5-endpoint-readback.js';
import {focusSourceConflicts} from './source-coverage.js';
import {parseStrictJson} from './probe.js';
import {observeNativeE5Layouts,observeNativeE5Pair} from './native-e5-endpoint-readback.js';

// Stdout only. The native run stays immutable, including on repeated replays.
async function main() {
  const [run,...extra]=process.argv.slice(2);
  if(run&&(extra[0]==='--paired-run'||extra[0]==='--binding-declarations'||extra[0]==='--binding-names')&&extra.length===2&&extra[1]){
    console.log(JSON.stringify(await observeNativeE5Pair(run,extra[1],extra[0]==='--binding-names'?'names':extra[0]==='--binding-declarations')));
    return;
  }
  if(run&&(extra[0]==='--boundary-claims'||extra[0]==='--selected-claims')&&extra.length===2&&extra[1]&&extra[1].length<=32768){
    console.log(JSON.stringify(await observeNativeE5FootprintClaims(run,parseStrictJson(extra[1]),extra[0]==='--selected-claims'?'selected':'boundary')));
    return;
  }
  const options=['--conflicts','--wire-trace','--wire-claims','--label-contacts','--canvas-comparison','--layouts','--layout-channels','--project-tree','--archive-tree','--archive-geometry','--archive-design','--page-census','--footprint-claims'];
  if(!run||extra.length>1||(extra.length===1&&!options.includes(extra[0]!)))
    throw Error('Expected one canonical native D: run root and optional '+options.join(' or ')+' or --paired-run|--binding-declarations|--binding-names <D: paired root> or --boundary-claims|--selected-claims <JSON primitive IDs>');
  if(extra[0]?.startsWith('--archive-')){
    console.log(JSON.stringify(await observeNativeE5ArchiveTree(run,extra[0]==='--archive-design'?'design':extra[0]==='--archive-geometry')));
    return;
  }
  if(extra[0]==='--footprint-claims'){
    console.log(JSON.stringify(await observeNativeE5FootprintClaims(run)));
    return;
  }
  if(extra[0]==='--page-census'){
    console.log(JSON.stringify(await observeNativeE5PageCensus(run)));
    return;
  }
  if(extra[0]==='--layouts'||extra[0]==='--layout-channels'){
    console.log(JSON.stringify(await observeNativeE5Layouts(run,extra[0]==='--layout-channels')));
    return;
  }
  if(extra[0]==='--project-tree'){
    console.log(JSON.stringify(await observeNativeE5ProjectTree(run)));
    return;
  }
  if(extra[0]&&['--wire-trace','--canvas-comparison','--wire-claims','--label-contacts'].includes(extra[0])){
    const mode=extra[0]==='--label-contacts'?'labels':extra[0]==='--wire-claims'?'claims':extra[0]==='--canvas-comparison';
    console.log(JSON.stringify(await observeNativeE5WireTrace(run,mode)));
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
