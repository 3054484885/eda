import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEnetScope } from '../build/enet-scope-experiment.js';

const pages = ['p1','p2','p3'].map((page,i) => ({ page, board: i === 2 ? 'b2' : 'b1', net: 'n'+i,
  terminals:[{uid:'a'+i,pin:'1'},{uid:'b'+i,pin:'2'}] }));
const component = (uid,pin,net) => ({props:{'Unique ID':uid},pinInfoMap:{[pin]:{number:pin,name:'P',net}}});
const captures = groups => pages.map(({page},i) => ({activePage:page,enet:JSON.stringify({version:'2.0.0',
  designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},components:Object.fromEntries(groups[i].flatMap(j =>
    pages[j].terminals.map(({uid,pin}) => [uid,component(uid,pin,pages[j].net)])))})}));
const edit = (matrix, editComponents) => { const enet = JSON.parse(matrix[0].enet); editComponents(enet.components); matrix[0].enet = JSON.stringify(enet); return matrix; };

for (const [mode, groups] of [['active-page',[[0],[1],[2]]],['active-board',[[0,1],[0,1],[2]]],['project',[[0,1,2],[0,1,2],[0,1,2]]]]) {
  test('distinguishes '+mode, () => {
    const report = classifyEnetScope(pages,captures(groups));
    assert.equal(report.observation,mode);
    assert.equal(report.revision_authority,'unknown');
    assert.ok(report.captures.every(c => /^[a-f0-9]{64}$/.test(c.source_sha256)));
  });
}

test('rejects stale, incomplete or mixed capture matrices', () => {
  assert.equal(classifyEnetScope(pages,captures([[0],[0],[0]])).reason,'missing-active-control');
  assert.equal(classifyEnetScope(pages,captures([[0],[1],[2]]).slice(0,2)).reason,'incomplete-capture-matrix');
  assert.equal(classifyEnetScope(pages,captures([[0],[0,1],[2]])).reason,'unclassified-capture-matrix');
});

test('rejects partial markers, extra endpoints and unauthenticated component keys', () => {
  const samples = [cs => { delete cs.a0; }, cs => { cs.other = component('other','1','n0'); }, cs => { delete cs.a0.props['Unique ID']; },
    cs => { delete cs.a0; delete cs.b0; cs.other = component('other','1','n0'); }];
  for (const mutate of samples) assert.equal(classifyEnetScope(pages,edit(captures([[0],[1],[2]]),mutate)).reason,'inconsistent-marker');
});

test('requires distinct marker UIDs and an observed ENET profile', () => {
  assert.equal(classifyEnetScope([pages[0],pages[1],{...pages[2],terminals:pages[1].terminals}],captures([[0],[1],[2]])).reason,'invalid-marker-design');
  const matrix = captures([[0],[1],[2]]); matrix[0].enet = '{"version":"1"}';
  assert.equal(classifyEnetScope(pages,matrix).reason,'invalid-enet');
});

import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

test('CLI reads relative capture paths, fingerprints the exact bytes and rejects bad inputs', () => {
  const dir = mkdtempSync(join(tmpdir(),'enet-scope-')), files = [];
  const write = (name,value) => { const path = join(dir,name); if (!files.includes(path)) files.push(path); writeFileSync(path,value); return path; };
  try {
    const source = captures([[0],[1],[2]]);
    const manifest = {schema_version:1,pages,captures:source.map(({activePage,enet},i) => {
      const enetFile = `${i}.enet`; write(enetFile,i === 0 ? '\uFEFF'+enet : enet); return {activePage,enetFile};
    })};
    const input = write('manifest.json',JSON.stringify(manifest));
    const run = () => spawnSync(process.execPath,[fileURLToPath(new URL('../enet-scope-experiment.mjs',import.meta.url)),input],{encoding:'utf8'});
    const success = run();
    assert.equal(success.status,0,success.stderr);
    assert.equal(JSON.parse(success.stdout).captures[0].source_sha256,createHash('sha256').update('\uFEFF'+source[0].enet).digest('hex'));
    write('1.enet',source[0].enet);
    assert.equal(run().status,1);
    write('manifest.json','{"schema_version":1,"schema_version":1}');
    assert.equal(run().status,2);
  } finally { for (const file of files) unlinkSync(file); rmdirSync(dir); }
});
