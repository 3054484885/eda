import test from 'node:test';
import assert from 'node:assert/strict';
import {observeProjectReadOnly} from '../build/source-project.js';
import {observeCorrespondence} from '../build/source-correspondence.js';
import {compileObservedPageClosure,compileSourceClosureInput,compileWitnessedPageClosure} from '../build/source-closure-input.js';
import {deriveScopedMultiunitSource} from '../build/scoped-multiunit-source.js';

const [board,page,schematic,device,symbol]=['a','b','c','d','e'].map(c=>c.repeat(16));
const manifest='Test.eprj3';
const pagePath='sch/S/P.esch2';
const atom=(type,id,body)=>[{type,id,ticket:1},body];
const head=(docType,uuid)=>[{type:'DOCHEAD'},{docType,uuid,client:'fixture'}];
const inline=(id,key,value)=>atom('ATTR',`${id}-${key}`,{parentId:id,key,value});
const pin=(id,partId,number,name)=>[
  atom('PIN',id,{partId}),
  atom('ATTR',`${id}-number`,{partId,parentId:id,key:'Pin Number',value:number}),
  atom('ATTR',`${id}-name`,{partId,parentId:id,key:'Pin Name',value:name}),
];
const component=(id,partId,uid='group-1',designator='U1')=>[
  atom('COMPONENT',id,{partId,attrs:{}}), inline(id,'Device',device),
  inline(id,'Unique ID',uid), inline(id,'Designator',designator),
];
const bytes=rows=>Buffer.from(rows.map(([h,b])=>`${JSON.stringify(h)}||${b===null?'':JSON.stringify(b)}|\n`).join(''));
const remove=(rows,id)=>rows.splice(rows.findIndex(([h])=>h.id===id),1);
const data=(rows,id)=>rows.find(([h])=>h.id===id)[1];
function sourceFiles(edit=()=>{}) {
  const libraries=[head('SYMBOL',symbol),atom('PART','A',{}),atom('PART','B',{}),
    ...pin('pb','B','02','Pin B'), ...pin('pa','A','1','Pin A'),
    head('DEVICE',device),atom('META','META',{attributes:{Symbol:symbol}})];
  const components=[...component('p2','B'),...component('p1','A'),
    atom('COMPONENT','gnd',{partId:'GND'}),inline('gnd','Device',device)];
  edit(libraries,components);
  const files=new Map([
    [manifest,Buffer.from(JSON.stringify({format:'folder',profile:{boards:{[board]:{uuid:board,title:'Board'}},
      schematics:{[schematic]:{uuid:schematic,name:'S',board}},sheets:{[page]:{uuid:page,schematic_uuid:schematic,title:'P'}},pcbs:{},panels:{}}}))],
    ['sch/S/S.ecfg',bytes([head('SCH',schematic),atom('META','META',{board})])],
    [pagePath,bytes([...libraries,head('SCH_PAGE',page),...components])],
  ]);
  return files;
}
const sourceProject=edit=>observeProjectReadOnly(manifest,sourceFiles(edit));
const binding=edit=>sourceProject(edit).bindings.find(b=>b.uuid===page);
const closure=project=>compileSourceClosureInput(project,observeCorrespondence(project,'scoped-readonly'),{
  selected_board_uuid:board,selected_page_uuid:page,selected_unique_ids:['group-1'],
});
const expected={unique_id:'group-1',designator:'U1',device,symbol,units:[
  {primitive_id:'p1',part_id:'A',pins:[{source_pin_id:'pa',number:'1',name:'Pin A'}]},
  {primitive_id:'p2',part_id:'B',pins:[{source_pin_id:'pb',number:'02',name:'Pin B'}]},
]};

test('exact selected-page witness groups physical identity while retaining every primitive and pin',()=>{
  const b=binding((libs,rows)=>{
    rows.push(inline('p2','Symbol',symbol));
    rows.push(...component('q2','B','group-0','U2'),...component('q1','A','group-0','U2'));
    libs.splice(5,0,atom('PIN','deleted-marker',null));
  });
  const result=deriveScopedMultiunitSource(b);
  assert.deepEqual(result.map(g=>g.unique_id),['group-0','group-1']);
  assert.deepEqual(result[1],expected);
  result[0].units[0].pins[0].number='mutated';
  assert.deepEqual(result[1],expected);
  assert.deepEqual(deriveScopedMultiunitSource(b)[1],expected);
});

test('source without repeated physical IDs yields no witness, with no state upgrade',()=>{
  const result=deriveScopedMultiunitSource(binding((_,rows)=>{
    data(rows,'p2-Unique ID').value='other'; data(rows,'p2-Designator').value='U2';
  }));
  assert.deepEqual(result,[]);
  assert.throws(()=>deriveScopedMultiunitSource({...binding(),board:null}),/page binding/);
  assert.throws(()=>deriveScopedMultiunitSource({...binding(),uuid:'f'.repeat(16)}),/does not match binding/);
});

test('reject ambiguous or incomplete component identity before making a grouping claim',()=>{
  const cases=[
    [rows=>remove(rows,'p2-Unique ID'),/Unique ID attribute/],
    [rows=>rows.push(atom('ATTR','extra-uid',{parentId:'p2',key:'Unique ID',value:'group-1'})),/Unique ID attribute/],
    [rows=>remove(rows,'p2-Designator'),/Designator attribute/],
    [rows=>data(rows,'p2-Designator').value='U2',/Conflicting multi-unit/],
    [rows=>data(rows,'p2-Device').value='f'.repeat(16),/embedded source device/i],
    [rows=>rows.push(inline('p2','Symbol','f'.repeat(16))),/Conflicting multi-unit/],
    [rows=>data(rows,'p2').attrs={'Unique ID':'different'},/Conflicting inline/],
    [rows=>rows.push(...component('p3','B','other','U1')),/Conflicting Unique ID/],
    [rows=>data(rows,'p2').partId='A',/duplicate source unit/],
    [rows=>data(rows,'p2').partId='missing',/Missing.*source unit/],
  ];
  for(const [edit,reason] of cases) assert.throws(()=>deriveScopedMultiunitSource(binding((_,rows)=>edit(rows))),reason);
});

test('reject ambiguous library links, incomplete partitions, and duplicate or unknown physical pin claims',()=>{
  const cases=[
    [rows=>data(rows,'META').attributes.Symbol='f'.repeat(16),/embedded source symbol/i],
    [rows=>rows.push(atom('META','extra-meta',{attributes:{Symbol:symbol}})),/ambiguous embedded device/],
    [rows=>rows.splice(3,0,atom('PART','C',{}),...pin('pc','C','3','Pin C')),/Incomplete selected-page/],
    [rows=>data(rows,'pa').partId='missing',/source PIN part/],
    [rows=>data(rows,'pb-number').value='1',/Duplicate physical pin/],
    [rows=>data(rows,'pb-number').value=2,/Pin Number attribute/],
    [rows=>data(rows,'pa-name').value=null,/Pin Name attribute/],
    [rows=>data(rows,'pa-name').partId='B',/do not belong/],
    [rows=>rows.splice(3,0,atom('ATTR','duplicate-number',{parentId:'pa',partId:'A',key:'Pin Number',value:'1'})),/ambiguous source Pin Number/],
    [rows=>remove(rows,'pa'),/complete pin evidence/],
  ];
  for(const [edit,reason] of cases) assert.throws(()=>deriveScopedMultiunitSource(binding(edit)),reason);
});

test('source closure traces multi-unit pins to SYMBOL without filling missing instance identities',()=>{
  const project=sourceProject(),out=closure(project);
  const observation=project.bindings.find(b=>b.uuid===page).observation;
  const atoms=observation.documents.find(d=>d.uuid===symbol).atoms;
  assert.equal(out.status,'blocked');
  assert.equal(out.logical_components.length,1);
  assert.equal(out.logical_components[0].state,'candidate');
  assert.equal(out.primitives.length,2);
  assert.ok(!out.blockers.some(b=>['multiunit-identity-ambiguous','primitive-pin-locator-missing'].includes(b.code)));
  for(const {primitive_id,part_id,pins} of expected.units) {
    const p=out.primitives.find(row=>row.primitive_id===primitive_id);
    assert.equal(p.part_id,part_id);
    assert.equal(p.pin_basis,'device-symbol-part');
    assert.equal(p.state,'unresolved');
    for(const field of ['symbol','footprint']) {
      assert.equal(p.identity[field].state,'missing');
      assert.ok(out.blockers.some(b=>b.primitive_id===primitive_id&&b.code===`primitive-${field}-locator-missing`));
    }
    assert.deepEqual(p.pins.map(pin=>({source_pin_id:pin.pin_id,number:pin.number.value,name:pin.name.value})),pins);
    for(const pin of p.pins) {
      const atom=atoms.find(a=>a.type==='PIN'&&a.id===pin.pin_id);
      assert.deepEqual(pin.source_locator,{path:pagePath,sha256:observation.source.sha256,
        document_uuid:symbol,document_type:'SYMBOL',line:atom.line,atom_id:atom.id});
      assert.equal(pin.net,null);
      assert.equal(pin.intentional_nc,'unknown');
    }
  }
});

test('source closure keeps ambiguous multi-unit identities blocked without partial pin recovery',()=>{
  const cases=[
    ['repeated unit',(_,rows)=>data(rows,'p2').partId='A'],
    ['uncovered part',libs=>libs.splice(3,0,atom('PART','C',{}),...pin('pc','C','3','Pin C'))],
    ['ambiguous device',libs=>libs.push(atom('META','extra-meta',{attributes:{Symbol:symbol}}))],
    ['duplicate number',libs=>data(libs,'pb-number').value='1'],
    ['cross-part name',libs=>data(libs,'pa-name').partId='B'],
  ];
  for(const [label,edit] of cases) {
    const out=closure(sourceProject(edit));
    assert.equal(out.status,'blocked',label);
    assert.equal(out.logical_components[0].state,'conflict',label);
    assert.ok(out.blockers.some(b=>b.code==='multiunit-identity-ambiguous'),label);
    assert.deepEqual(out.primitives.map(p=>p.pins),[[],[]],label);
  }
});

test('selected scope cannot hide a dropped unit, a stale locator or an absent UID',()=>{
  const project=sourceProject();
  for(const mutate of [
    rows=>rows.splice(0,1),
    rows=>rows[0].source.line++,
    rows=>rows[0].source.sha256='0'.repeat(64),
    rows=>rows[0].source.path='sch/elsewhere.esch2',
  ]){
    const observed=observeCorrespondence(project,'scoped-readonly');
    mutate(observed.components);
    const out=compileSourceClosureInput(project,observed,{
      selected_board_uuid:board,selected_page_uuid:page,selected_unique_ids:['group-1','absent']});
    assert.equal(out.logical_components[0].state,'conflict');
    assert.ok(out.primitives.every(p=>!p.pins.length));
    assert.ok(out.blockers.some(b=>b.code==='selected-unique-id-missing'&&b.unique_id==='absent'));
  }
  const partial=closure(sourceProject((_,rows)=>rows.splice(0,4)));
  assert.equal(partial.logical_components[0].state,'conflict');
});

const [projectId,pcb,footprint,other]=[...'0123'].map(c=>c.repeat(16));
const padNet=(number,id,padNet)=>atom('PAD_NET',JSON.stringify(['PAD_NET','u',number,id]),{padNet});
function pcbFixture(edit=()=>{},capture) {
  const props={'Unique ID':'group-1',Designator:'U1',Device:device,Symbol:symbol,Footprint:footprint};
  const pinInfoMap={'1':{number:'1',name:'Pin A',net:'VCC'},'02':{number:'02',name:'Pin B',net:'GND'}};
  const library=[head('DEVICE',device),atom('META','META',{attributes:{Symbol:symbol,Footprint:footprint}})];
  const pads=[atom('PAD','x',{num:'1'}),atom('PAD','y',{num:'02'})];
  const parts=[...component('u',''),inline('u','Footprint',footprint)];
  const nets=[padNet('1','x','VCC'),padNet('02','y','GND')];
  const layouts=[[pcb,'Board']];
  const files=sourceFiles(sch=>{
    data(sch,'META').attributes.Footprint=footprint;
    edit({sch,library,pads,parts,nets,props,pinInfoMap,layouts});
  });
  const folder=JSON.parse(files.get(manifest));
  for(const [uuid,title] of layouts){
    folder.profile.pcbs[uuid]={uuid,title,board,parent_uuid:''};
    files.set('pcb/'+title+'.epcb2',bytes([...library,head('FOOTPRINT',footprint),...pads,
      head('PCB',uuid),atom('META','META',{board,title,parent:''}),...parts,...nets]));
  }
  files.set(manifest,Buffer.from(JSON.stringify(folder)));
  const raw=Buffer.from(JSON.stringify({version:'2.0.0',projectId,designRule:{},differentialPair:{},
    netClass:{},equalLengthNetGroup:{},components:{'group-1':{props,pinInfoMap}}}));
  capture?.(files);
  const project=observeProjectReadOnly(manifest,files,{project_uuid:projectId,enet:{path:'reader/project-netlist.enet',bytes:raw}});
  return [project,raw,board,page,['group-1']];
}
const pcbState=out=>out.relations.find(r=>r.kind==='schematic-pcb')?.state;
const unresolved=out=>out.blockers.some(b=>b.code==='pcb-lineage-unresolved');

test('revision port requires the entire raw project and one exact ENET while retaining electrical blockers',()=>{
  const files=new Map();
  const [project,raw]=pcbFixture(undefined,source=>{for(const [k,v] of source)files.set(k,v);});
  const w=project.revision_witness;
  const run={project_uuid:projectId,snapshot_id:w.source_snapshot_id,root_sha256:w.inventory.sha256,run_id:'run'};
  const authority={...run,evidence_id:'id',authority:'host-readback',observed_value:'r1',
    locator:'source/revision',verification_state:'observed'};
  const enet={bytes:raw,path:'reader/project-netlist.enet'};
  const roles={[manifest]:'manifest',[pagePath]:'schematic-page','sch/S/S.ecfg':'binding','pcb/Board.epcb2':'pcb-page'};
  const artifacts=[...project.inventory,{path:enet.path,bytes:raw.length,sha256:w.enet_binding.sha256}].map(
    ({path:locator,bytes,sha256})=>({...run,locator,bytes,sha256,kind:roles[locator]??'enet',
      authority_evidence_id:'id',revision:'r1',coverage:'complete'}));
  const receipt={status:'verified',reason:'test only',inventory_sha256:run.root_sha256,artifacts};
  const read=(input=enet,port={verify:()=>structuredClone(receipt)})=>
    compileWitnessedPageClosure(manifest,files,input,board,page,['group-1'],run,authority,port);
  const out=read();
  assert.equal(out.status,'blocked');
  assert.equal(out.source_project.revision,'r1');
  assert.equal(out.scope.exports[0].revision,'r1');
  assert.equal(out.coverage.revision_receipt.artifact_count,5);
  assert.equal(out.blockers.some(b=>b.code.startsWith('revision-')),false);
  for(const code of ['primitive-footprint-locator-missing','primitive-symbol-locator-missing',
    'pin-pad-mapping-unverified','electrical-scope-emitted-only'])assert.ok(out.blockers.some(b=>b.code===code));
  assert.throws(()=>read(enet,null),/Independent revision/);
  assert.throws(()=>read({...enet,path:'../other.enet'}));
  assert.throws(()=>read({...enet,path:pagePath}),/Separate ENET/);
  assert.throws(()=>read({...enet,path:'other.enet'}),/Independent revision/);
  assert.throws(()=>read({...enet,bytes:Buffer.concat([raw,Buffer.from(' ')])}),/Independent revision/);
  for(const item of artifacts){
    const altered=artifacts.filter(a=>a!==item);
    assert.throws(()=>read(enet,{verify:()=>({...receipt,artifacts:altered})}),/Independent revision/);
  }
  files.set('more.txt',Buffer.from('ancillary'));
  assert.throws(()=>read(),/Independent revision/);
  files.delete('more.txt');
  const folder=JSON.parse(files.get(manifest));
  folder.profile.schematics[schematic].version='stale';
  files.set(manifest,Buffer.from(JSON.stringify(folder)));
  let calls=0;
  assert.throws(()=>read(enet,{verify(){calls++;return receipt;}}),/preconditions/);
  assert.equal(calls,0);
});

const simulationGroup='4'.repeat(16),simulationPage='5'.repeat(16),detachedPcb='6'.repeat(16);
const supportedRevisionDocument={section:'schematics',uuid:schematic,path:'sch/S/S.ecfg',kind:'SCH',
  declaration:{name:'S',board},meta:{board}};
const excludedRevisionDocuments=[
  {section:'simSchematics',uuid:simulationGroup,path:'sch/Sim/Sim.ecfg',kind:'SIMULATION_SCH',
    declaration:{title:'Sim'},meta:{title:'Sim'}},
  {section:'simulations',uuid:simulationPage,path:'sch/Sim/SimPage.esch2',kind:'SIMULATION',
    declaration:{title:'SimPage',simSchematic:simulationGroup,docType:8},
    meta:{title:'SimPage',simSchematic:simulationGroup,docType:8}},
  {section:'pcbs',uuid:detachedPcb,path:'pcb/Detached.epcb2',kind:'PCB',
    declaration:{title:'Detached',board:'',parent_uuid:''},meta:{title:'Detached',board:'',parent:''}},
];

function revisionDocumentsFixture(editHeader=()=>{},editManifest=()=>{}) {
  const files=new Map();
  const [,raw]=pcbFixture(undefined,source=>{for(const [key,value] of source)files.set(key,value);});
  const folder=JSON.parse(files.get(manifest));
  const revisionFields={version:3,updateTime:123,editVersion:4};
  for(const {section,uuid,path,kind,declaration,meta} of [supportedRevisionDocument,...excludedRevisionDocuments]){
    folder.profile[section]??={};
    const entry={uuid,...declaration,...revisionFields};
    editManifest(path,entry);
    folder.profile[section][uuid]=entry;
    const primary=head(kind,uuid);
    Object.assign(primary[1],revisionFields);
    editHeader(path,primary[1]);
    files.set(path,bytes([primary,atom('META','META',meta)]));
  }
  files.set(manifest,Buffer.from(JSON.stringify(folder)));
  const enet={path:'reader/project-netlist.enet',bytes:raw};
  const project=observeProjectReadOnly(manifest,files,{project_uuid:projectId,enet});
  const witness=project.revision_witness;
  const run={project_uuid:projectId,snapshot_id:witness.source_snapshot_id,root_sha256:witness.inventory.sha256,run_id:'run'};
  const authority={...run,evidence_id:'id',authority:'host-readback',observed_value:'r1',
    locator:'source/revision',verification_state:'observed'};
  const roles={[manifest]:'manifest',[pagePath]:'schematic-page','sch/S/S.ecfg':'binding',
    'pcb/Board.epcb2':'pcb-page',[enet.path]:'enet'};
  for(const {path} of excludedRevisionDocuments)roles[path]='binding';
  const artifacts=[...project.inventory,{path:enet.path,bytes:raw.length,sha256:witness.enet_binding.sha256}].map(
    ({path:locator,bytes,sha256})=>({...run,locator,bytes,sha256,kind:roles[locator],
      authority_evidence_id:'id',revision:'r1',coverage:'complete'}));
  const receipt={status:'verified',reason:'test only',inventory_sha256:run.root_sha256,artifacts};
  let calls=0;
  const verifier={verify(){calls++;return structuredClone(receipt);}};
  return {project,read:()=>compileWitnessedPageClosure(manifest,files,enet,board,page,['group-1'],run,authority,verifier),
    verifierCalls:()=>calls};
}

test('the revision port counts matching simulation and unassigned PCB bytes while preserving electrical blockers',()=>{
  const fixture=revisionDocumentsFixture();
  assert.equal(fixture.project.excluded_design_files.length,excludedRevisionDocuments.length);
  const output=fixture.read();
  assert.equal(fixture.verifierCalls(),1);
  assert.equal(output.source_project.revision,'r1');
  assert.equal(output.coverage.revision_receipt.artifact_count,fixture.project.inventory.length+1);
  assert.equal(output.status,'blocked');
  assert.equal(output.scope.electrical_state,'emitted-only');
  assert.equal(output.blockers.some(blocker=>blocker.code.startsWith('revision-')),false);
  for(const code of ['simulation-files-unmapped','unassigned-pcb-not-analyzed','pin-pad-mapping-unverified'])
    assert.ok(output.blockers.some(blocker=>blocker.code===code),code);
});

for(const {kind,path} of excludedRevisionDocuments){
  for(const field of ['version','updateTime','editVersion']){
    for(const failure of ['conflicting','missing']){
      test(`the revision port rejects ${kind} with ${failure} DOCHEAD ${field} before calling authority`,()=>{
        const fixture=revisionDocumentsFixture((locator,header)=>{
          if(locator!==path)return;
          if(failure==='missing')delete header[field];
          else header[field]++;
        });
        assert.equal(fixture.project.kind,'jlceda-source-project-scoped-observation');
        assert.ok(fixture.project.excluded_design_files.some(entry=>entry.path===path));
        assert.throws(fixture.read,/Source revision preconditions failed/);
        assert.equal(fixture.verifierCalls(),0);
      });
    }
  }
}

const revisionTypeDocuments=[supportedRevisionDocument,excludedRevisionDocuments[0]];
const invalidRevisionFields=[
  ['manifest array','version',[3],3],
  ['manifest object','editVersion',{},4],
  ['manifest null without a DOCHEAD peer','updateTime',null,undefined],
  ['manifest boolean','version',true,'true'],
  ['DOCHEAD array','version',3,[3]],
  ['DOCHEAD object','updateTime','[object Object]',{}],
  ['DOCHEAD null','editVersion','null',null],
  ['DOCHEAD boolean without a manifest peer','version',undefined,true],
];
for(const {kind,path} of revisionTypeDocuments){
  for(const [failure,field,declared,observed] of invalidRevisionFields){
    test(`the revision port rejects ${kind} ${failure} in ${field} before calling authority`,()=>{
      const edit=(value)=>(locator,record)=>{
        if(locator!==path)return;
        if(value===undefined)delete record[field];
        else record[field]=value;
      };
      const fixture=revisionDocumentsFixture(edit(observed),edit(declared));
      assert.equal(fixture.project.kind,'jlceda-source-project-scoped-observation');
      assert.throws(fixture.read,error=>error.message.includes('Source revision preconditions failed')&&
        error.message.includes(`${path}#${field}`));
      assert.equal(fixture.verifierCalls(),0);
    });
  }
}

test('the revision port accepts scalar equivalents and fields omitted on both sides',()=>{
  const paths=new Set(revisionTypeDocuments.map(({path})=>path));
  const omit=(locator,record)=>{
    if(!paths.has(locator))return;
    delete record.editVersion;
  };
  const fixture=revisionDocumentsFixture((locator,header)=>{
    if(!paths.has(locator))return;
    omit(locator,header);
    header.version='3';
    Object.defineProperty(header,'__proto__',{value:{editVersion:999},enumerable:true});
  },omit);
  const output=fixture.read();
  assert.equal(fixture.verifierCalls(),1);
  assert.equal(output.source_project.revision,'r1');
  assert.equal(output.coverage.revision_receipt.artifact_count,fixture.project.inventory.length+1);
  assert.equal(output.status,'blocked');
  assert.equal(output.scope.electrical_state,'emitted-only');
});

test('PCB corroboration is opt-in and never supplies missing schematic instance claims',()=>{
  const args=pcbFixture(),legacy=compileObservedPageClosure(...args);
  assert.equal(legacy.status,'blocked');
  assert.ok(unresolved(legacy));
  assert.equal(pcbState(legacy),'unknown');
  const out=compileObservedPageClosure(...args,'pcb-identity');
  assert.equal(pcbState(out),'identity-candidate');
  assert.equal(unresolved(out),false);
  assert.equal(out.status,'blocked');
  assert.ok(out.blockers.some(b=>b.code==='pin-pad-mapping-unverified'));
  assert.equal(out.primitives.length,2);
  for(const p of out.primitives){
    assert.equal(p.identity.symbol.state,'missing');
    assert.equal(p.identity.footprint.state,'missing');
  }
});

test('PCB identity requires unique local links and complete, literal PAD_NET evidence',()=>{
  for(const [label,edit] of [
    ['second PCB on same board',({layouts})=>layouts.push([other,'Second'])],
    ['same UID but other name',({parts})=>parts.push(...component('v','','group-1','U2'))],
    ['same name but other UID',({parts})=>parts.push(...component('v','','group-2','U1'))],
    ['two channel claims differ',({parts,props})=>{parts.push(inline('u','Channel ID','a'));props['Channel ID']='b';}],
    ['inline UID collision',({parts})=>data(parts,'u').attrs['Unique ID']='group-1'],
    ['duplicate PCB instance',({parts})=>parts.push(...component('v',''),inline('v','Footprint',footprint))],
    ['other UID',({parts})=>data(parts,'u-Unique ID').value='group-2'],
    ['other designator',({parts})=>data(parts,'u-Designator').value='U2'],
    ['other device',({parts})=>data(parts,'u-Device').value=other],
    ['other footprint',({parts})=>data(parts,'u-Footprint').value=other],
    ['missing PCB device metadata',({library})=>library.pop()],
    ['ambiguous PCB device metadata',({library})=>library.push(atom('META','another',data(library,'META')))],
    ['other PCB device symbol',({library})=>data(library,'META').attributes.Symbol=other],
    ['other PCB device footprint',({library})=>data(library,'META').attributes.Footprint=other],
    ['other SCH device footprint',({sch})=>data(sch,'META').attributes.Footprint=other],
    ['other export footprint',({props})=>props.Footprint=other],
    ['duplicate pad number',({pads})=>pads.push(atom('PAD','z',{num:'02'}))],
    ['missing pad',({pads})=>pads.pop()],
    ['missing declaration',({nets})=>nets.pop()],
    ['extra declaration',({nets})=>nets.push(padNet('02','x','GND'))],
    ['wrong local pad',({nets})=>nets[1]=padNet('02','x','GND')],
    ['lost leading zero',({nets})=>nets[1]=padNet('2','y','GND')],
    ['net whitespace',({nets})=>nets[1]=padNet('02','y','GND ')],
    ['matching empty net',({nets,pinInfoMap})=>{pinInfoMap['02'].net='';nets[1]=padNet('02','y','');}],
  ]){
    const args=pcbFixture(edit);
    const out=compileObservedPageClosure(...args,'pcb-identity');
    assert.equal(out.status,'blocked',label);
    assert.notEqual(pcbState(out),'identity-candidate',label);
    assert.ok(unresolved(out),label);
  }
});
