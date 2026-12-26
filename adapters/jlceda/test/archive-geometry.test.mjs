import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveRequest,compareGeometry} from '../build/archive-geometry.js';

function fixture(){
  const src=(uuid,id,line)=>({document_uuid:uuid,atom_id:id,line});
  const prep={components:[{source:src('page','c',2),pins:[{id:'pair',source:src('symbol','p',8)}]}],
    lines:['a','b'].map((id,i)=>({atom:{id},source:src('page',id,3+i)})),
    request:{schema_version:4,unit:'sch-raw-0.01inch',axis:'up',
      pins:[{id:'pair',origin:[1,3],local:[0,4],origin_axis:'up',local_axis:'up',rotation:90}],
      segments:[{id:'a',group:'w',start:[0,3],end:[1,3],axis:'up'}],
      points:[{id:'b',group:'w',point:[1,3],axis:'up'}]}};
  const row=(uuid,id,type,source_line,data)=>({uuid,id,type,source_line,archive_line:source_line+40,data});
  const rows=[row('page','c','COMPONENT',2,{x:1,y:-3,rotation:90,isMirror:false}),
    row('symbol','p','PIN',8,{x:0,y:-4}),
    ...['a','b'].map((id,i)=>row('page',id,'LINE',3+i,{startX:i,startY:-3,endX:1,endY:-3,lineGroup:'w'}))];
  return {prep,rows};
}

test('geometry replay uses archive positions including point carriers and symbol-local axes',()=>{
  const {prep,rows}=fixture(),r=archiveRequest(prep,rows);
  assert.deepEqual(r.pins,[{id:'pair',origin:[1,-3],local:[0,-4],origin_axis:'down',local_axis:'down',rotation:90}]);
  assert.deepEqual(r.segments,[{id:'a',group:'w',start:[0,-3],end:[1,-3],axis:'down'}]);
  assert.deepEqual(r.points,[{id:'b',group:'w',point:[1,-3],axis:'down'}]);
  assert.equal(prep.request.pins[0].local[1],4);
});

test('no fallback to source on missing or unsupported geometry',()=>{
  for(const edit of [r=>r.pop(),r=>r.push(r[0]),r=>r[1].uuid='other',r=>r[1].source_line++,
    r=>r[0].data.isMirror=true,r=>r[0].data.rotation=45,r=>r[1].data.y=null,r=>r[1].data.yAxisDirection=null,
    r=>r[2].data.endY=7,r=>r[3].data.lineGroup='other',r=>r[3].data.endX=2]){
    const {prep,rows}=fixture();
    edit(rows);
    assert.throws(()=>archiveRequest(prep,rows));
  }
});

test('validate responses independently and report differing pins and wire partitions',()=>{
  const {prep,rows}=fixture(),request=prep.request,archive=archiveRequest(prep,rows);
  const a={schema_version:4,kind:'exact-wire-endpoints',axis:'up',unit:request.unit,electrical_connectivity:'not-verified',
    rows:[{id:'pair',point:[1,3],endpoint_hits:[],interior_hits:[],point_hits:[]}],
    wire_geometry:{groups:[{group:'w',components:[['a','b']]}],cross_group_intersections:[],electrical_connectivity:'not-verified'}};
  const b=structuredClone(a);
  b.rows[0].point_hits.push({point_id:'b',group:'w'});
  b.wire_geometry.groups[0].components=[['a'],['b']];
  const result=compareGeometry(request,archive,a,b);
  assert.deepEqual(result.differing_pin_ids,['pair']);
  assert.equal(result.wire_geometry_equal,false);
  b.rows[0].point_hits[0].point_id='invalid';
  assert.throws(()=>compareGeometry(request,archive,a,b));
});
