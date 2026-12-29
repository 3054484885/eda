import { openSync, closeSync, fstatSync, readSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ENET_V2_MAX_BYTES } from './build/enet-v2.js';
import { classifyEnetScope } from './build/enet-scope-experiment.js';
import { requireDPath, parseStrictJson } from './build/probe.js';
import { inventory } from './build/project-inventory.js';
import { observeProjectReadOnly } from './build/source-project.js';
import { observeEnetPages } from './build/enet-page-census.js';

function readBounded(path, max) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw new Error('Invalid input size or type');
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (n === 0) break;
      offset += n;
    }
    if (offset !== stat.size) throw new Error('Input size changed while reading');
    return bytes.subarray(0, offset);
  } finally { closeSync(fd); }
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha256 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const json = value => parseStrictJson(value.replace(/^\uFEFF/, ''));

function receiptCaptures(manifest, base, read=readBounded) {
  const isolated = manifest.schema_version === 3;
  if (!(isolated ? !Object.hasOwn(manifest, 'project_uuid') : text(manifest.project_uuid)) ||
      !sha256(manifest.inventory_sha256) || !Array.isArray(manifest.pages))
    throw new Error('Missing independently pinned project or inventory');
  const pages = new Map(manifest.pages.map(p => [p.page,p.board]));
  const runs = new Set(), invocations = new Set(), projects = new Set();
  let engine;
  return manifest.captures.map((c,i) => {
    const expectedProject = isolated ? c.expectedProjectUuid : manifest.project_uuid;
    if (isolated && (!sha256(expectedProject) || projects.has(expectedProject)))
      throw new Error(`Capture ${i+1}: missing or repeated pinned isolated project ID`);
    projects.add(expectedProject);
    const path = resolve(base,c.receiptFile);
    const receiptBytes = read(path, 64 * 1024);
    const r = json(utf8.decode(receiptBytes));
    if (r?.status !== 'scoped-project-archive-and-enet-observed' || r.process_exit_code !== 0 ||
        r.project_bytes_unchanged !== true || r.revision_authority !== 'unknown' || r.atomic_snapshot !== false ||
        r.enet_page_scope !== 'unknown' || r.archive_scope !== 'project-export' || r.engineering_verified !== false ||
        r.enet_byte_encoding !== 'utf-8-of-host-returned-string' || r.project_uuid !== expectedProject ||
        r.inventory_sha256 !== manifest.inventory_sha256 || !sha256(r.engine_sha256) || (engine && engine !== r.engine_sha256) ||
        ![r.page_uuid,r.board_uuid,r.schematic_uuid,r.enet_context_tab_id,r.session_id,r.owned_host_session_id,
          r.supervisor_run_id,r.invocation_id].every(text) || !Number.isSafeInteger(r.renderer_id) || r.renderer_id < 1 ||
        r.page_uuid !== c.activePage || r.board_uuid !== pages.get(c.activePage) ||
        runs.has(r.supervisor_run_id) || invocations.has(r.invocation_id)) throw new Error(`Capture ${i+1}: receipt context mismatch`);
    engine = r.engine_sha256;
    runs.add(r.supervisor_run_id); invocations.add(r.invocation_id);
    function sibling(name,max,size,hash) {
      const bytes = read(resolve(dirname(path), name), max);
      if (!bytes.length || bytes.length !== size || digest(bytes) !== hash) throw new Error('Capture bytes do not match receipt: '+name);
      return bytes;
    }
    sibling('project-archive.epro2', 786432, r.archive_bytes, r.archive_sha256);
    const enet = utf8.decode(sibling('project-netlist.enet', 1048576, r.enet_bytes, r.enet_sha256));
    const parsed = json(enet);
    if (parsed?.projectId !== r.project_uuid || !parsed.components || typeof parsed.components !== 'object' ||
        Array.isArray(parsed.components) || Object.keys(parsed.components).length !== r.enet_component_count)
      throw new Error('ENET project identity or component count mismatch');
    return {activePage:c.activePage, enet, receipt_sha256:digest(receiptBytes), archive_sha256:r.archive_sha256,
      project:r.project_uuid, expectedProject, schematic:r.schematic_uuid};
  });
}

function canonical(path) {
  if (realpathSync.native(requireDPath(path)) !== path) throw Error('A canonical D: input is required');
  return path;
}

function browserCaptures(manifest, base) {
  if (!text(manifest.project_uuid) || !manifest.captures.every(c => c && text(c.activePage) &&
      typeof c.captureFile === 'string' && /^[a-zA-Z0-9_-]{1,64}\.json(?![\s\S])/.test(c.captureFile)))
    throw Error('Browser scope requires a pinned project and three sibling capture files');
  const paths = manifest.captures.map(c => canonical(resolve(base, c.captureFile)));
  if (new Set(paths.map(path => path.toLowerCase())).size !== paths.length)
    throw Error('Distinct browser capture files required');
  const helper = fileURLToPath(new URL('../../scripts/epro2_source.py', import.meta.url));
  const checked = spawnSync('python', ['-B', '-X', 'utf8', helper, '--browser-scope-pipe', ...paths], {
    encoding:'utf8', timeout:60000, maxBuffer:8*1024*1024, windowsHide:true,
  });
  if (checked.status !== 0) throw Error('Browser archive capture verification failed');
  const rows = json(checked.stdout);
  if (!Array.isArray(rows) || rows.length !== paths.length || !rows.every(row => row && text(row.enet) &&
      text(row.extension_version) && [row.capture_sha256,row.archive_inventory_sha256,row.enet_sha256].every(sha256) &&
      digest(row.enet) === row.enet_sha256))
    throw Error('Invalid proof from browser archive checker');
  if (rows.some((row, index) => row.project_uuid !== manifest.project_uuid ||
      row.active_page !== manifest.captures[index].activePage))
    throw Error('Browser capture project or page mismatch');
  if (new Set(rows.map(row => row.extension_version)).size !== 1 ||
      new Set(rows.map(row => row.archive_inventory_sha256)).size !== 1)
    throw Error('Browser capture extension or archive inventory changed');
  return rows.map(row => ({ activePage:row.active_page, enet:row.enet, expectedProject:row.project_uuid,
    capture_sha256:row.capture_sha256, inventory_sha256:row.archive_inventory_sha256 }));
}

async function census(base,manifest,captures,result) {
  if (result.observation === 'unknown') throw Error('Marker controls failed');
  const root=canonical(resolve(base,'project'));
  const files=await inventory(root);
  const names=[...files.keys()].filter(p=>p.endsWith('.eprj3'));
  if (names.length!==1) throw Error('One source manifest required');
  const reports=captures.map((c,i)=>{
    const raw=Buffer.from(c.enet);
    const project=observeProjectReadOnly(names[0],files,{project_uuid:c.project,
      enet:{path:manifest.captures[i].receiptFile.replace('supervisor-result.json','project-netlist.enet'),bytes:raw}});
    if (project.revision_witness.inventory.sha256!==manifest.inventory_sha256) throw Error('Source inventory mismatch');
    const report=observeEnetPages(project,raw,c.project,c.activePage);
    if (report.pages.length!==manifest.pages.length ||
        !manifest.pages.every(m=>report.pages.some(p=>p.uuid===m.page&&p.board===m.board)) ||
        report.pages.find(p=>p.uuid===c.activePage)?.parent!==c.schematic) throw Error('Source page binding mismatch');
    for (const marker of manifest.pages) if (result.captures[i].visible_pages.includes(marker.page)) {
      if (!marker.terminals.every(t=>report.pins.some(p=>p.uid===t.uid&&p.number===t.pin&&p.net===marker.net&&p.page===marker.page)))
        throw Error('Marker terminal not attributed to its declared source page');
    }
    return report;
  });
  const after=await inventory(canonical(root));
  if (files.size!==after.size||[...files].some(([p,b])=>!after.get(p)?.equals(b))) throw Error('Source inventory changed');
  const sets=reports.map(r=>new Set(r.pins.map(p=>JSON.stringify([p.uid,p.number,p.name,p.net]))));
  const pairs=sets.flatMap((left,i)=>sets.slice(i+1).map((right,k)=>{
    const j=i+1+k;
    const shared=[...left].filter(key=>right.has(key)).length;
    return {left:i,right:j,same_board:reports[i].active_board===reports[j].active_board,
      shared,left_only:left.size-shared,right_only:right.size-shared};
  }));
  return {reports,pairs,tuple:['uid','number','name','net'],enet_page_scope:'unknown',engineering_verified:false,
    engineering_gate:'blocked',revision_authority:'unknown'};
}

try {
  const detailed=process.argv.length===4&&process.argv[3]==='--page-census';
  if (process.argv.length!==3&&!detailed) throw new Error('Usage: node enet-scope-experiment.mjs <manifest.json> [--page-census]');
  const path=detailed?canonical(process.argv[2]):resolve(process.argv[2]);
  const inputs=new Map();
  const read=(file,max)=>{
    const bytes=readBounded(canonical(file),max);
    if (inputs.has(file)) throw Error('Duplicate census input');
    inputs.set(file,{bytes,max});
    return bytes;
  };
  const manifestBytes=(detailed?read:readBounded)(path,65536);
  const manifest=json(utf8.decode(manifestBytes));
  if (![1,2,3,4].includes(manifest?.schema_version) || !Array.isArray(manifest.captures) || manifest.captures.length !== 3)
    throw new Error('Expected schema_version 1, 2, 3 or 4 and exactly three captures');
  const browser = manifest.schema_version === 4;
  const bound = manifest.schema_version === 2 || manifest.schema_version === 3;
  if (!bound && Object.hasOwn(manifest, 'project_uuid') && !text(manifest.project_uuid))
    throw new Error('Invalid pinned project identity');
  if (detailed && (manifest.schema_version!==3 || manifest.captures.some(c=>typeof c.receiptFile!=='string'||
      !/^[a-zA-Z0-9_-]{1,64}\/supervisor-result\.json(?![\s\S])/.test(c.receiptFile))))
    throw Error('Page census requires v3 sibling receipt folders');
  if (browser) inputs.set(canonical(path),{bytes:manifestBytes,max:65536});
  const captures = browser ? browserCaptures(manifest, dirname(path)) :
    bound ? receiptCaptures(manifest, dirname(path),detailed?read:readBounded) :
    manifest.captures.map(c => ({activePage:c.activePage,
      enet:utf8.decode(readBounded(resolve(dirname(path), c.enetFile), ENET_V2_MAX_BYTES)), expectedProject:manifest.project_uuid}));
  const result = classifyEnetScope(manifest.pages, captures);
  const page_census=detailed?await census(dirname(path),manifest,captures,result):undefined;
  for (const [file,{bytes,max}] of inputs) if (!readBounded(canonical(file),max).equals(bytes)) throw Error('Input changed');
  console.log(JSON.stringify({...result, input_binding:browser ? 'browser-receipt-byte-match' : bound ? 'receipt-byte-match' : 'caller-input',
    ...(detailed&&{page_census}),
    ...(browser && {archive_inventory_sha256:captures[0].inventory_sha256,
      browser_capture_digests:captures.map(c => ({active_page:c.activePage,capture_sha256:c.capture_sha256})),
      host_authenticated:false, design_wide_coverage:'unverified', engineering_verified:false}),
    ...(bound && {receipt_digests:captures.map(c => ({active_page:c.activePage, receipt_sha256:c.receipt_sha256, archive_sha256:c.archive_sha256}))})}, null, 2));
  process.exitCode = result.observation === 'unknown' ? 1 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
