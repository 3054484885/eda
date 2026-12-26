import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {stableJson} from '../build/project-tree.js';
import {compileObservedPageClosure,validateSourceClosureInput} from '../build/source-closure-input.js';
import {observeProjectReadOnly} from '../build/source-project.js';
import {observeEnetPages} from '../build/enet-page-census.js';

const [projectId,boardA,boardB,schA,schB,pageA,pageB,pageC,device,symbol] =
  [...'abcdef0123'].map(c=>c.repeat(16));
const head=(docType,uuid)=>[{type:'DOCHEAD'},{docType,uuid,client:'test'}];
const row=(type,id,data)=>[{type,id,ticket:1},data];
const attr=(parentId,key,value,partId)=>row('ATTR',`${parentId}-${key}`,{parentId,key,value,partId});
const bytes=rows=>Buffer.from(rows.map(([h,b])=>`${JSON.stringify(h)}||${JSON.stringify(b)}|\n`).join(''));
const props=(uid,Designator)=>({'Unique ID':uid,Designator,Device:device,Symbol:symbol});
const component=(uid,designator,net)=>({props:props(uid,designator),pinInfoMap:{'01':{number:'01',name:'IN',net}}});

// Each file deliberately reuses the same local primitive, part and pin identifiers.
function page(uuid,uid,designator) {
  return bytes([head('DEVICE',device),row('META','META',{attributes:{Symbol:symbol}}),
    head('SYMBOL',symbol),row('PART','A',{}),row('PIN','p',{partId:'A'}),
    attr('p','Pin Number','01','A'),attr('p','Pin Name','IN','A'),
    head('SCH_PAGE',uuid),row('COMPONENT','c',{partId:'A'}),
    ...Object.entries(props(uid,designator)).map(([key,value])=>attr('c',key,value))]);
}
function fixture(edit=()=>{}) {
  const manifest='fixture.eprj3';
  const profile={
    boards:{[boardA]:{uuid:boardA,title:'A'},[boardB]:{uuid:boardB,title:'B'}},
    schematics:{[schA]:{uuid:schA,name:'A',board:boardA},[schB]:{uuid:schB,name:'B',board:boardB}},
    sheets:{[pageA]:{uuid:pageA,title:'P',schematic_uuid:schA},[pageB]:{uuid:pageB,title:'Q',schematic_uuid:schA},
      [pageC]:{uuid:pageC,title:'P',schematic_uuid:schB}},pcbs:{},panels:{},
  };
  const files=new Map([[manifest,Buffer.from(JSON.stringify({format:'folder',profile}))],
    ['sch/A/A.ecfg',bytes([head('SCH',schA),row('META','META',{board:boardA})])],
    ['sch/B/B.ecfg',bytes([head('SCH',schB),row('META','META',{board:boardB})])],
    ['sch/A/P.esch2',page(pageA,'a','U1')],['sch/A/Q.esch2',page(pageB,'b','U2')],['sch/B/P.esch2',page(pageC,'c','U3')]]);
  const components={a:component('a','U1',''),b:component('b','U2',' GND '),c:component('c','U3','GND'),x:component('x','U4','GND')};
  edit(components,files);
  const raw=Buffer.from(JSON.stringify({version:'2.0.0',projectId,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},components}));
  const project=observeProjectReadOnly(manifest,files,{project_uuid:projectId,enet:{path:'reader/project-netlist.enet',bytes:raw}});
  return {project,raw};
}
const run=({project,raw},active=pageA)=>observeEnetPages(project,raw,projectId,active);

test('N1 binds all pages to their parent and board while keeping the selected export scope unverified',()=>{
  const {project,raw}=fixture();
  const out=compileObservedPageClosure(project,raw,boardA,pageA,['a']);
  assert.equal(validateSourceClosureInput(JSON.parse(JSON.stringify(out))).valid,true);
  assert.equal(out.status,'blocked');
  assert.equal(out.scope.electrical_state,'emitted-only');
  assert.equal(out.coverage.design_wide_coverage,'unverified');
  assert.equal(out.source_project.snapshot_id,project.revision_witness.source_snapshot_id);
  assert.deepEqual(out.scope.pages.map(p=>[p.uuid,p.board,p.parent]).sort(),
    [[pageA,boardA,schA],[pageB,boardA,schA],[pageC,boardB,schB]].sort());
  assert.deepEqual(out.scope.schematics.map(s=>[s.uuid,s.board]).sort(),[[schA,boardA],[schB,boardB]].sort());
  const census=out.coverage.page_census,expected=run({project,raw});
  assert.equal(census.active_board,boardA);
  assert.equal(census.active_page,pageA);
  assert.equal(census.enet_page_scope,'unknown');
  assert.equal(census.hidden_nets,'unknown');
  assert.equal(census.hierarchical_blocks,'unknown');
  assert.deepEqual(census.pages,expected.pages);
  assert.deepEqual(census.summary,expected.summary);
  assert.deepEqual(census.selected,[{uid:'a',state:'active-page'}]);
  assert.equal(census.sha256,createHash('sha256').update(stableJson(expected)).digest('hex'));
});

test('N1 reports repeated selected IDs on sibling pages and on different boards',()=>{
  for(const [file,uuid] of [['sch/A/Q.esch2',pageB],['sch/B/P.esch2',pageC]]){
    const {project,raw}=fixture((_,files)=>files.set(file,page(uuid,'a','U9')));
    const out=compileObservedPageClosure(project,raw,boardA,pageA,['a']);
    assert.equal(out.status,'blocked');
    assert.ok(out.blockers.some(b=>b.code==='selected-page-ambiguous'&&b.unique_id==='a'));
    assert.deepEqual(out.coverage.page_census.selected,[{uid:'a',state:'multiple-pages'}]);
  }
});

test('N1 rejects mismatched board, non-page identity and same-size ENET substitution',()=>{
  const {project,raw}=fixture();
  const changed=Buffer.from(raw.toString().replace(' GND ',' VCC '));
  assert.equal(changed.length,raw.length);
  assert.throws(()=>compileObservedPageClosure(project,raw,boardB,pageA,['a']),/board/);
  assert.throws(()=>compileObservedPageClosure(project,raw,boardA,schA,['a']),/page/);
  assert.throws(()=>compileObservedPageClosure(project,changed,boardA,pageA,['a']),/ENET witness mismatch/);
});

test('accounts for every export pin without asserting host scope, revision authority or engineering approval',()=>{
  const out=run(fixture());
  assert.equal(out.revision_authority,'unknown');
  assert.equal(out.enet_page_scope,'unknown');
  assert.equal(out.engineering_verified,false);
  assert.equal(out.engineering_gate,'blocked');
  assert.equal(out.summary.export_pins,4);
  assert.deepEqual(out.pins.map(p=>[p.uid,p.number,p.net,p.state,p.page]).sort(),[
    ['a','01','','active-page',pageA],['b','01',' GND ','same-board',pageB],
    ['c','01','GND','other-board',pageC],['x','01','GND','no-source-key',null],
  ]);
  assert.deepEqual(out.pages.map(p=>[p.uuid,p.board,p.exact_pins]).sort(),[[pageA,boardA,1],[pageB,boardA,1],[pageC,boardB,1]].sort());
  const switched=run(fixture(),pageC);
  assert.deepEqual(switched.pins.map(p=>[p.uid,p.state]).sort(),[
    ['a','other-board'],['b','other-board'],['c','active-page'],['x','no-source-key'],
  ]);
});

test('a second page with the same UID blocks attribution even when only the active page matches exactly',()=>{
  for (const designator of ['U1','U9']) {
    const out=run(fixture((_,files)=>files.set('sch/B/P.esch2',page(pageC,'a',designator))));
    const pin=out.pins.find(p=>p.uid==='a');
    assert.equal(pin.state,'multiple-pages');
    assert.equal(pin.page,null);
    assert.equal(out.pages.reduce((sum,p)=>sum+p.exact_pins,0),1);
  }
});

test('symbol and pin name conflicts remain unresolved and cannot count as exact matches',()=>{
  const out=run(fixture(({a,b})=>{
    a.props.Symbol='4'.repeat(16);
    b.pinInfoMap['01'].name='in';
  }));
  for (const uid of ['a','b']) {
    const pin=out.pins.find(p=>p.uid===uid);
    assert.equal(pin.state,'unresolved');
    assert.equal(pin.page,null);
  }
  assert.equal(out.pages.reduce((sum,p)=>sum+p.exact_pins,0),1);
});

test('an extra export pin 1 cannot alias source pin 01 or give an incomplete pin set exact coverage',()=>{
  const out=run(fixture(({a})=>{a.pinInfoMap['1']={number:'1',name:'IN',net:'N1'};}));
  assert.equal(out.summary.export_pins,5);
  assert.deepEqual(out.pins.filter(p=>p.uid==='a').map(p=>[p.number,p.net,p.state,p.page]).sort(),[
    ['01','','unresolved',null],['1','N1','unresolved',null],
  ]);
  assert.equal(out.pages.find(p=>p.uuid===pageA).exact_pins,0);
});

test('rejects different ENET bytes of identical length and a non-page active document',()=>{
  const {project,raw}=fixture();
  const changed=Buffer.from(raw.toString().replace(' GND ',' VCC '));
  assert.equal(changed.length,raw.length);
  assert.notDeepEqual(changed,raw);
  assert.throws(()=>observeEnetPages(project,changed,projectId,pageA));
  assert.throws(()=>observeEnetPages(project,raw,projectId,schA));
  assert.throws(()=>observeEnetPages(project,raw,'0'.repeat(16),pageA));
  project.bindings=project.bindings.filter(b=>b.uuid!==pageC);
  assert.throws(()=>observeEnetPages(project,raw,projectId,pageA),/source pages/);
});

test('a conflicting extra pin name cannot silently inherit a matching primary name',()=>{
  const out=run(fixture(({a})=>{a.pinInfoMap['01'].props={'Pin Name':'OUT'};}));
  assert.deepEqual(out.components.find(c=>c.uid==='a').name_conflicts,['/components/a/pinInfoMap/01']);
  assert.equal(out.pins.find(p=>p.uid==='a').page,null);
  assert.equal(out.summary.by_state.unresolved,1);
});

test('logical page locations retain independent package conflicts and both source locators',()=>{
  const out=run(fixture(({a},files)=>{
    a.props.Footprint='5'.repeat(16);
    const key='sch/A/P.esch2';
    files.set(key,Buffer.concat([files.get(key),bytes([attr('c','Footprint','6'.repeat(16))])]));
  }));
  const pin=out.pins.find(p=>p.uid==='a');
  assert.equal(pin.page,pageA);
  assert.equal(pin.source.component.atom_id,'c');
  assert.equal(pin.source.pin.atom_id,'p');
  assert.equal(pin.footprint_conflict,true);
  assert.equal(out.summary.located_with_footprint_conflict,1);
  assert.equal(out.engineering_gate,'blocked');
});
