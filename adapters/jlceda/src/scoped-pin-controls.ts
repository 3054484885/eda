import {validateOwnedPinSelectionResult} from './owned-editor-probe.cjs';

export const RA6E2_PCB2_UUID = 'ea7c232c881335e0';
const cases = [
  {case_id:'known-pin', designator:'U1', pin_number:'1'},
  {case_id:'shared-net-a', designator:'U1', pin_number:'6'},
  {case_id:'shared-net-b', designator:'U1', pin_number:'13'},
  {case_id:'missing-pin', designator:'U1', pin_number:'999999'},
  {case_id:'repeated-pin', designator:'U1', pin_number:'1'},
];

type Pad = {primitive_id: string; pad_number: string | null};
type Observation = {case_id: string; pin_number: string; triggered: boolean; selected_primitive_ids: string[]};

/** An observation consistency check, not a source locator join or validation of EDA behavior. */
export function reviewRa6e2Pcb2PinControls(value: unknown) {
  const projectUuid = value !== null && typeof value === 'object' && 'project_uuid' in value ? value.project_uuid : null;
  if (typeof projectUuid !== 'string' || !/^[0-9a-f]{64}$/u.test(projectUuid)) throw Error('Invalid control project identity');
  const validated = validateOwnedPinSelectionResult(value, {project_uuid:projectUuid, board_uuid:RA6E2_PCB2_UUID, cases});
  const inventory = (validated.component_pads as {pads: Pad[]}[])[0]!;
  const observations = validated.observations as Observation[];
  const pads = new Map(inventory.pads.map(pad=>[pad.primitive_id,pad]));
  const results = observations.map(row=>{
    const ids = row.selected_primitive_ids;
    let reason: string;
    let padId: string | null = null;
    if (row.case_id === 'missing-pin') {
      reason = ids.length !== 0 ? 'missing-pin-selected-primitives' :
        inventory.pads.some(pad=>pad.pad_number === row.pin_number) ? 'missing-pin-number-present-in-inventory' : 'empty-selection-observed';
    } else if (ids.length !== 1) {
      reason = 'expected-singleton-selection';
    } else {
      const pad = pads.get(ids[0]!);
      reason = !pad ? 'selected-id-not-a-component-pad' :
        pad.pad_number !== row.pin_number ? 'selected-pad-number-mismatch-or-unknown' : 'matched-component-pad-id';
      if (reason === 'matched-component-pad-id') padId = pad!.primitive_id;
    }
    return {case_id:row.case_id, reason, matched_pad_id:padId, triggered:row.triggered};
  });
  const ids = results.slice(0,3).map(row=>row.matched_pad_id);
  const distinct = ids.every(id=>id !== null) && new Set(ids).size === 3;
  const repeated = ids[0] !== null && ids[0] === results[4]!.matched_pad_id;
  const consistent = distinct && repeated && results[3]!.reason === 'empty-selection-observed';
  return {schema_version:1, kind:'ra6e2-pcb2-pin-control-review', project_uuid:projectUuid,
    pcb_uuid:RA6E2_PCB2_UUID, status:consistent ? 'controls-consistent' : 'controls-inconclusive',
    distinct_positive_pad_ids:distinct, repeated_pad_id_consistent:repeated, cases:results,
    engineering_verified:false, pin_pad_authority:'unknown'} as const;
}
