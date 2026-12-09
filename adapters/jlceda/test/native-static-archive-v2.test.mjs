import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectNativeStaticArchiveV2 as inspect,NATIVE_STATIC_V2_LIMITS} from '../build/native-static-archive-v2.js';
import {parseNativeRecords} from '../build/native-records.js';

const head=(uuid='doc-1',docType='PCB')=>({outer:{type:'DOCHEAD'},payload:{uuid,docType,client:'client-1'}});
const atom=(type,id,payload={},ticket=1)=>({outer:{type,id,ticket},payload});
const encode=(rows,ending='\n',terminal=true)=>rows.map(r=>JSON.stringify(r.outer)+'||'+(r.payload===undefined?'':JSON.stringify(r.payload))+'|').join(ending)+(terminal?ending:'');
const fixture=()=>[head(),atom('META','META',{title:'中文'}),atom('NET','["NET","+3v3"]',{net:'unchanged'}),atom('RULE_SELECTOR','["RULE_SELECTOR",["NET",""]]',{}),atom('PAD_NET','["PAD_NET","c1","2","pad"]',{})];
const failed=(rows,pattern)=>assert.throws(()=>inspect(encode(rows)),pattern);

test('observes exact source, head client, raw payload, arrays and normalized identities',()=>{
  const rows=fixture();rows[1].outer.firstTicket=0;rows[2].outer.firstTicket=999;
  const source=encode(rows),r=inspect(source),records=r.documents[0].records;
  assert.equal(r.schema_version,2);assert.equal(r.kind,'jlceda-native-static-archive');assert.equal(r.profile_id,'jlceda-native-static-archive-v2');assert.equal(r.state,'observed');
  assert.equal(r.source_text,source);assert.equal(r.source_sha256,createHash('sha256').update(source).digest('hex'));
  assert.equal(r.documents[0].client,'client-1');assert.equal(r.documents[0].head.raw_id,null);
  assert.equal(records[0].outer.firstTicket,0);assert.equal(records[1].outer.firstTicket,999);assert.equal(Object.hasOwn(records[2].outer,'firstTicket'),false);
  assert.equal(records[1].raw_id,'["NET","+3v3"]');assert.equal(records[1].normalized_id,'["NET","+3V3"]');assert.equal(records[1].payload.net,'unchanged');
  assert.equal(records[2].normalized_id,records[2].raw_id);assert.equal(records[2].identity_normalization,'whole-id-uppercase');
  assert.deepEqual(r.summary,{document_count:1,record_count:5,atom_count:4,first_ticket_count:2,normalized_identity_count:2,document_types:{PCB:1},atom_types:{DOCHEAD:1,META:1,NET:1,PAD_NET:1,RULE_SELECTOR:1}});
  assert.deepEqual(r.limits,NATIVE_STATIC_V2_LIMITS);assert.equal(r.network_membership,'unknown');assert.equal(r.dependency_closure,'not-proven');assert.equal(r.host_verification,'not-run');assert.equal(r.engineering_verification,'not-run');
});

test('preserves BOM, CRLF/LF, complete EOF without terminator and UTF8 byte locators',()=>{
  for(const ending of ['\n','\r\n'])for(const terminal of [true,false]){
    let source='\uFEFF'+encode(fixture(),ending,terminal);if(!terminal)source=source.slice(0,-1);
    const r=inspect(source),bytes=Buffer.from(source,'utf8');
    assert.equal(r.source_text,source);assert.equal(r.documents[0].head.locator.byte_start,3);
    for(const row of [r.documents[0].head,...r.documents[0].records]){
      assert.equal(bytes.subarray(row.locator.byte_start,row.locator.byte_end).toString('utf8'),row.locator.quote);
      assert.equal(JSON.parse(row.outer_quote).type,row.outer.type);assert.deepEqual(JSON.parse(row.payload_quote),row.payload);
    }
  }
});

test('retains all observed array-id forms without reserializing whitespace or casing',()=>{
  const rows=[head(),atom('LAYER','["LAYER",1]'),atom('NET','[ "NET", "" ]'),atom('PRIMITIVE','["PRIMITIVE","ALL"]'),atom('SILK_OPTS','["SILK_OPTS",3]'),atom('LAYER_PHYS','["LAYER_PHYS",361]'),atom('RULE','["RULE","TRACK","trackWidth"]'),atom('RULE_SELECTOR','[ "RULE_SELECTOR", ["NET","mixed"] ]'),atom('POURED','["POURED","e1020"]'),atom('PAD_NET','["PAD_NET","e0","2","e16"]')];
  const r=inspect(encode(rows));assert.equal(r.summary.atom_count,9);
  assert.equal(r.documents[0].records[1].normalized_id,'[ "NET", "" ]');
  assert.equal(r.documents[0].records[6].normalized_id,'[ "RULE_SELECTOR", ["NET","MIXED"] ]');
  assert.equal(r.documents[0].records[5].normalized_id,'["RULE","TRACK","trackWidth"]');
});

test('rejects duplicate exact or normalized ids across types and identical repeated data',()=>{
  failed([head(),atom('PIN','same'),atom('ATTR','same')],/Repeated native static atom identity/);
  failed([head(),atom('NET','power'),atom('RULE_SELECTOR','POWER')],/Repeated native static atom identity/);
  failed([head(),atom('NET','["NET","+3v3"]'),atom('NET','["NET","+3V3"]')],/Repeated native static atom identity/);
  failed([head(),atom('NET','lower'),atom('OTHER','lower')],/Repeated native static atom identity/);
  failed([head(),atom('ATTR','same'),atom('ATTR','same')],/Repeated native static atom identity/);
  failed([head(),head()],/Repeated native static document identity/);
  const r=inspect(encode([head('a'),atom('PIN','same'),head('b'),atom('PIN','same')]));assert.equal(r.summary.atom_count,2);
});

test('does not collapse differently serialized array ids when protocol retains raw identity',()=>{
  const r=inspect(encode([head(),atom('NET','["NET","v"]'),atom('NET','[ "NET", "v" ]')]));
  assert.equal(r.documents[0].records.length,2);assert.notEqual(r.documents[0].records[0].normalized_id,r.documents[0].records[1].normalized_id);
});

test('pins Unicode17 uppercase expansion, added letters and cross-type collisions',()=>{
  const r=inspect(encode([head(),atom('NET','straße'),atom('NET','\ua7cf\ua7d3\ua7d5\u{16ebb}\u{16ed3}') ]));
  assert.equal(r.identity_unicode_version,'17.0');assert.equal(r.documents[0].records[0].normalized_id,'STRASSE');
  assert.equal(r.documents[0].records[1].normalized_id,'\ua7ce\ua7d2\ua7d4\u{16ea0}\u{16eb8}');
  failed([head(),atom('NET','foo'),atom('OTHER','FOO')],/Repeated native static atom identity/);
  failed([head(),atom('NET','straße'),atom('NET','STRASSE')],/Repeated native static atom identity/);
});

test('refuses collaboration fields including false flags and all signal aliases',()=>{
  for(const [key,value] of [['pend',false],['revoke',false],['client','client-1'],['num',0],['unknown',null]]){
    const rows=fixture();rows[1].outer[key]=value;failed(rows,/outer fields/);
  }
  for(const type of ['EDIT_HEAD','DELETE_DOC','REVOKE','PEND','X_SIGNALS','X_SIGNAL_GROUP','X_SIGNALS_GROUP','X_NET_GROUP','X_NET'])failed([head(),atom(type,'id')],/Unsupported/);
  for(const type of ['X_SIGNALS','X_SIGNAL_GROUP','X_SIGNALS_GROUP','X_NET_GROUP','X_NET'])failed([head(),atom('OTHER',JSON.stringify([type,'id']))],/alias/);
  const rows=[head()];rows[0].outer.firstTicket=0;failed(rows,/outer fields/);
});

test('refuses empty tombstones, nonobject payloads and malformed or mismatched array identities',()=>{
  const empty=atom('PIN','id');delete empty.payload;failed([head(),empty],/empty-payload/);
  for(const payload of [null,[],0,false,''])failed([head(),atom('PIN','id',payload)],/object/);
  for(const id of ['[','[]','["PIN"]','[1,"x"]','["NET","x"]','["PIN","x"]garbage'])failed([head(),atom('PIN',id)],/JSON|Malformed|mismatched|Unexpected/);
  assert.throws(()=>inspect(encode([head()]).replace('||{','||null|\n{"type":"PIN","ticket":1,"id":"x"}||{')),/object/);
});

test('requires safe nonnegative clocks while keeping descending tickets and creation clocks distinct',()=>{
  for(const key of ['ticket','firstTicket'])for(const value of [-1,1.5,null,false,'1',9007199254740992]){
    const rows=fixture();rows[1].outer[key]=value;failed(rows,/safe|nonnegative|unsafe/);
  }
  const rows=fixture();rows[1].outer.ticket=999;rows[1].outer.firstTicket=0;rows[2].outer.ticket=0;rows[2].outer.firstTicket=12345;
  const r=inspect(encode(rows));assert.equal(r.documents[0].records[1].outer.firstTicket,12345);
  delete rows[1].outer.ticket;failed(rows,/ticket/);
});

test('rejects duplicate keys, numeric overflow, isolated JSON suffixes and lone surrogates',()=>{
  const source=encode(fixture());
  assert.throws(()=>inspect(source.replace('"ticket":1','"ticket":1,"\\u0074icket":1')),/Duplicate JSON/);
  assert.throws(()=>inspect(source.replace('"title":"中文"','"title":"中文","deep":{"a":1,"a":2}')),/Duplicate JSON/);
  for(const value of ['1e999','9007199254740993'])assert.throws(()=>inspect(source.replace('"title":"中文"','"title":'+value)),/finite|unsafe/);
  assert.throws(()=>inspect(source.replace('"title":"中文"}', '"title":"中文"},"ignored":true')),/JSON|Unexpected/);
  assert.throws(()=>inspect(source+'\ud800'),/Well-formed/);
  assert.throws(()=>inspect(source.replace('"title":"中文"','"title":"\\ud800"')),/surrogate/);
  assert.throws(()=>inspect(source.replace('"title":"中文"','"\\udfff":1')),/surrogate/);
});

test('bounds source, per-value containers and per-value JSON nodes before returning an observation',()=>{
  assert.throws(()=>inspect('x'.repeat(NATIVE_STATIC_V2_LIMITS.max_source_bytes+1)),/4 MiB/);
  const rows=[head(),atom('OTHER','deep',{value:null})],source=encode(rows);
  assert.throws(()=>inspect(source.replace('null','['.repeat(48)+'0'+']'.repeat(48))),/depth/);
  assert.equal(inspect(source.replace('null','['.repeat(47)+'0'+']'.repeat(47))).summary.record_count,2);
  assert.throws(()=>inspect(source.replace('null','['+Array(200001).fill('0').join(',')+']')),/node budget/);
});

test('accepts 263 and 1024 documents while enforcing document and record limits',()=>{
  assert.equal(inspect(encode(Array.from({length:263},(_,i)=>head('d'+i)))).summary.document_count,263);
  assert.equal(inspect(encode(Array.from({length:1024},(_,i)=>head('d'+i)))).summary.document_count,1024);
  failed(Array.from({length:1025},(_,i)=>head('d'+i)),/document budget/);
  const rows=[head(),...Array.from({length:19999},(_,i)=>atom('OTHER','i'+i))];
  assert.equal(inspect(encode(rows)).summary.record_count,20000);
  failed([...rows,atom('OTHER','last')],/record budget/);
});

test('rejects missing head, blank/bare-CR records and missing newline record termination',()=>{
  failed([atom('PIN','id')],/precedes DOCHEAD/);assert.throws(()=>inspect(''),/needs DOCHEAD/);
  const source=encode(fixture());assert.throws(()=>inspect(source+'\n'),/blank/);
  assert.throws(()=>inspect(source.replace('|\n','\n')),/bare-newline/);
  assert.throws(()=>inspect(source.replace('|\n','|\r')),/bare-CR/);
});

test('new compatibility leaves v1 rejecting firstTicket, normalized records and >256 docs',()=>{
  const rows=[head(),atom('PIN','pin')];rows[1].outer.firstTicket=0;
  assert.equal(inspect(encode(rows)).summary.first_ticket_count,1);assert.throws(()=>parseNativeRecords(encode(rows)),/outer fields/);
  assert.throws(()=>parseNativeRecords(encode([head(),atom('NET','["NET",""]')])),/Unsupported/);
  assert.throws(()=>parseNativeRecords(encode(Array.from({length:263},(_,i)=>head('d'+i)))),/document budget/);
});

test('compiled CLI preserves bytes, never overwrites, refuses invalid UTF8/oversize/invalid input before report creation',{skip:process.platform!=='win32'},()=>{
  assert.match(tmpdir(),/^D:[\\/]/i);
  const dir=mkdtempSync(join(tmpdir(),'native-static-v2-')),cli=fileURLToPath(new URL('../build/native-static-archive-v2-cli.js',import.meta.url));
  try{
    const input=join(dir,'input.epru'),output=join(dir,'report.json'),source='\uFEFF'+encode(fixture(),'\r\n');writeFileSync(input,source,'utf8');
    const run=(args)=>execFileSync(process.execPath,[cli,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
    run(['--input',input,'--output',output]);const first=readFileSync(output),r=JSON.parse(first.toString('utf8'));assert.equal(r.source_text,source);assert.equal(r.source_sha256,createHash('sha256').update(readFileSync(input)).digest('hex'));
    assert.throws(()=>run(['--input',input,'--output',output]));assert.deepEqual(readFileSync(output),first);
    for(const [name,bytes] of [['utf8',Buffer.from([0xc3,0x28])],['oversize',Buffer.alloc(NATIVE_STATIC_V2_LIMITS.max_source_bytes+1)],['history',Buffer.from(encode([head(),atom('PIN','same'),atom('PIN','same')]))]]){
      const bad=join(dir,name+'.epru'),target=join(dir,name+'.json');writeFileSync(bad,bytes);assert.throws(()=>run(['--input',bad,'--output',target]));assert.equal(existsSync(target),false);
    }
    assert.throws(()=>run(['--input',input,'--output','C:/not-allowed/report.json']));
    assert.throws(()=>run(['--input',input,'--input',input,'--output',join(dir,'dup.json')]));
  }finally{
    const exact=resolve(dir);assert.match(exact,/^D:[\\/]/i);assert.ok(exact.startsWith(resolve(tmpdir())+'\\'));rmSync(exact,{recursive:true,force:true});
  }
});
