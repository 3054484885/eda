import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { replaySourceRevision } from '../build/source-revision-replay.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const row = (type,id,data) => JSON.stringify({type,...(id?{id,ticket:1}:{})})+'||'+JSON.stringify(data)+'|\n';
const head = (docType,uuid) => row('DOCHEAD',null,{docType,uuid,client:'fixture'});
const attr = (id,parentId,key,value) => row('ATTR',id,{parentId,key,value});
const manifestPath = 'design.eprj3', schPath = 'sch/Main/Page.esch2', pcbPath = 'pcb/Board.epcb2';
const auxPath = 'sch/Main/Main.ecfg';
const uid = 'u/~', number = '01', net = ' GND ';
const sides = ['schematic','pcb'];
const locator = side => `${side}.enet`;
const artifact = (kind,locator,content) => ({kind,locator,bytes:content.length,sha256:sha(content),
  revision:'rev-1',authority_evidence_id:'auth-1',coverage:'complete'});

// Real-format synthetic folder and doubles for the supervisor ports only.
function fixture({schematicProject = 'project-1'} = {}) {
  const manifest = {format:'folder',profile:{boards:{b:{uuid:'b'}},schematics:{s:{uuid:'s',name:'Main',board:'b'}},
    sheets:{p:{uuid:'p',title:'Page',schematic_uuid:'s'}},pcbs:{c:{uuid:'c',title:'Board',board:'b',parent_uuid:''}},panels:{}}};
  const sch = head('SYMBOL','symbol')+row('PART','part',{})+row('PIN','pin',{partId:'part'})+
    attr('num','pin','Pin Number',number)+attr('name','pin','Pin Name','VDD')+
    head('SCH_PAGE','p')+row('COMPONENT','sch',{partId:'part'})+attr('uid','sch','Unique ID',uid)+
    attr('sym','sch','Symbol','symbol')+attr('dev','sch','Device','device')+attr('fp','sch','Footprint',null)+attr('des','sch','Designator','U1');
  const pcb = head('FOOTPRINT','footprint')+row('PAD','pad',{num:number})+head('PCB','c')+row('COMPONENT','pcb',{})+
    attr('uid','pcb','Unique ID',uid)+attr('fp','pcb','Footprint','footprint')+attr('dev','pcb','Device','device')+
    attr('des','pcb','Designator','U1')+row('PAD_NET',JSON.stringify(['PAD_NET','pcb',number,'pad']),{padNet:net});
  const files = new Map([[manifestPath,Buffer.from(JSON.stringify(manifest))],
    [auxPath,Buffer.from(head('SCH','s')+row('META','META',{board:'b'}))],
    [schPath,Buffer.from(sch)],[pcbPath,Buffer.from(pcb)]]);
  const enet = projectId => Buffer.from(JSON.stringify({projectId,version:'2.0.0',components:{[uid]:{props:{'Unique ID':uid,
    Designator:'U1',Device:'device',Symbol:'symbol',Footprint:'footprint'},pinInfoMap:{[number]:{number,name:'VDD',net,
    props:{'Pin Number':number}}}}},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
  const exports = {schematic:enet(schematicProject),pcb:enet('project-1')};
  const inventory = [...files.keys()].sort().map(path => ({path,bytes:files.get(path).length,sha256:sha(files.get(path))}));
  const root = sha('synthetic supervisor snapshot');
  const witness = {
    snapshot:{snapshot_id:'snap-1',project_uuid:'project-1',root_sha256:root,inventory_sha256:sha(JSON.stringify(inventory)),inventory},
    authority:[{evidence_id:'auth-1',authority:'host-readback',observed_value:'rev-1',locator:'host/revision',verification_state:'observed'}],
    artifacts:[artifact('manifest',manifestPath,files.get(manifestPath)),
      {...artifact('schematic-page',schPath,files.get(schPath)),document_uuid:'p'},
      {...artifact('pcb-page',pcbPath,files.get(pcbPath)),document_uuid:'c'},
      ...sides.map(side => ({...artifact('enet',locator(side),exports[side]),enet_side:side}))],
    runs:[{run_id:'run-1',snapshot_id:'snap-1',project_uuid:'project-1',host_session_id:'session-1',
      schematic_document_uuid:'p',pcb_document_uuid:'c'}],expected_run_id:'run-1'
  };
  return {manifestPath,files,snapshotId:'snap-1',snapshotRootSha256:root,witness,
    authority:{verify:() => ({status:'verified',reason:'synthetic test authority'})},
    capture:{read:side => ({locator:locator(side),file_identity:`file-${side}`,export_id:`export-${side}`,
      run_id:'run-1',host_session_id:'session-1',document_uuid:side==='schematic'?'p':'c',bytes:Buffer.from(exports[side])})}};
}

function expectBlocked(input, reason) {
  const result = replaySourceRevision(input);
  assert.equal(result.state,'blocked');
  assert.equal(result.replay,null);
  assert.match(result.blockers.join('|'),reason);
  return result;
}

test('missing authority or capture blocks a syntactically valid source project', () => {
  for (const port of ['authority','capture']) {
    const input = fixture();
    delete input[port];
    assert.equal(expectBlocked(input,/verification unavailable or failed/i).verification.state,'blocked');
  }
});

test('actual auxiliary source drift blocks even when role files and witness agree', () => {
  const input = fixture();
  input.files.set(auxPath,Buffer.from(input.files.get(auxPath).toString().replace('fixture','fixture-modified')));
  expectBlocked(input,/inventory/i);
});

test('independently selected snapshot root and ID bind the witness', () => {
  const root = fixture();
  root.witness.snapshot.root_sha256 = sha('another root');
  expectBlocked(root,/snapshot/i);
  const id = fixture();
  id.witness.snapshot.snapshot_id = id.witness.runs[0].snapshot_id = 'another-id';
  expectBlocked(id,/snapshot/i);
});

test('a second manifest blocks even when the witness inventory commits to it', () => {
  const input = fixture(), name = 'Other.EPRJ3', content = Buffer.from(input.files.get(manifestPath));
  input.files.set(name,content);
  const snapshot = input.witness.snapshot;
  snapshot.inventory = [...input.files.keys()].sort().map(path => ({path,bytes:input.files.get(path).length,sha256:sha(input.files.get(path))}));
  snapshot.inventory_sha256 = sha(JSON.stringify(snapshot.inventory));
  expectBlocked(input,/inventory|unmapped project design file/i);
});

test('a digest-consistent schematic witness cannot name the wrong active document', () => {
  const input = fixture();
  input.witness.runs[0].schematic_document_uuid = 'other-page';
  input.witness.artifacts.find(a => a.kind === 'schematic-page').document_uuid = 'other-page';
  const read = input.capture.read;
  input.capture.read = side => ({...read(side),document_uuid:side==='schematic'?'other-page':'c'});
  expectBlocked(input,/roles and board/i);
});

test('capture byte drift blocks even if all reported capture identities still agree', () => {
  const input = fixture(), read = input.capture.read;
  input.capture.read = side => {
    const capture = read(side);
    if (side === 'schematic') capture.bytes = Buffer.from(capture.bytes.toString().replace(' GND ',' VCC '));
    return capture;
  };
  assert.equal(expectBlocked(input,/verification unavailable or failed/i).verification.state,'blocked');
});

test('a valid independently captured ENET cannot be replayed into a different project', () => {
  expectBlocked(fixture({schematicProject:'another-project'}),/ENET payload project/i);
});

test('paired independent captures with identical bytes yield only unreviewed source observations', () => {
  const input = fixture(), result = replaySourceRevision(input);
  assert.equal(result.state,'candidate-unreviewed',result.blockers.join('|'));
  assert.equal(result.verification.state,'verified');
  assert.equal(result.replay.snapshot.snapshot_id,input.snapshotId);
  assert.equal(result.replay.board,'b');
  assert.equal(result.replay.page_uuid,'p');
  assert.equal(result.replay.pcb_uuid,'c');
  assert.deepEqual(result.replay.observations.map(item => item.side),sides);
  for (const {side,identity,observation} of result.replay.observations) {
    const original = input.capture.read(side);
    assert.equal(identity.locator,original.locator);
    assert.equal(identity.file_identity,original.file_identity);
    assert.equal(identity.export_id,original.export_id);
    assert.equal(identity.sha256,sha(original.bytes));
    if (side === 'schematic') {
      assert.equal(observation.summary.bindings,1);
      assert.equal(observation.summary.electrical_verification,'not-run');
    } else {
      assert.equal(observation.scope.pcb_document_uuid,'c');
      assert.equal(observation.summary.exact_single_count,1);
      assert.equal(observation.components[0].endpoints[0].physical_pads[0].local_pad_id,'pad');
      assert.equal(observation.components[0].endpoints[0].agreed_declared_net,net);
      assert.equal(observation.verification.drc,'not-run');
    }
  }
});
