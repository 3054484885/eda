import test from 'node:test';
import assert from 'node:assert/strict';
import {compareCatalogPads} from '../build/catalog-pad-comparison.js';

const header=['DOCTYPE','FOOTPRINT','1.3'];
const row=['PAD','p',0,'',1,'1',2,0,0,null,['RECT',3,4,0],[],0,0,0,1,0,2,2,-1,-1,0];
const source=Buffer.from('{"type":"DOCHEAD","ticket":1}||{"docType":"FOOTPRINT","uuid":"fp","client":"c"}|\n'+
  '{"type":"PAD","id":"a","ticket":2}||'+JSON.stringify({num:'1',layerId:1,centerX:2,centerY:0,padAngle:0,hole:null,
    defaultPad:{padType:'RECT',width:3,height:4,radius:0},topSolderExpansion:2,bottomSolderExpansion:2,
    topPasteExpansion:-1,bottomPasteExpansion:-1})+'|');
const compare=(...rows)=>compareCatalogPads(source,'fp',Buffer.from([header,[],...rows].map(x=>JSON.stringify(x)).join('\n')));
test('matching declarations retain line references and grant no authority',()=>{
  const result=compare(row);
  assert.equal(result.state,'matched-declarations');
  assert.equal(result.pads[0].target.line,3);
  assert.equal(result.write_authorized,false);
  assert.equal(result.pin_pad_verified,false);
});
test('missing radius stays unknown while a changed center is reported',()=>{
  const other=structuredClone(row);
  other[10].pop();
  assert.equal(compare(other).state,'incomplete');
  other[6]=-2;
  const result=compare(other);
  assert.equal(result.state,'different');
  assert.deepEqual(result.pads[0].comparison.filter(x=>x.state!=='equal').map(x=>[x.field,x.state]),
    [['centerX','different'],['radius','unknown']]);
});
test('reject duplicate identities, unsupported layouts and empty inventories',()=>{
  assert.throws(()=>compare(row,[row[0],'q',...row.slice(2)]),/duplicate pad number/);
  assert.throws(()=>compare(row,row),/duplicate catalog pad/);
  assert.throws(()=>compare(row.slice(0,-1)),/Unsupported/);
  assert.throws(()=>compare(),/Empty/);
  assert.throws(()=>compare(row,header),/Ambiguous/);
});
test('extra pads cannot pass as a complete inventory',()=>{
  const other=structuredClone(row);
  other[1]='q';other[5]='2';
  const result=compare(row,other);
  assert.equal(result.state,'incomplete');
  assert.equal(result.pads[1].source,null);
});

test('null expansion declarations preserve raw values and do not assume effective zero',()=>{
  const other=structuredClone(row);
  other[17]=null;
  const unknownSource=Buffer.from(source.toString().replace('"topSolderExpansion":2','"topSolderExpansion":null'));
  const result=compareCatalogPads(unknownSource,'fp',Buffer.from([header,other].map(x=>JSON.stringify(x)).join('\n')));
  assert.equal(result.state,'incomplete');
  assert.deepEqual(result.pads[0].comparison.find(x=>x.field==='topSolderExpansion'),
    {field:'topSolderExpansion',source:null,target:null,state:'unknown'});
});
