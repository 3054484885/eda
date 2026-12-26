import test from 'node:test';
import assert from 'node:assert/strict';
import {observeProjectReadOnly} from '../build/source-project.js';
import {compareCensus} from '../build/pair-census.js';

function sample(){
  const files=new Map(),parentProjectUuid='f'.repeat(32);
  const profile={boards:{},schematics:{},sheets:{},pcbs:{},panels:{},simSchematics:{},simulations:{}};
  const row=(shell,data)=>JSON.stringify(shell)+'||'+JSON.stringify(data)+'|\n';
  function document(path,docType,uuid,meta){
    files.set(path,Buffer.from(row({type:'DOCHEAD'},{docType,uuid,client:'c'})+
      row({type:'META',id:'META',ticket:1},meta)));
  }
  const data=['a','b'].map(label=>{
    const board=label.repeat(32),uuid='1'+board.slice(1),layout='2'+board.slice(1);
    const name='Main'+label,title='Layout'+label;
    profile.boards[board]={uuid:board,title:label,zIndex:1};
    profile.schematics[uuid]={uuid,name,board};
    document('sch/'+name+'/'+name+'.ecfg','SCH',uuid,{title:name,board});
    const page=['P1','P2'].map((title,i)=>{
      const id=String(i+3)+board.slice(1);
      profile.sheets[id]={uuid:id,title,schematic_uuid:uuid};
      document('sch/'+name+'/'+title+'.esch2','SCH_PAGE',id,{title,schematic:uuid});
      return {itemType:'Schematic Page',uuid:id,name:title,parentSchematicUuid:uuid};
    });
    profile.pcbs[layout]={uuid:layout,title,board,parent_uuid:''};
    document('pcb/'+title+'.epcb2','PCB',layout,{title,board,parent:''});
    return {itemType:'Board',name:label,parentProjectUuid,
      schematic:{itemType:'Schematic',uuid,name,parentBoardName:label,parentProjectUuid,page},
      pcb:{itemType:'PCB',uuid:layout,name:title,parentBoardName:label,parentProjectUuid}};
  });
  files.set('sample.eprj3',Buffer.from(JSON.stringify({format:'folder',name:'sample',profile})));
  const source=observeProjectReadOnly('sample.eprj3',files,{project_uuid:parentProjectUuid});
  const project={itemType:'Project',uuid:parentProjectUuid,name:'/sample',friendlyName:'sample',data};
  const snapshot=()=>({project:structuredClone(project),boards:structuredClone(data),
    pages:structuredClone(data.flatMap(b=>b.schematic.page)),pcbs:structuredClone(data.map(b=>b.pcb))});
  const census={before:snapshot(),after:snapshot()};
  const context={project_uuid:parentProjectUuid,board_uuid:'a'.repeat(32),
    page_uuid:data[0].schematic.page[0].uuid,board_identity:'manifest-bound-host-board-uuid-unavailable',
    schematic_uuid:data[0].schematic.uuid,pcb_uuid:data[0].pcb.uuid};
  return {...census,context,read:()=>compareCensus(source,census,context)};
}

test('independent inventories tolerate ordering and repeated page names across boards',()=>{
  const {before,after,read}=sample();
  before.pages.reverse();
  after.project.data.reverse();
  after.boards[1].schematic.page.reverse();
  after.pcbs.reverse();
  const result=read();
  assert.equal(result.summary.boards,2);
  assert.equal(result.summary.pages,4);
  assert.equal(result.revision_authority,'unknown');
  assert.equal(result.enet_page_scope,'unknown');
});

test('board list UUID and order are separate manifest-backed observations, never inferred from name',()=>{
  const make=()=>{
    const s=sample();
    for(const side of [s.before,s.after])Object.assign(side.boards[0],{uuid:s.context.board_uuid,zIndex:1});
    return s;
  };
  assert.equal(sample().read().board_ids[0].enumerated_uuid,null);
  const s=make();
  assert.deepEqual(s.read().board_ids[0],{manifest_uuid:s.context.board_uuid,enumerated_uuid:s.context.board_uuid,z_index:1});
  for(const change of [b=>b.uuid='b'.repeat(32),b=>delete b.uuid,b=>b.zIndex=2,b=>delete b.zIndex,
    b=>b.extra=true,b=>b.uuid=null]){
    const x=make();
    change(x.after.boards[0]);
    assert.throws(x.read);
  }
});

test('each inventory rejects omissions, duplicates and same-size substitutions in either snapshot',()=>{
  for(const phase of ['before','after'])for(const key of ['boards','pages','pcbs']){
    for(const change of [xs=>xs.pop(),xs=>xs[1]=structuredClone(xs[0]),
      xs=>xs[1][key==='boards'?'name':'uuid']='e'.repeat(32)]){
      const s=sample();
      change(s[phase][key]);
      assert.throws(s.read,phase+' '+key+' '+change);
    }
  }
});

test('wrong parents, nested drift and cross-board active selections fail closed',()=>{
  for(const change of [
    ({before:b})=>b.boards[0].schematic.page[0].showTitleBlock=true,
    ({after:a})=>a.boards[0].schematic.page[0].titleBlockData={},
    ({after:a})=>delete a.pcbs[1].parentBoardName,
    ({before:b})=>b.pages[2].parentSchematicUuid=b.boards[0].schematic.uuid,
    ({after:a})=>a.pcbs[1].parentBoardName='a',
    ({after:a})=>a.boards[1].schematic.page.pop(),
    ({before:b})=>b.boards[1].pcb=b.boards[0].pcb,
    ({after:a})=>a.project.data[1].schematic.page[1].name='renamed',
    ({after:a,context:c})=>c.page_uuid=a.pages[2].uuid,
    ({after:a,context:c})=>c.pcb_uuid=a.pcbs[1].uuid,
    ({after:a,context:c})=>c.schematic_uuid=a.boards[1].schematic.uuid,
  ]){
    const s=sample();
    change(s);
    assert.throws(s.read,String(change));
  }
});

test('census failures retain a stable diagnostic path for the blocked receipt',()=>{
  const s=sample();
  s.before.boards[0].schematic.page[0].titleBlockData={changed:true};
  assert.throws(s.read,e=>e.code==='census-mismatch'&&
    e.path==='/boards/a/nested'&&/nested/.test(e.message));
});
