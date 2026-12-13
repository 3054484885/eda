import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {launchOwnedAssembly} from '../build/owned-assembly-launch.js';

test('formal launcher rejects non-D source before reserving output or starting host',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'assembly-launch-'));
 try {
  const out=path.join(root,'output');
  await assert.rejects(launchOwnedAssembly({sourceManifest:'C:/missing.eprj3',requestFile:root,runtimeRoot:root,outputRoot:out}),/D: path/);
  assert.equal(fs.existsSync(out),false);
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test('formal launcher refuses existing output without modifying source or output',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'assembly-existing-'));
 try {
  const source=path.join(root,'source.eprj3'),req=path.join(root,'request.json'),out=path.join(root,'output');
  fs.writeFileSync(source,'original');fs.writeFileSync(req,'{}');fs.mkdirSync(out);fs.writeFileSync(path.join(out,'keep'),'keep');
  await assert.rejects(launchOwnedAssembly({sourceManifest:source,requestFile:req,runtimeRoot:root,outputRoot:out}),/Fresh output/);
  assert.equal(fs.readFileSync(source,'utf8'),'original');assert.equal(fs.readFileSync(path.join(out,'keep'),'utf8'),'keep');
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});
