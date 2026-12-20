import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareOpenBatteryFolderRecords as compare} from '../build/openbattery-folder-record-comparison.js';

const raw=(shell,text)=>`${JSON.stringify(shell)}||${text}|\n`;
const row=(shell,data)=>raw(shell,JSON.stringify(data));
const head=(docType,uuid)=>row({type:'DOCHEAD',ticket:1},{docType,uuid,client:'exported'});
const poly={type:'POLY',ticket:2,id:'p||q'};
const attr={type:'ATTR',ticket:100,firstTicket:3,id:'attr'};
const symbol=head('SYMBOL','sy1')+row({type:'PIN',ticket:7,id:'pin'},{x:2,y:3,name:'GND'});
const sch=head('SCH','sch')+row({type:'META',ticket:9,firstTicket:8,id:'META'},{title:'main'});
const pcb=head('PCB','pcb')+row({type:'PAD',ticket:3,id:'pad'},{x:100,y:20});
const schPageHead=head('SCH_PAGE','page');
const polyBefore=raw(poly,'{"points":[{"x":1,"y":2},{"x":3,"y":-4}],"caption":"A\u2028B"}');
const polyAfter=raw(poly,'{"points":[{"x":1.00,"y":-2},{"x":3,"y":4}],"caption":"A\u2028B","yAxisDirection":"up"}');
const attrBefore=raw(attr,'{"y":0.123456789012345678901,"text":"123"}');
const attrAfter=raw({type:'ATTR',ticket:3,id:'attr'},'{"y":-123456789012345678901e-21,"text":"123","yAxisDirection":"up"}');
const symbolAfter=symbol.replace('"y":3','"y":-3,"yAxisDirection":"up"');
const schAfter=sch.replace('"ticket":9,"firstTicket":8','"ticket":8');
const archive=Buffer.from(schPageHead+polyBefore+attrBefore+symbol+sch+pcb+head('BLOB','blob'));
function local(patch={},page=schPageHead+polyAfter+attrAfter+symbolAfter){
  return {'schematic-page':Buffer.from(page.slice(0,-2)),pcb:Buffer.from(pcb),'schematic-collection':Buffer.from(schAfter),...patch};
}
function editPage(from,to) {
  const folder=local();folder['schematic-page']=Buffer.from(folder['schematic-page'].toString().replace(from,to));return folder;
}

test('matches three roles with exact decimal negation, observed ticket normalization and terminal framing',()=>{
  const r=compare(archive,local());
  assert.equal(r.status,'compared-records-match-observed-rules');
  assert.deepEqual(r.issues,[]);
  assert.deepEqual(r.files.map(x=>[x.role,x.records,x.ticket_collapses,x.axis_additions,x.y_coordinates_checked,x.point_arrays_checked]),[
    ['schematic-page',5,1,3,2,1],['pcb',2,0,0,0,0],['schematic-collection',2,1,0,0,0],
  ]);
  assert.deepEqual(r.upstream_documents_outside_compared_files,{BLOB:1});
  assert.equal(r.retention.manifest_config,'not-compared');
  assert.equal(r.source_revision_witness,'blocked');
  assert.equal(r.engineering_verified,false);
});

test('reports small numeric drift, altered point coordinates or shape, and other payload changes',()=>{
  const cases=[
    ['-123456789012345678901e-21','-123456789012345678902e-21','y'],
    ['"x":1.00','"x":0.99999999999999999','points'],
    ['"x":1.00','"x":1.00,"anchor":false','points'],
    ['"text":"123"','"text":"124"','text'],
    ['"name":"GND"','"name":"VCC"','name'],
    ['"y":-3,"yAxisDirection":"up"','"y":3,"yAxisDirection":"up"','y'],
    ['"y":-2','"y":2','points'],
    ['"y":-3,"yAxisDirection":"up"','"y":-3','y'],
  ];
  for(const [a,b,field] of cases) {
    const report=compare(archive,editPage(a,b));
    assert.equal(report.status,'record-differences');
    assert.ok(report.issues.some(i=>i.code==='unmodeled-payload-change'&&i.fields.includes(field)&&i.source_line&&i.local_line),field);
  }
});

test('does not silently accept different revisions, arbitrary tickets, omitted records, reordering or swapped roles',()=>{
  const r=compare(archive,editPage('"ticket":3,"id":"attr"','"ticket":4,"id":"attr"'));
  assert.deepEqual(r.issues.map(i=>i.code),['unmodeled-shell-change']);
  const wrongHeader=compare(archive,editPage('"client":"exported"','"client":"other"'));
  assert.deepEqual(wrongHeader.issues[0].fields,['client']);
  const wrongIdentity=compare(archive,editPage('"uuid":"page"','"uuid":"renamed"'));
  assert.ok(wrongIdentity.issues.some(i=>i.code==='document-not-in-epru'));
  const reordered=compare(archive,local({},schPageHead+attrAfter+polyAfter+symbolAfter));
  assert.deepEqual(reordered.issues.map(i=>i.code),['ordered-record-keys-differ']);
  const missing=compare(archive,local({},schPageHead+attrAfter+symbolAfter));
  assert.deepEqual(missing.issues.map(i=>i.code),['ordered-record-keys-differ','missing-record']);
  assert.throws(()=>compare(archive,local({pcb:Buffer.from(schAfter)})),/primary document/);
  const unrelated=compare(archive,local({pcb:Buffer.from(pcb+head('CONFIG','config'))}));
  assert.equal(unrelated.issues[0].code,'unexpected-document-role');
});

test('rejects ambiguous JSON, duplicate IDs, invalid UTF-8, tombstones and broken framing',()=>{
  assert.throws(()=>compare(archive,editPage('"y":-3','"y":-3,"\\u0079":-4')),/Duplicate JSON key/);
  const dup=compareDuplicate=>()=>compare(archive,local({},schPageHead+compareDuplicate+polyAfter+symbolAfter));
  assert.throws(dup(polyAfter),/repeated record key/);
  assert.throws(()=>compare(archive,local({},schPageHead+head('PCB','page')+symbolAfter)),/repeated document identity/);
  assert.throws(()=>compare(archive,local({},schPageHead+polyAfter.replace('}|\n','}\n')+symbolAfter)),/row terminator/);
  assert.throws(()=>compare(archive,local({},schPageHead+'{"type":"ATTR","ticket":3,"id":"attr"}|||\n'+symbolAfter)),SyntaxError);
  assert.throws(()=>compare(archive,local({pcb:Buffer.from([0xff])})),/UTF-8|encoding|encoded data/i);
});
