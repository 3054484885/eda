import test from 'node:test';
import assert from 'node:assert/strict';
import {observePageSelection} from '../build/enet-page-census.js';
import {observePageWireClaims} from '../build/page-wire-claims.js';
import {unmappedPinLocations} from '../build/source-labels.js';
import {observeProjectReadOnly} from '../build/source-project.js';

const [board, page, schematic, symbol, device, projectId] = [...'123456'].map(digit => digit.repeat(32));
const uid = 'local/~1';
const componentId = 'c';
const designator = 'C1';
const head = (docType, uuid) => [{type:'DOCHEAD'}, {docType, uuid, client:'test'}];
const atom = (type, id, data) => [{type, id, ticket:1}, data];
const attr = (id, parentId, key, value) => atom('ATTR', id, {parentId, key, value, valueVisible:false});
const encode = rows => Buffer.from(rows.map(([shell, body]) => `${JSON.stringify(shell)}||${JSON.stringify(body)}|\n`).join(''));
const pins = [{number:'01', name:'A', net:'GND'}, {number:'2', name:'B', net:'+5V'}];

function fixture(pinTypes = []) {
  const profile = {
    boards:{[board]:{uuid:board}},
    schematics:{[schematic]:{uuid:schematic, name:'S', board}},
    sheets:{[page]:{uuid:page, schematic_uuid:schematic, title:'P'}},
    pcbs:{}, panels:{}
  };
  const source = [
    head('SYMBOL', symbol), atom('PART', 'P', {}),
    ...pins.flatMap(({number, name}, index) => [
      atom('PIN', `p${index}`, {partId:'P'}),
      attr(`number${index}`, `p${index}`, 'Pin Number', number),
      attr(`name${index}`, `p${index}`, 'Pin Name', name)
    ]),
    ...pinTypes.map((value, index) => attr(`type${index}`, 'p0', 'Pin Type', value)),
    head('SCH_PAGE', page), atom('COMPONENT', componentId, {partId:'P'}),
    attr('uid', componentId, 'Unique ID', uid),
    attr('ref', componentId, 'Designator', designator),
    attr('symbol', componentId, 'Symbol', symbol),
    attr('device', componentId, 'Device', ''),
    ...pins.flatMap(({net}, index) => [
      atom('WIRE', `w${index}`, {}),
      atom('LINE', `l${index}`, {lineGroup:`w${index}`, startX:index, endX:index + 1, startY:2, endY:2}),
      attr(`net${index}`, `w${index}`, 'NET', net)
    ])
  ];
  const files = new Map([
    ['sample.eprj3', Buffer.from(JSON.stringify({format:'folder', profile}))],
    ['sch/S/S.ecfg', encode([head('SCH', schematic), atom('META', 'META', {board})])],
    ['sch/S/P.esch2', encode(source)]
  ]);
  const enet = Buffer.from(JSON.stringify({
    version:'2.0.0', projectId, designRule:{}, differentialPair:{}, netClass:{}, equalLengthNetGroup:{},
    components:{[uid]:{props:{'Unique ID':uid, Designator:designator, Device:device, Symbol:symbol},
      pinInfoMap:Object.fromEntries(pins.map(pin => [pin.number, pin]))}}
  }));
  const project = observeProjectReadOnly('sample.eprj3', files, {
    project_uuid:projectId, enet:{path:'reader/project-netlist.enet', bytes:enet}
  });
  const {census, projection} = observePageSelection(project, enet, projectId, page);
  const wirePage = observePageWireClaims(project, enet, projectId, page).pages[0];
  const [component] = projection.components;
  const locator = (atom_id, line) => ({
    path:wirePage.path, sha256:wirePage.sha256, document_uuid:page, document_type:'SCH_PAGE', atom_id, line
  });
  const directPins = component.pins.map((pin, index) => {
    const wire = wirePage.wires[index];
    const [line] = wire.lines;
    return {
      id:JSON.stringify([componentId, pin.source.atom_id]),
      component_source:component.source, pin_source:pin.source, number:pin.number,
      state:'single-wire-candidate', point:[index, -2], issues:[], exported:null,
      no_connect:{instance_claims:[], template_claims:[], interpretation:'source-declarations-only', electrical_verification:'not-run'},
      nc_contact_observation:'no-declaration', electrical_connectivity:'not-verified',
      contacts:[{group:wire.id, source:locator(wire.id, wire.line),
        hits:[{kind:'endpoint', geometry_id:line.id, source:locator(line.id, line.line)}]}]
    };
  });
  return {census, projection, wirePage, directPins, component,
    collect:() => unmappedPinLocations(census, projection, wirePage, directPins)};
}

test('empty Device yields separate located pins while strict readback remains unresolved', () => {
  const f = fixture();
  const snapshot = structuredClone([f.census, f.projection, f.wirePage, f.directPins]);
  const results = f.collect();
  assert.deepEqual(results.map(row => [row.uid, row.designator, row.enet.number, row.enet.net]), [
    [uid, designator, '01', 'GND'], [uid, designator, '2', '+5V']
  ]);
  for (const row of results) {
    const sourcePin = f.component.pins.find(pin => pin.number.value === row.enet.number);
    assert.deepEqual(row.enet, sourcePin.enet_pin);
    assert.deepEqual(row.component_source, f.component.source);
    assert.deepEqual(row.symbol_pin, sourcePin.source);
    assert.deepEqual(row.pin_number, sourcePin.number);
    assert.deepEqual(row.pin_name, sourcePin.name);
    assert.deepEqual(row.source_device, f.component.device);
    assert.ok(row.enet.pointer.startsWith('/components/local~1~01/pinInfoMap/'));
    assert.deepEqual(row.identity_issues, ['unknown-source-device', 'enet-device-mismatch']);
  }
  assert.equal(f.census.engineering_gate, 'blocked');
  assert.equal(f.census.revision_authority, 'unknown');
  assert.ok(f.census.pins.every(pin => pin.source === null && pin.state === 'unresolved'));
  assert.ok(f.directPins.every(pin => pin.exported === null));
  assert.deepEqual([f.census, f.projection, f.wirePage, f.directPins], snapshot);
});

test('rejects ambiguous or incomplete component and ENET identity before reporting any pin', async t => {
  for (const [scenario, alter] of [
    ['another identity issue', f => f.component.identity_issues.push('enet-designator-mismatch')],
    ['same empty Device twice', f => f.component.device.claims.push(f.component.device.claims[0])],
    ['Device absent', f => Object.assign(f.component.device, {state:'missing', value:null, claims:[]})],
    ['no direct Symbol', f => Object.assign(f.component.symbol, {state:'missing', value:null, claims:[]})],
    ['unlocated PART', f => { f.component.source_part = null; }],
    ['duplicate UID census component', f => f.census.components.push(f.census.components[0])],
    ['unlocated source page', f => { f.census.components[0].candidates = []; }],
    ['different source locator', f => { f.census.components[0].candidates[0].source = {...f.component.source, line:99}; }],
    ['footprint conflict', f => { f.census.components[0].footprint_conflict = true; }],
    ['duplicate ENET pin row', f => f.census.pins.push(f.census.pins[0])],
    ['missing ENET pin row', f => f.census.pins.pop()],
    ['pin number coerced to 1', f => { f.component.pins[0].enet_pin.number = '1'; }],
    ['pin name mismatch', f => { f.component.pins[0].enet_pin.name = 'B'; }],
    ['ENET digest mismatch', f => { f.component.pins[0].enet_pin.sha256 = 'f'.repeat(64); }]
  ]) {
    await t.test(scenario, () => {
      const f = fixture();
      alter(f);
      assert.equal(f.collect().length, 0);
    });
  }
});

test('a suspect geometric or named-wire claim does not promote its pin or discard the other valid pin', async t => {
  for (const [scenario, alter] of [
    ['existing strict export binding', f => { f.directPins[0].exported = f.component.pins[0].enet_pin; }],
    ['NC declaration', f => {
      f.directPins[0].no_connect.instance_claims.push({value:true});
      f.directPins[0].nc_contact_observation = 'declaration-and-contact-coexist';
    }],
    ['interior hit', f => { f.directPins[0].contacts[0].hits[0].kind = 'interior'; }],
    ['multiple hits', f => f.directPins[0].contacts[0].hits.push(f.directPins[0].contacts[0].hits[0])],
    ['wrong contact line', f => { f.directPins[0].contacts[0].hits[0].source.line++; }],
    ['wrong contact page', f => { f.directPins[0].contacts[0].source.document_uuid = symbol; }],
    ['wrong contact snapshot', f => { f.directPins[0].contacts[0].hits[0].source.sha256 = 'f'.repeat(64); }],
    ['unrelated name with same group', f => {
      const [wire] = f.wirePage.wires;
      wire.name = wire.claims[0].value = 'gnd';
    }],
    ['two identical NET claims', f => f.wirePage.wires[0].claims.push(f.wirePage.wires[0].claims[0])],
    ['claim parent is another wire', f => { f.wirePage.wires[0].claims[0].parent = f.wirePage.wires[1].id; }]
  ]) {
    await t.test(scenario, () => {
      const f = fixture();
      alter(f);
      assert.deepEqual(f.collect().map(row => row.enet.number), ['2']);
    });
  }
});

test('a contradictory Pin Type ATTR keeps the source pin out of candidates', () => {
  const f = fixture(['NC', 'Passive']);
  const claim = f.component.pins[0].pin_type;
  assert.equal(claim.state, 'ambiguous');
  assert.deepEqual(claim.claims.map(row => row.value), ['NC', 'Passive']);
  assert.deepEqual(f.collect().map(row => row.enet.number), ['2']);
});

test('rejects a mismatched page or digest at the in-process entry', async t => {
  for (const [scenario, alter] of [
    ['another document', f => { f.wirePage.uuid = '7'.repeat(32); }],
    ['another board', f => { f.wirePage.board = '7'.repeat(32); }],
    ['another source snapshot', f => { f.wirePage.sha256 = '7'.repeat(64); }],
    ['another export', f => {
      f.census.export_source = {...f.census.export_source, sha256:'7'.repeat(64)};
    }]
  ]) {
    await t.test(scenario, () => {
      const f = fixture();
      alter(f);
      assert.throws(f.collect, /page or export mismatch/i);
    });
  }
});
