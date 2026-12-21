/** Recompute the fixed RA6E2 U1/H2 comparison from local source and captured files. */
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {inventory} from './project-inventory.js';
import {observeProjectReadOnly} from './source-project.js';
import {observePcbEnetProjection} from './pcb-enet-projection.js';
import {readSourceInput} from './source-input.js';

type Projection = Pick<ReturnType<typeof observePcbEnetProjection>, 'components'>;
type Capture = {components: {designator:string; component_primitive_id:string;
  pads:{primitive_id:string; pad_number:string|null; net:string|null}[]}[]};
const members = ['U1','H2'] as const;
const sha = (b:Buffer) => createHash('sha256').update(b).digest('hex');
const scope = {board_uuid:'0d6fdceced7bb345',pcb_document_uuid:'ea7c232c881335e0'};
const pins = {
  exportLaunch:'92ae101ee7f0dfa7b407967f430a6994160924204c93af3374cb94c768d62b09',
  padLaunch:'604aded5b4c9e81166f12aa9cbfa89593b7ef9438e21d6dc91becb8baeda293a',
  pads:'b31536e29667b1639138b5ec2d11c201f74a0fa52c019f58393f986433de36f3',
  enet:'c1802537c338bd02314266367fdcf4cfe1b94dd989b5737b6ccca1602331bd4b',
  inventory:'dfbdd2a054876f73c38665b4a334b95dbb23a98572823a18002b268f7f31e97a',
};
const omitted = ['sch/Simulation1/Simulation1.ecfg','sch/Simulation1/Simulide1.esch2',
  'sch/Simulation2/Simulation2.ecfg','sch/Simulation2/NGspice1.esch2'];

export function compareModulePads(projection:Projection, capture:Capture) {
  if (capture.components.length !== members.length) throw Error('Unexpected host component coverage');
  const counts = {U1:0,H2:0};
  const hostIds = new Set<string>();
  for (const member of members) {
    const matches = projection.components.filter(c=>c.comparisons.some(p=>p.property==='Designator'&&p.export_value===member));
    const reads = capture.components.filter(c=>c.designator===member);
    if (matches.length!==1 || reads.length!==1) throw Error('Ambiguous or missing module component');
    const c = matches[0]!, host = reads[0]!, source = c.source_candidates[0]?.source;
    if (c.state!=='identity-matched' || c.source_candidates.length!==1 || !source?.atom_id || source.atom_id!==host.component_primitive_id ||
        c.unnumbered_source_pads.length || c.orphan_declarations.length || !c.endpoints.length) throw Error('Module component identity or coverage mismatch');
    const expected = new Map<string,{number:string; net:string}>();
    for (const ep of c.endpoints) {
      if (!(ep.state==='exact-single-pad' || ep.state==='exact-multiple-pads') || typeof ep.agreed_declared_net!=='string' || !ep.physical_pads.length) throw Error('Unresolved source endpoint');
      for (const pad of ep.physical_pads) {
        const id = source.atom_id + pad.local_pad_id;
        if (!pad.local_pad_id || expected.has(id) || pad.state!=='exact-declaration' || pad.declarations.length!==1 ||
            pad.declarations[0]?.net_name!==ep.agreed_declared_net || pad.number.value!==ep.number) throw Error('Invalid source pad declaration');
        expected.set(id,{number:ep.number,net:ep.agreed_declared_net});
      }
    }
    if (host.pads.length!==expected.size) throw Error('Host pad coverage mismatch');
    for (const pad of host.pads) {
      const target=expected.get(pad.primitive_id);
      if (hostIds.has(pad.primitive_id) || !target || target.number!==pad.pad_number || target.net!==pad.net) throw Error('Host pad identity, number or net mismatch');
      hostIds.add(pad.primitive_id);
      counts[member]++;
    }
  }
  return counts;
}

export async function replayRa6e2CrossRunPads(exportRun:string,padRun:string) {
  const fixedRead = async (path:string,digest:string,limit=1024*1024) => {
    const {bytes}=await readSourceInput(path,limit);
    if (sha(bytes)!==digest) throw Error('Fixed evidence digest mismatch');
    return bytes;
  };
  const load = async (path:string,digest:string) => JSON.parse((await fixedRead(path,digest)).toString('utf8').replace(/^\uFEFF/,''));
  const exp = await load(join(exportRun,'launch.json'),pins.exportLaunch);
  const host = await load(join(padRun,'launch.json'),pins.padLaunch);
  if (exp.run_id===host.run_id || exp.project_uuid===host.project_uuid ||
      exp.inventory_receipt_sha256!==pins.inventory || host.inventory_receipt_sha256!==pins.inventory) throw Error('Wrong cross-run identity');
  const capture = await load(join(padRun,'ra6e2-active-pcb-pads.json'),pins.pads);
  if (capture.scope!=='pcb-u1-h2-pad-observations' || capture.value.engineering_verified!==false ||
      capture.value.project_uuid!==host.project_uuid || capture.value.pcb_uuid!==scope.pcb_document_uuid ||
      [capture.before,capture.after].some(c=>c.project!==host.project_uuid || c.uuid!==scope.pcb_document_uuid ||
        c.type!==3 || c.tab!==capture.value.tab_id || c.board_uuid!==scope.board_uuid)) throw Error('Host readback scope mismatch');
  const manifest = await load(exp.source_inventory_path,pins.inventory);
  const source = await inventory(exp.source_root);
  if (source.size!==15 || manifest.files.length!==source.size || new Set(manifest.files.map((r:{path:string})=>r.path)).size!==source.size ||
      manifest.files.some((r:{path:string;bytes:number;sha256:string})=>{
        const bytes=source.get(r.path);
        return !bytes || bytes.length!==r.bytes || sha(bytes)!==r.sha256;
      }) || omitted.some(path=>!source.has(path))) throw Error('Frozen source inventory mismatch');
  const bytes = await fixedRead(join(exportRun,'downloads','pcb.enet'),pins.enet);
  const candidate = observeProjectReadOnly(exp.source_manifest_relative,new Map([...source].filter(([p])=>!omitted.includes(p))));
  const projection = observePcbEnetProjection(candidate,bytes,{...scope,project_uuid:exp.project_uuid});
  const pad_counts=compareModulePads(projection,capture.value);
  return {state:'cross-run-pad-corroboration', scope, source_receipt_sha256:pins.inventory,
    export_run:{run_id:exp.run_id,project_uuid:exp.project_uuid,enet_sha256:pins.enet},
    pad_run:{run_id:host.run_id,project_uuid:host.project_uuid,capture_sha256:pins.pads},
    pad_counts, projection_exclusions:omitted, source_revision_verified:false, engineering_verified:false,
    migration_authorized:false, copper:'not-run', drc:'not-run'};
}
