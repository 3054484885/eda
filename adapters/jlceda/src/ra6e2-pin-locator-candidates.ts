import {createHash} from 'node:crypto';
import {observeProjectReadOnly} from './source-project.js';
import {observeCorrespondence} from './source-correspondence.js';
import {deriveScopedMultiunitSource} from './scoped-multiunit-source.js';
import {RA6E2_INVENTORY_SHA} from './scoped-pin-controls-replay.js';
import {RA6E2_PCB2_UUID} from './scoped-pin-controls.js';
import {observePrimitiveAttributeEvidence} from './primitive-attribute-evidence.js';

const board = '0d6fdceced7bb345';
const pageUuid = 'e6a2528e624140759706b28dea1a71e6';
function exactlyOne<T>(rows: T[], context: string): T {
  if (rows.length !== 1) throw Error(`Expected unique ${context}`);
  return rows[0]!;
}

/** Frozen source bytes only; equal declarations never establish a host pin-pad mapping. */
export function observeRa6e2PinLocatorCandidates(files: ReadonlyMap<string, Buffer>) {
  return deriveRa6e2PinLocators(observeProjectReadOnly('RA6E2.eprj3', files));
}

/** Internal derivation from the current in-process observation. Never deserialize a supplied project here. */
export function deriveRa6e2PinLocators(project: ReturnType<typeof observeProjectReadOnly>) {
  if (project.manifest_path !== 'RA6E2.eprj3') throw Error('Expected RA6E2 source manifest');
  const inventory_sha256 = createHash('sha256').update(JSON.stringify(project.inventory)).digest('hex');
  if (inventory_sha256 !== RA6E2_INVENTORY_SHA) throw Error('Locator candidates require the frozen RA6E2 source inventory');
  const page = exactlyOne(project.bindings.filter(b => b.uuid === pageUuid && b.board === board && b.doc_type === 'SCH_PAGE'), 'source page');
  const pcb = exactlyOne(project.bindings.filter(b => b.uuid === RA6E2_PCB2_UUID && b.board === board && b.doc_type === 'PCB'), 'source PCB');
  const observations = observeCorrespondence(project, 'scoped-readonly').components;
  const byDesignator = (document: string, designator: string) => observations.filter(c =>
    c.source.document_uuid === document && c.identifiers.designator.state === 'explicit' && c.identifiers.designator.value === designator);
  const multi = exactlyOne(deriveScopedMultiunitSource(page).filter(c => c.designator === 'U1'), 'U1 multiunit group');
  const u1 = byDesignator(page.uuid, 'U1');
  if (u1.length !== 4 || multi.units.length !== 4) throw Error('Incomplete U1 source unit set');
  const schSymbol = exactlyOne(page.observation.documents.filter(d => d.uuid === multi.symbol && d.doc_type === 'SYMBOL'), 'U1 source symbol');
  const schDevice = exactlyOne(page.observation.documents.filter(d => d.uuid === multi.device && d.doc_type === 'DEVICE'), 'U1 source device');
  const deviceMeta = exactlyOne(schDevice.atoms.filter(a => !a.deleted && a.type === 'META' && a.id === 'META'), 'U1 source device META');
  const deviceSymbolSource = {path:page.path,sha256:page.observation.source.sha256,document_uuid:schDevice.uuid,
    document_type:schDevice.doc_type,line:deviceMeta.line,atom_id:deviceMeta.id,field:'/attributes/Symbol'};
  const h2 = exactlyOne(byDesignator(page.uuid, 'H2'), 'H2 schematic instance');
  if (h2.pins.state !== 'observed-part') throw Error('Missing H2 symbol part');
  const sheetDoc = exactlyOne(page.observation.documents.filter(d => d.uuid === page.uuid && d.doc_type === 'SCH_PAGE'), 'source sheet document');
  const pcbDoc = exactlyOne(pcb.observation.documents.filter(d => d.uuid === pcb.uuid && d.doc_type === 'PCB'), 'source PCB document');
  const pinGroups = [
    {designator:'U1', device:multi.device, expected:49, pins:multi.units.flatMap(unit => {
      const owner = exactlyOne(u1.filter(row => row.source.atom_id === unit.primitive_id && row.component.data?.partId === unit.part_id), 'U1 schematic unit');
      return unit.pins.map(pin => {
        const atom = exactlyOne(schSymbol.atoms.filter(a => !a.deleted && a.id === pin.source_pin_id && a.type === 'PIN' && a.data?.partId === unit.part_id), 'U1 symbol PIN');
        const symbolClaim = owner.identifiers.symbol;
        if (symbolClaim.state !== 'missing' && (symbolClaim.state !== 'explicit' || symbolClaim.value !== multi.symbol))
          throw Error('Ambiguous or conflicting U1 instance Symbol claim');
        return {number:pin.number,name:pin.name,part_id:unit.part_id,schematic_instance:owner.source,
          symbol_binding:{basis:symbolClaim.state === 'missing' ? 'embedded-device-meta-fallback' : 'instance-symbol-agrees-with-device-meta',
            instance_symbol_claim:symbolClaim,embedded_device_symbol:{value:multi.symbol,source:deviceSymbolSource}},
          symbol_pin:{path:page.path,sha256:page.observation.source.sha256,document_uuid:schSymbol.uuid,document_type:schSymbol.doc_type,line:atom.line,atom_id:atom.id}};
      });
    })},
    {designator:'H2', device:h2.identifiers.device.value, expected:20, pins:h2.pins.pins.map(pin => {
      if (pin.number.state !== 'explicit' || !pin.number.value) throw Error('Missing H2 pin number');
      return {number:pin.number.value,name:pin.name.value,part_id:h2.pins.part_id,schematic_instance:h2.source,symbol_binding:{basis:'instance-symbol',instance_symbol_claim:h2.identifiers.symbol},symbol_pin:pin.source};
    })},
  ];
  const components = pinGroups.map(({designator, device, expected, pins}) => {
    const instance = exactlyOne(byDesignator(pcb.uuid, designator), `${designator} PCB instance`);
    if (!device || instance.identifiers.device.value !== device || instance.footprint.state !== 'observed' ||
        pins.length !== expected || new Set(pins.map(p => p.number)).size !== expected ||
        instance.pads.pads.length !== expected || instance.pad_net_declarations.length !== expected)
      throw Error(`Incomplete or conflicting source declaration scope for ${designator}`);
    const rows = pins.map(pin => {
      const pad = exactlyOne(instance.pads.pads.filter(p => p.number.state === 'explicit' && p.number.value === pin.number), `${designator}/${pin.number} footprint PAD`);
      const assignment = exactlyOne(instance.pad_net_declarations.filter(p => p.pad_number === pin.number), `${designator}/${pin.number} PCB PAD_NET`);
      if (assignment.state !== 'exact-template-reference' || assignment.template_pad?.document_uuid !== pad.source.document_uuid ||
          assignment.template_pad.atom_id !== pad.source.atom_id) throw Error(`Conflicting source PAD_NET for ${designator}/${pin.number}`);
      return {...pin, footprint_pad:pad.source, pcb_pad_net:{source:assignment.source,net_name:assignment.net_name}};
    }).sort((a,b) => a.number < b.number ? -1 : a.number > b.number ? 1 : 0);
    const schematic_primitives = [...new Set(rows.map(row => row.schematic_instance.atom_id))].sort().map(id =>
      observePrimitiveAttributeEvidence(sheetDoc,exactlyOne(sheetDoc.atoms.filter(a => !a.deleted && a.id === id && a.type === 'COMPONENT'), 'schematic primitive'),
        {path:page.path,sha256:page.observation.source.sha256}));
    const pcb_primitive = observePrimitiveAttributeEvidence(pcbDoc,exactlyOne(pcbDoc.atoms.filter(a => !a.deleted && a.id === instance.source.atom_id && a.type === 'COMPONENT'), 'PCB primitive'),
      {path:pcb.path,sha256:pcb.observation.source.sha256});
    return {designator,device,schematic_primitives,pcb_primitive,pcb_instance:instance.source,footprint_claim:instance.footprint.reference,rows};
  });
  return {schema_version:2,kind:'ra6e2-pcb2-static-pin-locator-candidates',inventory_sha256,
    schematic_page_uuid:page.uuid,pcb_uuid:pcb.uuid,board_uuid:board,components,
    association:'exact-number-declaration-candidate',host_verification:'not-run',pin_pad_authority:'unknown',engineering_verified:false} as const;
}

export function ra6e2PinSweepCases(result: ReturnType<typeof observeRa6e2PinLocatorCandidates>) {
  return result.components.flatMap(({designator, rows}) => rows.map(({number}) => ({
    case_id: `${designator}/${number}`,
    designator,
    pin_number: number,
  })));
}
