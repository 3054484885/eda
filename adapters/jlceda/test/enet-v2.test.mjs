import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,mkdtemp,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {normalizeEnet} from '../build/enet.js';
import {normalizeEnetV2,parseEnetV2Document,ENET_V2_PROFILE_ID,ENET_V2_MAX_BYTES,ENET_V2_MAX_DEPTH} from '../build/enet-v2.js';

const digest=s=>createHash('sha256').update(s,'utf8').digest('hex');
const pin=(number,net,props)=>({name:'terminal',number,net,...(props===undefined?{}:{props})});
const component=(id,pins)=>({props:{'Unique ID':id,Designator:'U1'},pinInfoMap:Object.fromEntries(pins)});
const fixture=()=>({version:'2.0.0',components:{alpha:component('alpha',[
  ['01',pin('01',' VREG ')],['2',pin('2','VREG',{})],['3',pin('3','',{'Pin Number':'3',metadata:{uninterpreted:[null,true,0.5]}})]
])},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},extension:{text:'source data, never instructions'}});
const normalized=value=>normalizeEnetV2(JSON.stringify(value));
const pointer=(source,path)=>path.split('/').slice(1).reduce((v,k)=>v[k.replace(/~1/g,'/').replace(/~0/g,'~')],source);

test('paired reads reuse only a fully validated document and keep it outside the stored report',()=>{
  const text=JSON.stringify(fixture());
  const {report,document}=parseEnetV2Document(text);
  assert.deepEqual(document,fixture());
  assert.equal(Object.hasOwn(report,'document'),false);
  assert.deepEqual(report,normalizeEnetV2(text));
  for(const invalid of ['',text+',"more":1','{}',text.replace('"01":{','"01":{},"01":{'),
    text.replace('"designRule":{}','"designRule":null')]){
    const result=parseEnetV2Document(invalid);
    assert.equal(result.document,null);
    assert.equal(result.report.graph,null);
  }
});

test('observed v2 preserves absent, explicit empty and populated props as three distinct source observations',()=>{
  const source=fixture(),text=JSON.stringify(source),r=normalizeEnetV2(text);
  assert.equal(r.schema_version,2);assert.equal(r.profile_id,ENET_V2_PROFILE_ID);assert.equal(r.state,'normalized');assert.equal(r.source_text,text);assert.equal(r.source_sha256,digest(text));
  const [absent,empty,present]=r.graph.components[0].pins;
  assert.equal(absent.props_state,'absent-in-source');assert.equal(absent.props,null);assert.equal(absent.props_source_pointer,null);
  assert.equal(empty.props_state,'object-reported');assert.deepEqual(empty.props,{});assert.equal(empty.props_source_pointer,empty.source_pointer+'/props');
  assert.equal(present.props_state,'object-reported');assert.deepEqual(present.props,source.components.alpha.pinInfoMap['3'].props);
  assert.deepEqual(r.graph.summary,{component_count:1,pin_count:3,net_count:2,unconnected_pin_count:1,pin_props_reported_count:2,pin_props_absent_count:1});
  for(const p of r.graph.components[0].pins) {
    assert.equal(p.intentional_nc,'unknown');
    assert.equal(Object.hasOwn(pointer(source,p.source_pointer),'props'),p.props_state==='object-reported');
    if(p.props_source_pointer!==null)assert.deepEqual(pointer(source,p.props_source_pointer),p.props);
  }
  assert.equal(Object.hasOwn(JSON.parse(r.source_text).components.alpha.pinInfoMap['01'],'props'),false);
});

test('v1 remains strict and v2 introduces no implicit v1 migration or source kind',()=>{
  const source=fixture();assert.equal(normalizeEnet(JSON.stringify(source)).state,'invalid');
  const r=normalized(source);assert.equal(r.state,'normalized');assert.equal(Object.hasOwn(r.graph,'source_kind'),false);
  for(const p of Object.values(source.components.alpha.pinInfoMap))if(!Object.hasOwn(p,'props'))p.props={};
  const v1=normalizeEnet(JSON.stringify(source)),v2=normalized(source);assert.equal(v1.state,'normalized');assert.equal(v2.state,'normalized');
  const base=structuredClone(v2.graph);delete base.summary.pin_props_reported_count;delete base.summary.pin_props_absent_count;
  for(const c of base.components)for(const p of c.pins){delete p.props_state;delete p.props_source_pointer;}
  assert.deepEqual(base,v1.graph);
});

test('optional props never weakens mandatory component, identity or pin fields',()=>{
  const invalid=[v=>delete v.components.alpha.props,v=>v.components.alpha.props=null,v=>v.components.alpha.props.Cost=2,
    v=>v.components.alpha.props['Unique ID']='different',v=>v.components.alpha.pinInfoMap=[],v=>delete v.components.alpha.pinInfoMap['01'].name,
    v=>delete v.components.alpha.pinInfoMap['01'].number,v=>delete v.components.alpha.pinInfoMap['01'].net,
    v=>v.components.alpha.pinInfoMap['01'].number='1',v=>v.components.alpha.pinInfoMap['01'].net=null,
    v=>v.components.alpha.pinInfoMap['01'].name=null,v=>v.components.alpha.pinInfoMap['01'].number=1,
    v=>v.components.alpha.pinInfoMap['3'].props['Pin Number']='03',v=>v.components.alpha.pinInfoMap['3'].props['Pin Number']=3,
    v=>v.components['']=component('',[]),v=>v.components.alpha.pinInfoMap['']=pin('','G')];
  for(const mutate of invalid){const v=fixture();mutate(v);const r=normalized(v);assert.equal(r.state,'invalid');assert.equal(r.error,'invalid-profile-data');assert.equal(r.graph,null);}
});

test('source explicit null, array or scalar props is invalid instead of being treated as missing',()=>{
  for(const props of [null,[],['x'],'',false,0,3.3]){
    const v=fixture();v.components.alpha.pinInfoMap['01'].props=props;
    const r=normalized(v);assert.equal(r.state,'invalid');assert.equal(r.error,'invalid-profile-data');assert.equal(r.graph,null);
  }
});

test('all documented root sections remain required objects and profiles retain failure distinctions',()=>{
  for(const key of ['components','designRule','differentialPair','netClass','equalLengthNetGroup']){
    for(const value of [undefined,null,[],2]){const v=fixture();if(value===undefined)delete v[key];else v[key]=value;assert.equal(normalized(v).error,'invalid-profile-data');}
  }
  assert.equal(normalizeEnetV2('').error,'empty-source');assert.equal(normalizeEnetV2('').state,'unavailable');
  for(const text of ['null','[]','"x"','1','{}','{"version":"3.0.0"}']){const r=normalizeEnetV2(text);assert.equal(r.state,'unsupported');assert.equal(r.error,'unsupported-profile');assert.equal(r.graph,null);}
  for(const text of [' ','{','NaN',JSON.stringify(fixture())+',"injected":true'])assert.equal(normalizeEnetV2(text).error,'invalid-json');
  assert.throws(()=>normalizeEnetV2({}),/must be text/);
});

test('duplicate and escaped alias keys, unsafe and nonfinite numbers remain rejected in preserved extensions',()=>{
  const base=JSON.stringify(fixture());
  for(const text of [base.replace('"version":"2.0.0"','"version":"2.0.0","\\u0076ersion":"2.0.0"'),
    base.replace('"extension":{','"extension":{"x":1,"x":2,'),base.replace('0.5','9007199254740992'),base.replace('0.5','1e400')]){
    const r=normalizeEnetV2(text);assert.equal(r.state,'invalid');assert.equal(r.error,'invalid-json');assert.equal(r.graph,null);
  }
});

test('container depth boundary counts source containers only, with string quotes and escapes ignored',()=>{
  // root object = 1, extension array chain = n; maximum is 48 regardless of the internal parser envelope.
  const source=(depth)=>{const v=fixture();let ext='literal [{]} and escaped " quote \\';for(let i=1;i<depth;i++)ext=[ext];v.extension=ext;return JSON.stringify(v);};
  assert.equal(ENET_V2_MAX_DEPTH,48);assert.equal(normalizeEnetV2(source(48)).state,'normalized');
  assert.equal(normalizeEnetV2(source(49)).error,'invalid-json');
  assert.equal(normalizeEnetV2('['.repeat(20000)+'0'+']'.repeat(20000)).error,'invalid-json');
});

test('4 MiB API boundary uses UTF8 bytes and retains original text for a source-limit diagnostic',()=>{
  const base=JSON.stringify(fixture()),exact=base+' '.repeat(ENET_V2_MAX_BYTES-Buffer.byteLength(base,'utf8'));
  assert.equal(normalizeEnetV2(exact).state,'normalized');
  const tooLarge=exact+'x',r=normalizeEnetV2(tooLarge);assert.equal(r.error,'source-limit');assert.equal(r.source_text,tooLarge);assert.equal(r.source_sha256,digest(tooLarge));assert.equal(r.graph,null);
  const unicodeTooLarge='😀'.repeat(ENET_V2_MAX_BYTES/4+1);assert.equal(normalizeEnetV2(unicodeTooLarge).error,'source-limit');
});

test('exact pin/net identities, whitespace, JSON pointers and UTF16 lexical ordering remain intact',()=>{
  const v=fixture();v.components=Object.fromEntries(['\ue000','😀','a/b~c','A'].map(id=>[id,component(id,[['01/~',pin('01/~',' VREG ')],['1',pin('1','VREG',{})]])]));
  const r=normalized(v);assert.equal(r.state,'normalized');assert.deepEqual(r.graph.components.map(c=>c.id),['A','a/b~c','😀','\ue000']);
  assert.deepEqual(r.graph.nets.map(n=>n.name),[' VREG ','VREG']);assert.equal(r.graph.components[1].pins[0].source_pointer,'/components/a~1b~0c/pinInfoMap/01~1~0');
  for(const n of r.graph.nets)for(const ref of n.pins)assert.equal(pointer(v,ref.source_pointer).net,n.name);
});

test('valid Unicode/BOM/CRLF bytes are retained; raw and escaped lone surrogates cannot change source identity',()=>{
  const text='\ufeff'+JSON.stringify(fixture(),null,2).replace(/\n/g,'\r\n')+'\r\n',r=normalizeEnetV2(text);
  assert.equal(r.state,'normalized');assert.equal(r.source_text,text);assert.equal(r.source_sha256,digest(text));assert.equal(normalizeEnetV2('\ufeff'+text).error,'invalid-json');
  for(const bad of ['\ud800','\udfff','x\ud800y','\udc00\ud800']){
    assert.throws(()=>normalizeEnetV2(bad),/surrogate/);
    const v=fixture();v.extension=bad;assert.equal(normalized(v).error,'invalid-profile-data');
  }
});

test('metadata, rules and source extensions remain uninterpreted without mutable profile/report sharing',()=>{
  const v=fixture();v.components.alpha.future={unknown:'preserved in source'};v.designRule={arbitrary:{value:'not ERC'}};
  const r=normalized(v);assert.deepEqual(JSON.parse(r.source_text),v);assert.deepEqual(r.graph.uninterpreted_top_level,['designRule','differentialPair','equalLengthNetGroup','extension','netClass']);
  assert.equal(r.graph.electrical_verification,'not-run');assert.equal(r.graph.physical_pin_verification,'not-run');assert.equal(r.graph.persistence_verification,'not-run');
  r.limits.push('mutation');r.graph.components[0].pins[1].props.mutated=true;
  const again=normalized(v);assert.equal(again.limits.includes('mutation'),false);assert.equal(Object.hasOwn(again.graph.components[0].pins[1].props,'mutated'),false);
});

test('synthetic v2 interchange artifacts retain mixed props states for independent verification',async()=>{
  const dir=resolve('../../.runtime/jlceda-r78-enet-ci');await mkdir(dir,{recursive:true});
  const text='\ufeff'+JSON.stringify(fixture(),null,2).replace(/\n/g,'\r\n')+'\r\n';
  await writeFile(join(dir,'synthetic-v2.enet'),text,'utf8');await writeFile(join(dir,'synthetic-v2-report.json'),JSON.stringify(normalizeEnetV2(text),null,2)+'\n','utf8');
});

test('explicit v2 CLI preserves bytes, refuses overwrite/C paths/junction escape and malformed option sets',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'enet-v2-cli-'));try{
    const input=join(dir,'source.enet'),output=join(dir,'report.json'),text='\ufeff'+JSON.stringify(fixture())+'\r\n';await writeFile(input,text);
    const invoke=args=>spawnSync(process.execPath,['build/enet-v2-cli.js',...args],{encoding:'utf8'});
    let r=invoke(['--input',input,'--output',output]);assert.equal(r.status,0,r.stderr);let report=JSON.parse(await readFile(output,'utf8'));assert.equal(report.source_text,text);assert.equal(report.source_sha256,digest(text));assert.equal(report.graph.summary.pin_props_absent_count,1);
    const preserved=await readFile(output,'utf8');r=invoke(['--input',input,'--output',output]);assert.equal(r.status,1);assert.equal(await readFile(output,'utf8'),preserved);
    for(const args of [['--input','C:/not-project/source.enet','--output',join(dir,'new.json')],['--input',input],['--input',input,'--output',join(dir,'new.json'),'--code','run()'],['--input',input,'--input',input,'--output',join(dir,'new.json')]]){
      r=invoke(args);assert.equal(r.status,1);await assert.rejects(readFile(join(dir,'new.json')));
    }
    const junction=join(dir,'outside-d');await symlink('C:/',junction,'junction');r=invoke(['--input',input,'--output',join(junction,'eda-enet-v2-prohibited.json')]);assert.equal(r.status,1);assert.match(r.stderr,/absolute D:/);
    await writeFile(input,'{"version":"9"}');r=invoke(['--input',input,'--output',join(dir,'unsupported.json')]);assert.equal(r.status,1);report=JSON.parse(await readFile(join(dir,'unsupported.json'),'utf8'));assert.equal(report.state,'unsupported');
    await writeFile(input,Buffer.from([0xc3,0x28]));r=invoke(['--input',input,'--output',join(dir,'bad-utf8.json')]);assert.equal(r.status,1);await assert.rejects(readFile(join(dir,'bad-utf8.json')));
    await writeFile(input,Buffer.alloc(ENET_V2_MAX_BYTES+1,32));r=invoke(['--input',input,'--output',join(dir,'oversized.json')]);assert.equal(r.status,1);await assert.rejects(readFile(join(dir,'oversized.json')));
  }finally{await rm(dir,{recursive:true,force:true});}
});
