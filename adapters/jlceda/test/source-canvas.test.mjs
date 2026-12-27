import test from 'node:test';
import assert from 'node:assert/strict';
import {observeBundle} from '../build/source-bundle.js';
import {prepareCanvasComparison,prepareSourceEndpoints} from '../build/source-endpoints.js';

const row=(type,id,data)=>JSON.stringify({type,id,ticket:1})+'||'+JSON.stringify(data)+'|\n';
const head=(docType,uuid)=>row('DOCHEAD',undefined,{docType,uuid,client:'fixture'});
const origin={originX:-50,originY:-20,yAxisDirection:'up'};
const attr=(id,key,value)=>row('ATTR',id,{parentId:'c',key,value});
const meta={attributes:{Symbol:'sym'}};
function fixture({canvas=[origin],pin={},instance={},extra='',deviceExtra=''}={}){
  return observeBundle('canvas.epru',Buffer.from(
    head('DEVICE','dev')+row('META','META',meta)+deviceExtra+
    head('SYMBOL','sym')+canvas.map((v,i)=>row('CANVAS',i?'other':'CANVAS',v)).join('')+
    row('PART','part',{})+row('PIN','pin',{partId:'part',x:-42,y:-23,yAxisDirection:'up',...pin})+
    row('ATTR','number',{parentId:'pin',key:'Pin Number',value:'1',partId:'part'})+
    head('BOARD','b')+row('META','META',{title:'B'})+head('SCH','s')+row('META','META',{title:'S',board:'b'})+
    head('SCH_PAGE','p')+row('META','META',{title:'P',schematic:'s'})+
    row('COMPONENT','c',{partId:'part',x:30,y:40,rotation:90,isMirror:false,yAxisDirection:'up',...instance})+
    attr('device','Device','dev')+extra));
}
test('canvas offset is local, preserves the rotation and never fills the direct Symbol',()=>{
  const project=fixture(),before=JSON.stringify(project);
  const {raw,relative,sources,unresolved}=prepareCanvasComparison(project,'p');
  assert.deepEqual(unresolved,[]);
  assert.equal(sources[0].meta.field,'/attributes/Symbol');
  assert.equal(sources[0].canvases[0].line,4);
  assert.deepEqual(raw.request.pins.map(p=>p.local),[[-42,-23]]);
  assert.deepEqual(relative.request.pins,[{...raw.request.pins[0],local:[8,-3]}]);
  assert.deepEqual(relative.request.pins[0].origin,[30,40]);
  assert.equal(relative.request.pins[0].rotation,90);
  assert.equal(relative.components[0].pins[0].source.document_uuid,'sym');
  assert.equal(JSON.stringify(project),before);
  assert.deepEqual(prepareSourceEndpoints(project,'p').request.pins,[]);
});
test('a missing, ambiguous or incompatible canvas cannot silently become a zero offset',()=>{
  for(const canvas of [[],[origin,origin],[{originX:0,yAxisDirection:'up'}],
    [{...origin,originY:0.5}],[{...origin,yAxisDirection:'down'}],[{...origin,yAxisDirection:'bad'}]]){
    const {raw,relative}=prepareCanvasComparison(fixture({canvas}),'p');
    assert.equal(raw.request.pins.length,1);
    assert.deepEqual(relative.request.pins,[]);
    assert.ok(relative.components[0].pins[0].issues.length);
  }
});
test('difference outside the kernel coordinate budget stays unsupported',()=>{
  const {raw,relative}=prepareCanvasComparison(fixture({pin:{x:10000000}}),'p');
  assert.equal(raw.request.pins.length,1);
  assert.equal(relative.summary.supported_pins,0);
  assert.deepEqual(relative.components[0].pins[0].issues,['unsupported-relative-coordinate']);
});
test('fractional pins, mirror, noncardinal rotation and instance overrides block both requests',()=>{
  for(const options of [{pin:{x:-42.5}},{instance:{rotation:45}},{instance:{isMirror:true}},
    {extra:row('ATTR','override',{parentId:'c-pin',key:'Pin Number',value:'2'})}]){
    const {raw,relative}=prepareCanvasComparison(fixture(options),'p');
    for(const prep of [raw,relative])assert.deepEqual(prep.request.pins,[]);
  }
});
test('device lookup never replaces explicit or invalid Symbol or arbitrates duplicate claims',()=>{
  for(const options of [{extra:attr('direct','Symbol','sym')},{extra:attr('blank','Symbol','')},
    {extra:attr('again','Device','dev')},{deviceExtra:row('META','again',meta)}]){
    const {raw,relative}=prepareCanvasComparison(fixture(options),'p');
    for(const prep of [raw,relative])assert.deepEqual(prep.request.pins,[]);
  }
});
