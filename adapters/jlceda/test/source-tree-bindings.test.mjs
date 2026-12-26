import test from 'node:test';
import assert from 'node:assert/strict';
import {observeProjectReadOnly} from '../build/source-project.js';
import {bindSourceTree} from '../build/source-tree-bindings.js';

function sample(adjust=()=>{}) {
  const profile={boards:{},schematics:{},sheets:{},pcbs:{},panels:{},simSchematics:{},simulations:{}};
  const files=new Map(),data=[],parentProjectUuid='project';
  const document=(path,docType,uuid,meta)=>{
    adjust(meta,uuid,profile);
    const row=(shell,obj)=>JSON.stringify(shell)+'||'+JSON.stringify(obj)+'|\n';
    files.set(path,Buffer.from(row({type:'DOCHEAD'},{docType,uuid,client:'c'})+row({type:'META',id:'META',ticket:1},meta)));
  };
  for(const board of ['a','b']){
    const name='Main'+board,uuid='sch'+board,layout='pcb'+board;
    profile.boards[board]={uuid:board,title:board};
    profile.schematics[uuid]={uuid,name,board};
    document('sch/'+name+'/'+name+'.ecfg','SCH',uuid,{title:name,board});
    const page=(board==='a'?['P1','P2']:['P1']).map(title=>{
      const id=board+title;
      profile.sheets[id]={uuid:id,title,schematic_uuid:uuid};
      document('sch/'+name+'/'+title+'.esch2','SCH_PAGE',id,{title,schematic:uuid});
      return {itemType:'Schematic Page',uuid:id,name:title,parentSchematicUuid:uuid};
    });
    profile.pcbs[layout]={uuid:layout,title:layout,board,parent_uuid:''};
    document('pcb/'+layout+'.epcb2','PCB',layout,{title:layout,board,parent:''});
    data.push({itemType:'Board',name:board,parentProjectUuid,
      schematic:{itemType:'Schematic',uuid,name,parentBoardName:board,parentProjectUuid,page},
      pcb:{itemType:'PCB',uuid:layout,name:layout,parentBoardName:board,parentProjectUuid}});
  }
  profile.pcbs.free={uuid:'free',title:'Free',board:'',parent_uuid:''};
  document('pcb/Free.epcb2','PCB','free',{title:'Free',board:'',parent:''});
  data.push({itemType:'PCB',uuid:'free',name:'Free',parentBoardName:'',parentProjectUuid});
  profile.panels.x={uuid:'x',title:'Panel'};
  document('panel/Panel.epan2','PANEL','x',{title:'Panel'});
  data.push({itemType:'Panel',uuid:'x',name:'Panel',parentProjectUuid});
  profile.simSchematics.sim={uuid:'sim',title:'Sim'};
  document('sch/Sim/Sim.ecfg','SIMULATION_SCH','sim',{title:'Sim'});
  files.set('sample.eprj3',Buffer.from(JSON.stringify({format:'folder',name:'sample',pcb_count:0,default_sheet:'old',profile})));
  const project=observeProjectReadOnly('sample.eprj3',files,{project_uuid:parentProjectUuid});
  const tree={itemType:'Project',uuid:parentProjectUuid,name:'/sample',friendlyName:'sample',data,teamUuid:'private-team'};
  const context={project_uuid:parentProjectUuid,board_uuid:'a',page_uuid:'aP1',board_identity:'manifest-bound-host-board-uuid-unavailable'};
  return {project,tree,context,read:()=>bindSourceTree(project,tree,context)};
}

test('all boards, same-name pages, standalone PCB, panel and simulation exclusions survive reordering',()=>{
  const {tree,read}=sample();
  tree.data[0].schematic.page.reverse();
  tree.data.reverse();
  const r=read();
  assert.deepEqual(r.summary,{boards:2,schematics:2,pages:3,assigned_pcbs:2,unassigned_pcbs:1,panels:1,simulation_files_outside_tree:1});
  assert.equal(r.documents.length,9);
  assert.deepEqual(r.manifest_hint_discrepancies,['pcb_count-differs-from-profile','default_sheet-not-in-profile']);
  assert.equal(r.outside_tree[0].uuid,'sim');
  assert.equal(r.documents.find(d=>d.uuid==='free').reason,'unassigned-pcb-not-analyzed');
  const p=r.documents.find(d=>d.uuid==='aP1');
  assert.equal(p.host_pointer,'/project/data/3/schematic/page/1');
  assert.equal(p.parent,'scha');
  assert.equal(p.meta_line,2);
  assert.match(p.sha256,/^[a-f0-9]{64}$/);
  assert.equal(r.engineering_gate,'blocked');
  assert.equal(r.engineering_verified,false);
  for(const key of ['revision_authority','enet_page_scope','hierarchy_coverage','simulation_coverage'])assert.equal(r[key],'unknown');
  assert.ok(!JSON.stringify(r).includes('private-team'));
});
test('reported board UUID must agree with both manifest and context',()=>{
  const {tree,context,read}=sample();
  tree.data[0].uuid='a';
  assert.throws(read);
  context.board_identity='host-board-uuid';
  assert.equal(read().boards[0].board_identity,'host-board-uuid');
  tree.data[1].uuid='a';
  assert.throws(read);
});
test('reject omissions, extra or duplicate documents, alias fields and wrong parent even away from the active page',()=>{
  for(const change of [
    (a,b)=>b.schematic.page.pop(),a=>a.schematic.page.push({...a.schematic.page[0],uuid:'extra'}),
    (a,b)=>b.schematic.page.push(b.schematic.page[0]),(a,b)=>b.schematic.pages=[],
    (a,b)=>b.schematic.page[0].parentSchematicUuid=a.schematic.uuid,
    (a,b)=>b.schematic.page[0].name='P2',(a,b)=>b.schematic.parentBoardName='a',
    (a,b)=>b.parentProjectUuid='other',(a,b)=>b.pcb.parentBoardName='a',
    (a,b)=>b.pcb.uuid=a.pcb.uuid,(a,b)=>b.pcb=null,(a,b)=>b.name='a',
    (a,b,t)=>t.data.pop(),(a,b,t)=>t.data.splice(2,1),(a,b,t)=>t.data[2].parentBoardName='b',
    (a,b,t)=>t.data.push({itemType:'Unknown'}),(a,b,t)=>t.uuid='other',
    (a,b,t)=>t.name='/renamed',(a,b,t)=>t.friendlyName='wrong',
    (a,b,t,c)=>c.page_uuid='bP1',(a,b,t,c)=>c.board_identity='host-board-uuid',
    (a,b,t,c)=>{c.project_uuid=t.uuid='other';},
  ]){
    const {tree,context,read}=sample();
    change(tree.data[0],tree.data[1],tree,context);
    assert.throws(read,/project tree/,String(change));
  }
});
test('matching manifest and host cannot override conflicting source META or ambiguous board names',()=>{
  for(const [id,key,value] of [['bP1','schematic','scha'],['pcbb','board','a'],['pcba','parent','nested'],['x','title','Other']]){
    const {read}=sample((meta,uuid)=>{if(id===uuid)meta[key]=value;});
    assert.throws(read,/META/);
  }
  assert.throws(sample((_,uuid,p)=>{if(uuid==='sim')p.boards.b.title='a';}).read,/profile/);
  assert.throws(sample((_,uuid,p)=>{if(uuid==='sim')p.pages={fake:{uuid:'fake'}};}).read,/profile sections/);
  const {project,read}=sample();
  project.revision_witness.project_uuid=null;
  assert.throws(read,/project\/uuid/);
});
