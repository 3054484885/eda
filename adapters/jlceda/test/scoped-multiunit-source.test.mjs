import test from 'node:test';
import assert from 'node:assert/strict';
import {observeProjectReadOnly} from '../build/source-project.js';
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
function binding(edit=()=>{}) {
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
  return observeProjectReadOnly(manifest,files).bindings.find(b=>b.uuid===page);
}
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
