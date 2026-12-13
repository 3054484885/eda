/** Fixed read-only library export, sharing the D-only complete-project supervisor. */
import {launchOwnedAssembly} from './owned-assembly-launch.js';
const args = process.argv.slice(2);
if (args.length !== 4) throw Error('Usage: node owned-library-export-launch.js SOURCE.eprj3 REQUEST.json RUNTIME_ROOT FRESH_OUTPUT_ROOT');
launchOwnedAssembly({sourceManifest: args[0]!, requestFile: args[1]!, runtimeRoot: args[2]!, outputRoot: args[3]!, operation: 'library-export'}).then(r => {
  console.log(JSON.stringify({status: r.status, error: r.error, output: args[3], pid: r.pid, source_unchanged: r.source_unchanged}));
  process.exitCode = r.status === 'device-library-exported-unverified' ? 2 : 1;
}).catch(error => {console.error(error.message);process.exitCode = 1;});
