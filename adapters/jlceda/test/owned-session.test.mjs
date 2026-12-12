import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,access} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {createServer as tcpServer} from 'node:net';
import {fileURLToPath} from 'node:url';
import {startOwnedSession} from '../build/owned-session.js';
const repo=fileURLToPath(new URL('../../../',import.meta.url));
const binary='D:/easyeda-agent/bin/easyeda.exe';
const binarySha256='c46fc5475a307eacdeb5d48bc64bf3d489fe1f08b4c7aa1fee3be0967c762492';
const nativeAvailable=process.platform==='win32'&&await access(binary).then(()=>true,()=>false);
async function freePort(){const s=tcpServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test('owned bridge binds its own identity and exits by EOF without reporting editor success',{skip:!nativeAvailable},async()=>{
 const base=await mkdtemp(join(resolve(repo,'.runtime'),'owned-session-test-'));
 let session;
 try{
  session=await startOwnedSession({binary,binarySha256,stateDirectory:join(base,'state'),port:await freePort()});
  assert.equal(session.health.pid,session.pid);assert.equal(session.health.lifecycle.ownerId,session.ownerId);
  assert.equal(session.hostState,'no-editor-connection');assert.deepEqual(session.health.windows,[]);
  assert.equal((await session.readHealth()).lifecycle.ownerId,session.ownerId);
  const stopped=await session.stop();assert.equal(stopped.state,'exited');assert.equal(stopped.code,0);assert.equal(stopped.forced,false);
  assert.deepEqual(await session.stop(),stopped);
  await assert.rejects(session.readHealth(),/not running/);
  assert.ok((await readFile(join(base,'state','daemon.log'),'utf8')).length>0);
 }finally{await session?.stop();await rm(base,{recursive:true,force:true});}
});
test('occupied listener is neither adopted nor terminated; binary and path failures reject',{skip:!nativeAvailable},async()=>{
 const base=await mkdtemp(join(resolve(repo,'.runtime'),'owned-refusal-test-'));
 const server=createServer((_req,res)=>res.end(JSON.stringify({service:'easyeda-agent',pid:process.pid,version:'fake',windows:[],lifecycle:{mode:'stdin',ownerId:'other',instanceId:'other'}})));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
 try{
  await assert.rejects(startOwnedSession({binary,binarySha256,stateDirectory:join(base,'occupied'),port}),/not this owned|exited before/);
  assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status,200);
  await assert.rejects(startOwnedSession({binary,binarySha256:'0'.repeat(64),stateDirectory:join(base,'bad-hash'),port}),/identity mismatch/);
  await assert.rejects(startOwnedSession({binary,binarySha256,stateDirectory:'C:/forbidden-session',port}),/D: path/);
  await assert.rejects(startOwnedSession({binary,binarySha256,stateDirectory:base,port}),/EEXIST/);
 }finally{await new Promise(r=>server.close(r));await rm(base,{recursive:true,force:true});}
});
