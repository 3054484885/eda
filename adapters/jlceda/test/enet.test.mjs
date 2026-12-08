import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,mkdtemp,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {normalizeEnet} from '../build/enet.js';

const pin=(number,net,name='terminal')=>({name,number,net,props:{'Pin Number':number}});
const component=(id,entries,designator='U7')=>({props:{'Unique ID':id,Designator:designator,'NO_CONNECT':'yes'},pinInfoMap:Object.fromEntries(entries)});
const fixture=()=>({version:'2.0.0',components:{beta:component('beta',[['2',pin('2',' VREG ')],['1',pin('1','')]]),alpha:component('alpha',[['01',pin('01','VREG')],['2',pin('2',' VREG ')]])},designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{},extension:{command:'never execute',value:[true,null,0.5]}});
const normalized=value=>normalizeEnet(JSON.stringify(value));
const digest=text=>createHash('sha256').update(text,'utf8').digest('hex');
function resolvePointer(source,pointer){return pointer.slice(1).split('/').reduce((node,key)=>node[key.replace(/~1/g,'/').replace(/~0/g,'~')],source);}

test('explicit ENET profile produces source-bound graph, exact net names and one-pin nets',()=>{
  const source=fixture(),text=JSON.stringify(source),r=normalizeEnet(text);
  assert.equal(r.state,'normalized');assert.equal(r.error,null);assert.equal(r.profile_id,'easyeda-enet-2.0.0-v1');assert.equal(r.source_sha256,digest(text));assert.equal(r.source_text,text);
  const g=r.graph;assert.deepEqual(g.components.map(c=>c.id),['alpha','beta']);assert.deepEqual(g.nets.map(n=>n.name),[' VREG ','VREG']);
  assert.deepEqual(g.nets[0].pins.map(p=>[p.component_id,p.pin_id]),[['alpha','2'],['beta','2']]);assert.equal(g.nets[1].pins.length,1);
  assert.deepEqual(g.summary,{component_count:2,pin_count:4,net_count:2,unconnected_pin_count:1});
  assert.deepEqual(g.unconnected_pins,[{component_id:'beta',pin_id:'1',source_pointer:'/components/beta/pinInfoMap/1'}]);
  assert.equal(g.components[0].pins[0].number,'01');assert.equal(g.components[1].pins[0].intentional_nc,'unknown');assert.equal(g.components[1].pins[0].connection_state,'unconnected-reported');
  assert.equal(g.physical_pin_verification,'not-run');assert.equal(g.electrical_verification,'not-run');assert.equal(g.persistence_verification,'not-run');
  for(const c of g.components){assert.deepEqual(c.props,resolvePointer(source,c.source_pointer).props);for(const p of c.pins)assert.deepEqual(p.props,resolvePointer(source,p.source_pointer).props);}
  assert.deepEqual(g.uninterpreted_top_level,['designRule','differentialPair','equalLengthNetGroup','extension','netClass']);
});
test('zero components and zero pins are reported as export observations without designator merging',()=>{
  const s=fixture();s.components={};let r=normalized(s);assert.deepEqual(r.graph.summary,{component_count:0,pin_count:0,net_count:0,unconnected_pin_count:0});
  s.components={a:component('a',[],'U1'),b:component('b',[],'U1')};r=normalized(s);assert.equal(r.graph.components.length,2);assert.equal(r.graph.summary.pin_count,0);
  delete s.components.a.props['Unique ID'];assert.equal(normalized(s).state,'normalized');
});
test('special object keys and RFC6901 references remain data without prototype interpretation',()=>{
  const s=fixture();s.components=Object.fromEntries([['__proto__',component('__proto__',[['01/~',pin('01/~','__proto__')]])],['a/b~c',component('a/b~c',[['constructor',pin('constructor','__proto__')]])]]);
  s.components.__proto__.props=Object.fromEntries([['__proto__','kept'],['Unique ID','__proto__']]);
  s.components.__proto__.pinInfoMap['01/~'].props=JSON.parse('{"__proto__":{"polluted":true},"Pin Number":"01/~"}');
  const r=normalized(s);assert.equal(r.state,'normalized');assert.equal({}.polluted,undefined);assert.equal(r.graph.nets[0].name,'__proto__');
  assert.equal(r.graph.components[0].source_pointer,'/components/__proto__');assert.equal(r.graph.components[0].pins[0].source_pointer,'/components/__proto__/pinInfoMap/01~1~0');
  assert.equal(r.graph.components[1].source_pointer,'/components/a~1b~0c');
  for(const n of r.graph.nets)for(const ref of n.pins)assert.equal(resolvePointer(s,ref.source_pointer).net,n.name);
});
test('valid astral Unicode uses deterministic UTF16 lexical ordering and invalid lone units reject',()=>{
  const s=fixture();s.components=Object.fromEntries(['\ue000','😀','A'].map(id=>[id,component(id,[['1',pin('1',id)]])]));
  const r=normalized(s);assert.equal(r.state,'normalized');assert.deepEqual(r.graph.components.map(c=>c.id),['A','😀','\ue000']);assert.deepEqual(r.graph.nets.map(n=>n.name),['A','😀','\ue000']);
  for(const bad of ['\ud800','\udfff','x\ud800y','\udc00\ud800']){
    assert.throws(()=>normalizeEnet('{"version":"2.0.0","raw":"'+bad+'"}'),/surrogate/);
    const v=fixture();v.extension={value:bad};assert.equal(normalized(v).error,'invalid-profile-data');
    v.extension=Object.fromEntries([[bad,1]]);assert.equal(normalized(v).error,'invalid-profile-data');
  }
});
test('BOM and CRLF bytes are retained and hashed, exactly one leading BOM is parsed',()=>{
  const text='\ufeff'+JSON.stringify(fixture(),null,2).replace(/\n/g,'\r\n')+'\r\n',r=normalizeEnet(text);
  assert.equal(r.state,'normalized');assert.equal(r.source_text,text);assert.equal(r.source_sha256,digest(text));
  assert.equal(normalizeEnet('\ufeff'+text).error,'invalid-json');assert.equal(normalizeEnet('\ufeff').error,'invalid-json');
});
test('empty, invalid JSON and unsupported profiles retain distinct failure states',()=>{
  assert.deepEqual([normalizeEnet('').state,normalizeEnet('').error],['unavailable','empty-source']);
  for(const text of [' ','null','[]','1','"x"','{}','{"version":"3.0.0"}','{"components":[]}']){
    const r=normalizeEnet(text);assert.equal(r.state,text===' '?'invalid':'unsupported');assert.equal(r.error,text===' '?'invalid-json':'unsupported-profile');assert.equal(r.graph,null);
  }
  for(const text of ['NaN','{',JSON.stringify(fixture())+',"injected":true']){
    const r=normalizeEnet(text);assert.equal(r.state,'invalid');assert.equal(r.error,'invalid-json');assert.equal(r.graph,null);
  }
});
test('duplicate escaped JSON keys and unsafe/nonfinite numbers in any preserved section reject',()=>{
  const base=JSON.stringify(fixture());
  for(const text of [base.replace('"version":"2.0.0"','"version":"2.0.0","\\u0076ersion":"2.0.0"'),
    base.replace('"extension":{','"extension":{"x":1,"x":2,'),base.replace('0.5','9007199254740992'),base.replace('0.5','1e400')]){
    const r=normalizeEnet(text);assert.equal(r.state,'invalid');assert.equal(r.error,'invalid-json');assert.equal(r.graph,null);
  }
});
test('known profile validates required objects and exact component/pin identity without guesses',()=>{
  for(const change of [v=>delete v.designRule,v=>v.netClass=[],v=>v.components=[],v=>v.components.alpha=null,v=>v.components.alpha.props.Value=3,
    v=>v.components.alpha.props['Unique ID']='wrong',v=>v.components.alpha.pinInfoMap=[],v=>v.components.alpha.pinInfoMap['01'].number='1',
    v=>v.components.alpha.pinInfoMap['01'].net=null,v=>v.components.alpha.pinInfoMap['01'].net=[],v=>v.components.alpha.pinInfoMap['01'].name=null,
    v=>v.components.alpha.pinInfoMap['01'].props=null,v=>v.components.alpha.pinInfoMap['01'].props['Pin Number']='1',v=>v.components.alpha.pinInfoMap['01'].props['Pin Number']=1,
    v=>v.components['']=component('',[]),v=>v.components.alpha.pinInfoMap['']=pin('','G')]){
    const s=fixture();change(s);const r=normalized(s);assert.equal(r.state,'invalid');assert.equal(r.error,'invalid-profile-data');assert.equal(r.graph,null);
  }
});
test('uninterpreted extension properties remain in source and pin props, limits returned without shared mutation',()=>{
  const s=fixture();s.components.alpha.future={notInterpreted:true};s.components.alpha.pinInfoMap['01'].future={ignored:true};s.components.alpha.pinInfoMap['01'].props.extra={a:[1,true,null]};
  const r=normalized(s);assert.equal(r.state,'normalized');assert.deepEqual(r.graph.components[0].pins[0].props.extra,{a:[1,true,null]});assert.deepEqual(JSON.parse(r.source_text),s);
  r.limits.push('mutation');assert.ok(!normalized(s).limits.includes('mutation'));r.graph.components[0].props.Value='mutation';assert.equal(normalized(s).graph.components[0].props.Value,undefined);
});
test('deterministic synthetic source and report are emitted for independent cross-language checks',async()=>{
  const dir=resolve('../../.runtime/jlceda-r5-ci');await mkdir(dir,{recursive:true});const text='\ufeff'+JSON.stringify(fixture(),null,2).replace(/\n/g,'\r\n')+'\r\n';
  await writeFile(join(dir,'synthetic-netlist.enet'),text,'utf8');await writeFile(join(dir,'synthetic-enet-report.json'),JSON.stringify(normalizeEnet(text),null,2)+'\n','utf8');
});
test('ENET CLI retains exact UTF8 source, reports failures and refuses overwrite, invalid paths and arguments',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'enet-cli-'));try{
    const input=join(dir,'source.enet'),output=join(dir,'normalization.json'),text='\ufeff'+JSON.stringify(fixture())+'\r\n';await writeFile(input,text);
    const invoke=(args)=>spawnSync(process.execPath,['build/enet-cli.js',...args],{encoding:'utf8'});
    let r=invoke(['--input',input,'--output',output]);assert.equal(r.status,0,r.stderr);let report=JSON.parse(await readFile(output,'utf8'));assert.equal(report.source_text,text);assert.equal(report.source_sha256,digest(text));
    const preserved=await readFile(output,'utf8');r=invoke(['--input',input,'--output',output]);assert.equal(r.status,1);assert.equal(await readFile(output,'utf8'),preserved);
    for(const args of [['--input','C:/not-project/source.enet','--output',join(dir,'new.json')],['--input',input,'--output',join(dir,'new.json'),'--code','run()'],['--input',input,'--input',input,'--output',join(dir,'new.json')]]){
      r=invoke(args);assert.equal(r.status,1);await assert.rejects(readFile(join(dir,'new.json')));
    }
    await writeFile(input,'{"version":"9"}');r=invoke(['--input',input,'--output',join(dir,'unsupported.json')]);assert.equal(r.status,1);report=JSON.parse(await readFile(join(dir,'unsupported.json'),'utf8'));assert.equal(report.state,'unsupported');
    await writeFile(input,Buffer.from([0xc3,0x28]));r=invoke(['--input',input,'--output',join(dir,'bad-utf8.json')]);assert.equal(r.status,1);await assert.rejects(readFile(join(dir,'bad-utf8.json')));
    await writeFile(input,Buffer.alloc(4*1024*1024+1,32));r=invoke(['--input',input,'--output',join(dir,'oversized.json')]);assert.equal(r.status,1);await assert.rejects(readFile(join(dir,'oversized.json')));
    const junction=join(dir,'outside-d');await symlink('C:/',junction,'junction');r=invoke(['--input',input,'--output',join(junction,'eda-enet-prohibited.json')]);assert.equal(r.status,1);assert.match(r.stderr,/absolute D:/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
