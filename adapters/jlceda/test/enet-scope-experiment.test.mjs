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

test('does not classify a partly pinned project matrix', () => {
  const matrix = captures([[0],[1],[2]]);
  for (const [i,capture] of matrix.entries())
    capture.enet = JSON.stringify({...JSON.parse(capture.enet),projectId:i === 0 ? 'expected' : 'other'});
  matrix[0].expectedProject = 'expected';
  assert.equal(classifyEnetScope(pages,matrix).reason,'invalid-project-identity');
});

import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync, readdirSync } from 'node:fs';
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
    const setProject = (i, projectId) => write(`${i}.enet`, JSON.stringify({...JSON.parse(source[i].enet), projectId}));
    for (const i of [0,1,2]) setProject(i,'fixture-project');
    assert.equal(run().status,0);
    for (const [projectId, reason] of [['foreign','project-identity-mismatch'], [undefined,'project-identity-mismatch'],
      [null,'invalid-project-identity'], [41,'invalid-project-identity']]) {
      setProject(1,projectId);
      const rejected = run();
      assert.equal(rejected.status,1,rejected.stderr);
      assert.equal(JSON.parse(rejected.stdout).reason,reason);
    }
    setProject(1,'fixture-project');
    write('manifest.json',JSON.stringify({...manifest,project_uuid:'expected-other'}));
    assert.equal(JSON.parse(run().stdout).reason,'project-identity-mismatch');
    write('manifest.json',JSON.stringify({...manifest,project_uuid:'fixture-project'}));
    const pinned = run();
    assert.equal(pinned.status,0,pinned.stderr);
    const pinnedReport = JSON.parse(pinned.stdout);
    assert.equal(pinnedReport.input_binding,'caller-input');
    assert.equal(pinnedReport.revision_authority,'unknown');
    write('manifest.json',JSON.stringify({...manifest,project_uuid:null}));
    assert.equal(run().status,2);
    write('manifest.json',JSON.stringify(manifest));
    write('1.enet',source[0].enet);
    assert.equal(run().status,1);
    write('manifest.json','{"schema_version":1,"schema_version":1}');
    assert.equal(run().status,2);
  } finally { for (const file of files) unlinkSync(file); rmdirSync(dir); }
});

test('receipt input rejects cross-page, cross-run, cross-inventory and changed captured bytes', () => {
  const dir = mkdtempSync(join(tmpdir(),'enet-receipt-')), cleanup = [];
  const write = (path,value) => { if (!cleanup.includes(path)) cleanup.push(path); writeFileSync(path,value); };
  const hash = data => createHash('sha256').update(data).digest('hex');
  const project_uuid = 'fixture-project', inventory_sha256 = hash('inventory');
  const manifest = {schema_version:2, project_uuid, inventory_sha256, pages, captures:[]};
  try {
    const archive = 'opaque test archive';
    const receipts = captures([[0,1],[0,1],[2]]).map(({activePage,enet},i) => {
      const sub = mkdtempSync(join(dir,`${i}-`)); cleanup.push(sub);
      const parsed = JSON.parse(enet); const bytes = JSON.stringify({...parsed, projectId:project_uuid});
      const receipt = {status:'scoped-project-archive-and-enet-observed',process_exit_code:0,
        project_bytes_unchanged:true,revision_authority:'unknown',atomic_snapshot:false,enet_page_scope:'unknown',
        archive_scope:'project-export',engineering_verified:false,enet_byte_encoding:'utf-8-of-host-returned-string',
        project_uuid,inventory_sha256,engine_sha256:hash('engine'),page_uuid:activePage,board_uuid:pages[i].board,
        schematic_uuid:'schematic',enet_context_tab_id:'tab',session_id:'session',owned_host_session_id:'owner',
        renderer_id:1,supervisor_run_id:`run-${i}`,invocation_id:`invocation-${i}`,
        archive_bytes:Buffer.byteLength(archive),archive_sha256:hash(archive),enet_bytes:Buffer.byteLength(bytes),
        enet_sha256:hash(bytes),enet_component_count:Object.keys(parsed.components).length};
      const path = join(sub,'supervisor-result.json');
      write(path,JSON.stringify(receipt)); write(join(sub,'project-archive.epro2'),archive); write(join(sub,'project-netlist.enet'),bytes);
      manifest.captures.push({activePage,receiptFile:path});
      return {path,receipt,sub,bytes};
    });
    const input = join(dir,'manifest.json'); write(input,JSON.stringify(manifest));
    const run = () => spawnSync(process.execPath,[fileURLToPath(new URL('../enet-scope-experiment.mjs',import.meta.url)),input],{encoding:'utf8'});
    const success = run(); assert.equal(success.status,0,success.stderr);
    const report = JSON.parse(success.stdout);
    assert.equal(report.observation,'active-board'); assert.equal(report.input_binding,'receipt-byte-match');
    assert.equal(report.revision_authority,'unknown'); assert.equal(report.receipt_digests.length,3);
    const {path,receipt,sub,bytes} = receipts[0];
    for (const patch of [{page_uuid:'p2'}, {board_uuid:'b2'}, {supervisor_run_id:'run-1'}, {inventory_sha256:hash('different')},
      {enet_component_count:999}, {engine_sha256:hash('different')}]) {
      write(path,JSON.stringify({...receipt,...patch})); assert.equal(run().status,2);
    }
    const swapped = bytes.replace(project_uuid,'fixture-project-other');
    write(join(sub,'project-netlist.enet'),swapped);
    write(path,JSON.stringify({...receipt,enet_bytes:Buffer.byteLength(swapped),enet_sha256:hash(swapped)}));
    assert.match(run().stderr,/project identity/);
    write(path,JSON.stringify(receipt)); assert.match(run().stderr,/project-netlist.enet/);
    write(join(sub,'project-netlist.enet'),bytes); write(join(sub,'project-archive.epro2'),archive+'changed');
    assert.match(run().stderr,/project-archive.epro2/);

    // Launcher hashes the absolute project copy path, so every isolated
    // invocation has a different host ID even for the same frozen bytes.
    write(join(sub,'project-archive.epro2'),archive);
    const isolated = {schema_version:3, inventory_sha256, pages, captures:[]};
    for (const [i, item] of receipts.entries()) {
      const expectedProjectUuid = hash(`isolated-input-${i}`);
      const enet = JSON.stringify({...JSON.parse(item.bytes), projectId:expectedProjectUuid});
      write(join(item.sub,'project-netlist.enet'),enet);
      write(item.path,JSON.stringify({...item.receipt,project_uuid:expectedProjectUuid,
        enet_bytes:Buffer.byteLength(enet),enet_sha256:hash(enet)}));
      isolated.captures.push({...manifest.captures[i],expectedProjectUuid});
    }
    write(input,JSON.stringify(isolated));
    const scoped = run(); assert.equal(scoped.status,0,scoped.stderr);
    assert.equal(JSON.parse(scoped.stdout).observation,'active-board');
    // Ordinary marker replay accepts pinned absolute paths. The source census accepts sibling folders only.
    const census=()=>spawnSync(process.execPath,[fileURLToPath(new URL('../enet-scope-experiment.mjs',import.meta.url)),input,'--page-census'],{encoding:'utf8',windowsHide:true});
    const invalid=census();
    assert.equal(invalid.status,2);
    assert.equal(invalid.stdout,'');
    assert.match(invalid.stderr,/v3 sibling receipt folders|canonical D:|absolute D:/);
    const changed = captures => write(input,JSON.stringify({...isolated,captures}));
    const [first, second, third] = isolated.captures;
    changed([{...first,expectedProjectUuid:second.expectedProjectUuid},second,third]);
    assert.match(run().stderr,/receipt context mismatch/);
    changed([first,{...second,expectedProjectUuid:first.expectedProjectUuid},third]);
    assert.match(run().stderr,/repeated pinned isolated project ID/);
    changed([first,second,{...third,expectedProjectUuid:undefined}]);
    assert.match(run().stderr,/missing or repeated pinned isolated project ID/);
  } finally {
    for (const path of cleanup.reverse()) path.endsWith('.json') || /\.(enet|epro2)$/.test(path) ? unlinkSync(path) : rmdirSync(path);
    rmdirSync(dir);
  }
});

test('browser archive receipts feed the same marker classifier without publishing originals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-scope-'));
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const input = join(dir, 'manifest.json');
  const project = 'fixture-project';
  const manifest = {schema_version:4, project_uuid:project, pages,
    captures:pages.map(({page}, i) => ({activePage:page,captureFile:`capture-${i}.json`}))};
  const source = captures([[0,1],[0,1],[2]]).map(c => ({
    ...JSON.parse(c.enet), projectId:project, notes:'private sentinel 私有',
  }));
  const fixture = String.raw`
import json, sys
from pathlib import Path
sys.path.insert(0, "tests")
from test_epro2_source import archive, browser_capture

request = json.load(sys.stdin)
def document(page):
    return b'{"type":"DOCHEAD"}||' + json.dumps({"docType":"SCH_PAGE","uuid":page}).encode() + b'|\n'

documents = b"".join(document(page) for page in request["pages"])
members = [("project2.json", b'{"title":"fixture"}'), ("design.epru", documents)]
first = archive(members)
repacked = archive(members[::-1])
changed = archive(members + [("other.bin", b"changed")])
for index, (page, enet) in enumerate(zip(request["pages"], request["source"])):
    for suffix, before, after, version in (
        ("", first, repacked, "0.23.0"),
        ("-different", changed, changed, "0.23.0"),
        ("-unstable", first, changed, "0.23.0"),
        ("-older", first, repacked, "0.22.0"),
    ):
        capture = browser_capture(before, after, version=version, enet_data=enet)
        capture["receipt"]["context"].update(project_id=enet["projectId"], page_id=page,
                                             tab_id=page+"@"+enet["projectId"])
        Path(sys.argv[1], f"capture-{index}{suffix}.json").write_text(json.dumps(capture), encoding="utf-8")
`;
  const run = (args=[]) => spawnSync(process.execPath,
    [fileURLToPath(new URL('../enet-scope-experiment.mjs',import.meta.url)),input,...args],
    {encoding:'utf8',windowsHide:true});
  const accept = value => writeFileSync(input,JSON.stringify(value));
  try {
    const generated = spawnSync('python',['-B','-X','utf8','-c',fixture,dir],{cwd:root,encoding:'utf8',windowsHide:true,
      input:JSON.stringify({pages:pages.map(p => p.page),source})});
    assert.equal(generated.status,0,generated.stderr);
    accept(manifest);
    const success = run();
    assert.equal(success.status,0,success.stderr);
    const report = JSON.parse(success.stdout);
    assert.equal(report.observation,'active-board');
    assert.equal(report.input_binding,'browser-receipt-byte-match');
    assert.equal(report.revision_authority,'unknown');
    assert.equal(report.design_wide_coverage,'unverified');
    assert.equal(report.host_authenticated,false);
    assert.equal(report.engineering_verified,false);
    assert.equal(report.browser_capture_digests.length,3);
    for (const capture of report.captures) assert.match(capture.source_sha256,/^[0-9a-f]{64}$/);
    assert.doesNotMatch(success.stdout,/private sentinel|fixture-project|archive_before|components/);
    assert.equal(run(['--page-census']).status,2);

    for (const [file, error] of [
      ['capture-2-different.json', /archive inventory changed/],
      ['capture-2-unstable.json', /capture verification failed/],
      ['capture-2-older.json', /extension or archive inventory changed/],
      ['capture-0.json', /Distinct browser capture files/],
      ['../capture-2.json', /sibling capture files/],
    ]) {
      accept({...manifest,captures:[...manifest.captures.slice(0,2),
        {...manifest.captures[2],captureFile:file}]});
      const rejected=run();
      assert.equal(rejected.status,2,rejected.stderr);
      assert.equal(rejected.stdout,'');
      assert.match(rejected.stderr,error);
    }
    accept({...manifest,project_uuid:'fixture-other'});
    assert.match(run().stderr,/project or page mismatch/);
    accept({...manifest,captures:[manifest.captures[1],manifest.captures[0],manifest.captures[2]]
      .map((capture,i) => ({...capture,activePage:pages[i].page}))});
    assert.match(run().stderr,/project or page mismatch/);
  } finally {
    for (const name of readdirSync(dir)) unlinkSync(join(dir,name));
    rmdirSync(dir);
  }
});
