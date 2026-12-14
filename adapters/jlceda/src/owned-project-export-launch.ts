/** Read-only official project export using the isolated complete-project supervisor. */
import {launchOwnedAssembly} from './owned-assembly-launch.js';

const [sourceManifest, requestFile, runtimeRoot, outputRoot, ...extra] = process.argv.slice(2);
if (!sourceManifest || !requestFile || !runtimeRoot || !outputRoot || extra.length) {
  console.error('Usage: node owned-project-export-launch.js SOURCE.eprj3 REQUEST.json RUNTIME_ROOT FRESH_OUTPUT_ROOT');
  process.exitCode = 1;
} else {
  launchOwnedAssembly({sourceManifest, requestFile, runtimeRoot, outputRoot, operation: 'project-export'}).then(result => {
    console.log(JSON.stringify({status: result.status, error: result.error, output: outputRoot, pid: result.pid, source_unchanged: result.source_unchanged}));
    // As with library export, 2 means a captured archive awaiting verification.
    process.exitCode = result.status === 'project-archive-exported-unverified' ? 2 : 1;
  }).catch(error => {console.error(error.message);process.exitCode = 1;});
}
