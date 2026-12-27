import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {header} from '../build/browser-pins.js';
import {readFileSync} from 'node:fs';
import {bundle} from '../build-online-check.mjs';

const cli=fileURLToPath(new URL('../build/browser-pins-cli.js',import.meta.url));
const plain='--compare-page-board', strict='--require-page-board-enets';
const lines='--require-page-board-lines';
const project_id='PrivateProject', uid='PrivatePart', name='PrivateSignal';
const ref=(uuid,library_uuid='PrivateLibrary')=>({library_uuid,uuid,name:null});
const bindings={device:ref('dev'),footprint:ref('fp')};
const netlist=net=>JSON.stringify({version:'2.0.0',projectId:project_id,
  components:{[uid]:{props:{'Unique ID':uid,Designator:'U99'},
    pinInfoMap:{'01':{number:'01',net,name},1:{number:'1',net:'',name}}}},
  designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});
const schematic_enet=netlist('PrivateNetA'), pcb_enet=netlist('PrivateNetB');
const stamp=(api,raw)=>({api,format:'JLCEDA',samples:2,bytes:Buffer.byteLength(raw),
  sha256:createHash('sha256').update(raw).digest('hex')});
function unit(primitive_id,unique_id,designator,subpart_name,numbers,refs=bindings){
  return {bindings:{...refs,symbol:null},component:{primitive_id,unique_id,designator,subpart_name,
    pins:numbers.map((number,i)=>({primitive_id:'pin'+i,number,name,no_connected:number==='01'}))}};
}
function part(primitive_id,unique_id,designator,rows){
  return {bindings,component:{primitive_id,unique_id,designator,pads:rows.map(([number,net],i)=>
    ({primitive_id:'pad'+i,parent_id:primitive_id,number,net}))}};
}
const batch={...header(),extension_version:'0.8.0',reason:null,project_modified_at:'t1',physical_mapping:'not-run'};
const page={...batch,state:'page-candidate',scope:'current-page-parts',unit_coverage:'unverified',
  design_wide_coverage:'unverified',context:{project_id,page_id:'sch',tab_id:'s',document_type:1},
  schematic_netlist:stamp('sch_Netlist.getNetlist',schematic_enet),items:[
    unit('a',uid,'U99','A',['01','2'],{device:ref('dev','elsewhere'),footprint:null}),
    unit('b','onlyPage','U2','A',['1']),
    unit('c',uid,'U99','B',['1'],{device:ref('other'),footprint:ref('fp')}),
    unit('d','onlyPage','U2','B',['2'])]};
const board={...batch,state:'board-candidate',context:{project_id,pcb_id:'pcb',tab_id:'p',document_type:3},
  pcb_netlist:stamp('pcb_Net.getNetlist',pcb_enet),items:[part('e','onlyBoard','H1',[['2','PrivateNetA']]),
    part('f',uid,'U99',[['01','PrivateNetB'],['1',''],['01',null],['3','PrivateNetC']])]};
const pair={page,board}, full={...pair,schematic_enet,pcb_enet};

function check(data,mode=plain,status=0){
  const input=typeof data==='string'?data:JSON.stringify(data);
  const r=spawnSync(process.execPath,[cli,mode],{input,encoding:'utf8',timeout:5000,windowsHide:true});
  assert.doesNotMatch(r.stdout+r.stderr,/Private|U99|onlyPage|onlyBoard/);
  assert.equal(r.status,status,r.stderr);
  if(status){assert.equal(r.stdout,'');return JSON.parse(r.stderr);}
  const out=JSON.parse(r.stdout);
  assert.equal(out.state,'candidate-checked');
  assert.equal(out.same_board,'unknown');
  assert.equal(out.common_revision,'unknown');
  assert.equal(out.physical_mapping,'not-run');
  assert.equal(out.engineering_verified,false);
  assert.equal(out.host_authenticated,false);
  assert.equal(out.enets_checked,mode===strict||mode===lines);
  return out;
}

test('page and PCB join keeps nonadjacent units, exact numbers, repeated pads and library differences',()=>{
  const out=check(pair);
  assert.deepEqual(out.page_only,[[1,3]]);
  assert.deepEqual(out.board_only,[0]);
  assert.equal(out.matched.length,1);
  const [m]=out.matched;
  assert.equal(m.board_index,1);
  assert.deepEqual(m.extra_pad_indices,[3]);
  assert.deepEqual(m.units.map(u=>[u.page_index,u.device,u.footprint,u.pins.map(p=>p.pad_indices)]),
    [[0,'different-library','unknown',[[0,2],[]]],[2,'different-uuid','equal',[[1]]]]);
  assert.equal(out.page_comparison,null);
  assert.equal(out.board_comparison,null);
  assert.equal(out.modified_at,'equal');
  assert.equal(m.units[0].pins[0].marked_with_named_pad,true);
  assert.equal(m.units[0].pins[0].enet_nets,'not-run');
  assert.equal(check({page,board:{...board,project_modified_at:null}}).modified_at,'unknown');
});

test('joint check rejects project or timestamp drift, identity collisions and malformed evidence',()=>{
  for(const mutate of [
    x=>x.board.context.project_id='other', x=>x.page.project_modified_at='t2',
    x=>x.board.items[1].component.designator='U3', x=>x.board.items[1].component.unique_id='other',
    x=>x.board.extension_version='0.7.0', x=>x.board.pcb_netlist=null, x=>x.page.schematic_netlist.api='pcb_Net.getNetlist',
    x=>x.page.engineering_verified=true, x=>x.page.items.reverse(), x=>x.board.extra=true,
    x=>x.board.items[1].component.pads[0].parent_id='e', x=>x.page.items[2].component.pins[0].number='01'
  ]){
    const x=structuredClone(pair);
    mutate(x);
    check(x,plain,1);
  }
  check('{"page":null,'+JSON.stringify(pair).slice(1),plain,1);
  check(full,plain,1);
});

test('strict join checks each original ENET against its own digest and project without fallback',()=>{
  const out=check(full,strict);
  assert.equal(out.page_comparison.schematic_netlist_match,true);
  assert.equal(out.board_comparison.pcb_netlist_match,true);
  assert.deepEqual(out.matched[0].units.flatMap(u=>u.pins.map(p=>p.enet_nets)),['different-named','missing-both','empty-both']);
  const same=netlist('PrivateNetA')+' ';
  const withPcb=raw=>({...full,pcb_enet:raw,board:{...board,pcb_netlist:stamp('pcb_Net.getNetlist',raw)}});
  assert.equal(check(withPcb(same),strict).matched[0].units[0].pins[0].enet_nets,'same-named');
  const other=schematic_enet.replace(project_id,'OtherProject');
  for(const x of [pair,{...full,pcb_enet:undefined},{...full,schematic_enet:pcb_enet},
    {...full,pcb_enet:schematic_enet},{...full,pcb_enet:pcb_enet+' '},
    {...full,schematic_enet:other,page:{...page,schematic_netlist:stamp('sch_Netlist.getNetlist',other)}}])
    check(x,strict,1);
});

function privatePair(extension_version='0.11.0'){
  const board_link={board_name:'PrivateBoard',board_id:null,schematic_id:'PrivateSch',pcb_id:'pcb',page_ids:['sch']};
  const raw='\uFEFF'+netlist('Private电源<&>').replace('{','{\r\n')+'\n';
  const sch={...page,extension_version,board_link,schematic_netlist:stamp('sch_Netlist.getNetlist',raw)};
  const pcb=structuredClone({...board,extension_version,board_link});
  pcb.items[1].bindings={...bindings,device:{...ref('dev'),uuid_path:'uuid.uuid'}};
  return {page:sch,board:pcb,schematic_enet:raw,pcb_enet};
}
function privateLines(data){
  return [JSON.stringify({receipt:data.page,enet:data.schematic_enet}).replaceAll('<','\\u003c')
    .replaceAll('>','\\u003e').replaceAll('&','\\u0026'), JSON.stringify({receipt:data.board,enet:data.pcb_enet})];
}

const release=fileURLToPath(new URL('../../../distributions/eda-online-check.mjs',import.meta.url));
test('portable release is reproducible from the checked sources and pinned profile',()=>{
  assert.ok(readFileSync(release).equals(Buffer.from(bundle())));
});

test('portable summary distinguishes coverage, missing numbers, unknowns and multiple pads',()=>{
  const input=privateLines(privatePair()).join('\n');
  const run=(text,...args)=>spawnSync(process.execPath,[release,...args],{input:text,encoding:'utf8',windowsHide:true});
  const result=run(input,lines,'--summary');
  assert.equal(result.status,0,result.stderr);
  assert.doesNotMatch(result.stdout,/Private|电源|U99|onlyPage|onlyBoard|indices/);
  const r=JSON.parse(result.stdout);
  assert.equal(r.kind,'page-board-summary');
  assert.deepEqual([r.enets_checked,r.host_authenticated,r.common_revision,r.physical_mapping,r.engineering_verified],
    [true,false,'unknown','not-run',false]);
  assert.deepEqual([r.page_only_components,r.board_only_components,r.matched_components,r.matched_units,r.matched_pins],
    [1,1,1,2,3]);
  assert.deepEqual([r.without_pad,r.multiple_pads,r.extra_pads],[1,1,1]);
  assert.deepEqual(r.enet_nets,{'different-named':1,'missing-both':1,'empty-both':1});
  assert.deepEqual(r.marked_with_named_pad,{true:1,unknown:1,false:1});
  assert.deepEqual(r.matched_unit_bindings.device,{'different-library':1,'different-uuid':1});
  assert.deepEqual(r.pcb.pads,{same_named:1,both_empty:1,missing:1,unreported:1});
  assert.deepEqual([r.schematic.missing_in_enet,r.pcb.missing_in_enet,r.schematic.pins_missing_in_enet,
    r.schematic.matching_names,r.schematic.marked_with_named_net],[1,1,1,2,1]);
  assert.equal(r.matched,undefined);
  for(const fail of [run(input,plain,'--summary'),run(input,lines,'--summary','extra'),
    run(input.slice(0,-1),lines,'--summary'),run(privateLines(full).join('\n'),lines,'--summary')]){
    assert.equal(fail.status,1);
    assert.equal(fail.stdout,'');
    assert.equal(JSON.parse(fail.stderr).state,'rejected');
  }
});

test('pinned folder manifest catches common omissions and wrong board links in two otherwise valid receipts',()=>{
  const profile={
    boards:{b1:{uuid:'b1',title:'PrivateBoard'},b2:{uuid:'b2',title:'PrivateOther'}},
    schematics:{PrivateSch:{uuid:'PrivateSch',name:'A',board:'b1'},s2:{uuid:'s2',name:'B',board:'b2'}},
    sheets:{z:{uuid:'z',title:'P2',schematic_uuid:'PrivateSch'},sch:{uuid:'sch',title:'P1',schematic_uuid:'PrivateSch'},
      other:{uuid:'other',title:'P1',schematic_uuid:'s2'}},
    pcbs:{pcb:{uuid:'pcb',title:'Layout',board:'b1',parent_uuid:''},p2:{uuid:'p2',title:'Layout2',board:'b2',parent_uuid:''},
      spare:{uuid:'spare',title:'PrivateSpare',board:'',parent_uuid:''}},
    simSchematics:{sim:{uuid:'sim',title:'Simulation'}},
    simulations:{run:{uuid:'run',title:'P1',simSchematic:'sim',docType:8}},panels:{},blockSymbols:{}
  };
  const raw='\uFEFF'+JSON.stringify({format:'folder',profile},null,2)+'\r\n';
  const digest=text=>createHash('sha256').update(text).digest('hex');
  const data=privatePair();
  function linked(patch){
    const d=structuredClone(data);
    d.page.board_link=d.board.board_link={...d.page.board_link,page_ids:['sch','z'],...patch};
    return d;
  }
  function run(d,text=raw,hash=digest(text),status=1){
    const input=[...privateLines(d),text].join('\r\n');
    const r=spawnSync(process.execPath,[release,lines,'--manifest',hash],{input,encoding:'utf8',timeout:5000,windowsHide:true});
    assert.doesNotMatch(r.stdout+r.stderr,/Private|电源|U99|onlyPage|onlyBoard/);
    assert.equal(r.status,status,r.stderr);
    assert.equal(status?r.stdout:r.stderr,'');
    const out=JSON.parse(status?r.stderr:r.stdout);
    assert.equal(out.state,status?'rejected':'candidate-checked');
    assert.equal(out.engineering_verified,false);
    return out;
  }
  for(const board_id of [null,'b1']){
    const out=run(linked({board_id}),raw,digest(raw),0);
    assert.deepEqual([out.kind,out.enets_checked,out.common_revision,out.design_wide_coverage],
      ['page-board-summary',true,'unknown','unverified']);
    const {sha256,board_pages,other_pages,simulations,unassigned_pcbs}=out.manifest;
    assert.deepEqual([sha256,board_pages,other_pages,simulations,unassigned_pcbs],[digest(raw),2,1,1,1]);
  }
  for(const patch of [{page_ids:['sch']},{page_ids:['other','sch']},{board_id:'b2'},{board_name:'PrivateOther'}]){
    const d=linked(patch);
    assert.equal(check(privateLines(d).join('\n'),lines).board_link,'matching-observations');
    run(d);
  }
  const valid=linked({});
  run({...valid,pcb_enet:pcb_enet+' '});
  run(valid,raw.slice(1),digest(raw));
  run(valid,raw.trimEnd(),digest(raw));
  run(valid,raw.replace('{','{"format":"folder",'));
  run(valid,raw.replace('"blockSymbols": {}','"blockSymbols": {"unknown":{}}'));
  run(valid,raw.replace('"simSchematic": "sim"','"simSchematic": "missing"'));
});

test('single-file checker matches CLI bytes with read access limited to the release file',()=>{
  const permissions=process.allowedNodeEnvironmentFlags.has('--permission')?['--permission']:
    ['--experimental-permission','--disable-warning=ExperimentalWarning'];
  const [a,b]=privateLines(privatePair());
  const conflict=privatePair();
  conflict.board.items[0].component.designator='U2';
  for(const [mode,input,expected] of [
    [strict,JSON.stringify(full),0],
    [lines,privateLines(privatePair('0.10.0')).join('\n'),0],
    [lines,a+'\r\n'+b+'\r\n',0],
    [lines,privateLines(conflict).join('\n'),1],
    [lines,'{"\\u0065net":null,'+a.slice(1)+'\n'+b,1],
    [lines,a+'\n'+JSON.stringify({...JSON.parse(b),enet:pcb_enet+' '}),1],
    [lines,a+'\n'+privateLines(privatePair('0.10.0'))[1],1],
    ['--invalid-mode',a+'\n'+b,1]
  ]){
    const run=args=>{
      const {status,stdout,stderr,error}=spawnSync(process.execPath,[...args,mode],{input,timeout:5000,windowsHide:true});
      assert.ifError(error);
      assert.equal(status,expected,stderr.toString());
      assert.doesNotMatch(stdout.toString()+stderr.toString(),/Private|电源|U99|onlyPage|onlyBoard/);
      assert.equal((status?stdout:stderr).length,0);
      const result=JSON.parse((status?stderr:stdout).toString());
      assert.equal(result.state,status?'rejected':'candidate-checked');
      assert.equal(result.engineering_verified,false);
      return {status,stdout,stderr};
    };
    assert.deepEqual(run([...permissions,'--allow-fs-read='+release,release]),run([cli]));
  }
});

test('two private lines preserve original ENET bytes and strict results for matching releases',()=>{
  for(const version of ['0.10.0','0.11.0']){
    const data=privatePair(version), rows=privateLines(data);
    const expected=check(data,strict);
    assert.equal(expected.pcb_binding_observations.nested_device_uuid,1);
    assert.equal(expected.page_comparison.source_sha256,data.page.schematic_netlist.sha256);
    assert.deepEqual(check(rows.join('\n'),lines),expected);
    assert.deepEqual(check(rows.join('\r\n')+'\r\n',lines),expected);
  }
  const conflict=privatePair();
  conflict.board.items[0].component.designator='U2';
  const rejected=check(privateLines(conflict).join('\n')+'\n',lines,1);
  assert.equal(rejected.reason,'identity-conflict');
  assert.deepEqual(rejected,check(conflict,strict,1));
});

test('two private lines reject malformed framing, duplicate keys and mismatched evidence without echoing data',()=>{
  const data=privatePair(), [a,b]=privateLines(data);
  for(const input of [
    a, b+'\n'+a, a+'\n\n'+b, a+'\n'+b+'\n\n', a+'\n'+b+'\n'+b, JSON.stringify(data),
    a.padEnd(1024*1024+1)+'\n'+b, a+'\n'+b+'\r',
    '{"\\u0065net":null,'+a.slice(1)+'\n'+b, a+'\n{"receipt":null,'+b.slice(1),
    '{"extra":1,'+a.slice(1)+'\n'+b, a+'\n{"extra":1,'+b.slice(1),
    a+'\n'+JSON.stringify({receipt:data.board}), a+'\n'+privateLines(privatePair('0.10.0'))[1],
    privateLines({...data,schematic_enet:data.schematic_enet.replace('\r\n','\n')}).join('\n'),
    privateLines({...data,pcb_enet:data.pcb_enet.replace('PrivateNetB','PrivateNetC')}).join('\n'),
    a+'\n'+b.replace('PrivateBoard','PrivateOtherBoard')
  ]) assert.equal(check(input,lines,1).state,'rejected');
});

test('unmatched exports still cannot claim conflicting component identities',()=>{
  function extend(raw,id){
    const data=JSON.parse(raw);
    data.components[id]={...data.components[uid],props:{'Unique ID':id,Designator:'C1'}};
    return JSON.stringify(data);
  }
  const a=extend(schematic_enet,'extraA'), b=extend(pcb_enet,'extraB');
  const err=check({page:{...page,schematic_netlist:stamp('sch_Netlist.getNetlist',a)},
    board:{...board,pcb_netlist:stamp('pcb_Net.getNetlist',b)},schematic_enet:a,pcb_enet:b},strict,1);
  assert.equal(err.reason,'identity-conflict');
  assert.deepEqual(err.positions,[{field:'unique_id',first:{list:'schematic_enet',index:1},other:{list:'pcb_enet',index:1}}]);
  const swapped=structuredClone(pair);
  swapped.board.items[1].component.designator='Other';
  assert.deepEqual(check(swapped,plain,1).positions,[{field:'designator',first:{list:'page',index:0},other:{list:'board',index:1}}]);
});

test('empty and missing export sides remain distinct and unknown flags never become a negative observation',()=>{
  const changed=JSON.parse(schematic_enet);
  const pins=changed.components[uid].pinInfoMap;
  pins['01'].net='';
  delete pins['1'];
  const raw=JSON.stringify(changed);
  for(const flip of [true,false]){
    const a=flip?schematic_enet:raw,b=flip?raw:pcb_enet;
    const input=structuredClone(full);
    for(const item of input.page.items)for(const pin of item.component.pins)pin.no_connected=null;
    input.schematic_enet=a;
    input.pcb_enet=b;
    input.page.schematic_netlist=stamp('sch_Netlist.getNetlist',a);
    input.board.pcb_netlist=stamp('pcb_Net.getNetlist',b);
    const side=flip?'pcb':'schematic';
    const result=()=>check(input,strict).matched[0].units.flatMap(u=>u.pins);
    assert.deepEqual(result().map(p=>p.enet_nets),['empty-'+side,'missing-both','missing-'+side]);
    assert.deepEqual(result().map(p=>p.marked_with_named_pad),[null,null,null]);
    for(const item of input.page.items)for(const pin of item.component.pins)pin.no_connected=true;
    assert.deepEqual(result().map(p=>p.marked_with_named_pad),[true,null,false]);
    input.board.items[1].component.pads[0].net=null;
    assert.equal(result()[0].marked_with_named_pad,null);
  }
});

test('projected membership counts endpoints, includes one-sided numbers and survives rejection as diagnostics only',()=>{
  const data=structuredClone(full);
  const set=(key,net,number)=>{
    const doc=JSON.parse(data[key]);
    doc.components[uid].pinInfoMap[number]={number,net,name};
    const raw=data[key]=JSON.stringify(doc);
    if(key==='pcb_enet')data.board.pcb_netlist=stamp('pcb_Net.getNetlist',raw);
    else data.page.schematic_netlist=stamp('sch_Netlist.getNetlist',raw);
  };
  assert.equal(check(data,strict).membership.named.different_name_same_set,1);
  set('pcb_enet','PrivateNetA','01');
  set('schematic_enet','PrivateNetA','02');
  const m=check(data,strict).membership;
  assert.equal(m.components,1);
  assert.equal(m.schematic_only,1);
  assert.equal(m.empty_both,1);
  assert.equal(m.named.same_name_changed_set,1);
  set('pcb_enet','PrivateNetA','02');
  assert.equal(check(data,strict).membership.named.same_name_same_set,2);
  set('pcb_enet','PrivateNetB','02');
  assert.equal(check(data,strict).membership.named.different_name_changed_set,1);
  data.board.items[0].component.designator='U2';
  const err=check(data,strict,1);
  assert.equal(err.membership.named.same_name_changed_set,1);
  assert.equal(err.matched,undefined);
});

test('nested PCB devices retain library comparisons, path provenance and version boundaries',()=>{
  const board_link={board_name:'PrivateBoard',board_id:null,schematic_id:'PrivateSch',pcb_id:'pcb',page_ids:['sch']};
  const current=receipt=>({...receipt,extension_version:'0.10.0',board_link});
  const rows=structuredClone(board.items);
  rows[0].bindings={device:null,footprint:ref('fp',project_id)};
  rows[1].bindings={device:{...ref('dev',project_id),uuid_path:'uuid.uuid'},footprint:null};
  for(const mode of [plain,strict]){
    const data={...(mode===plain?pair:full),page:current(page),board:{...current(board),items:rows}};
    const result=check(data,mode);
    assert.deepEqual(result.pcb_binding_observations,{nested_device_uuid:1,device_library_equals_project:1,
      footprint_library_equals_project:1,device_unreported:1,footprint_unreported:1,library_authority:'unknown'});
    assert.equal(result.matched[0].units[0].device,'different-library');
    const legacy={...data,page:{...data.page,extension_version:'0.9.0'},board:{...current(board),extension_version:'0.9.0'}};
    assert.equal(check(legacy,mode).pcb_binding_observations,undefined);
    check({...data,page:legacy.page},mode,1);
    check({...legacy,board:{...legacy.board,items:rows}},mode,1);
    check({...data,board:{...data.board,board_link:null}},mode,1);
    const bad=structuredClone(data);
    bad.page.items[0].bindings.device.uuid_path='uuid.uuid';
    check(bad,mode,1);
    const flat=structuredClone(data);
    delete flat.board.items[1].bindings.device.uuid_path;
    assert.notEqual(check(flat,mode).board_sha256,result.board_sha256);
  }
});

test('board links are mandatory for new pairs, with no upgrade of trust or retroactive change to legacy pairs',()=>{
  const link={board_name:'PrivateBoard',board_id:null,schematic_id:'PrivateSch',pcb_id:'pcb',page_ids:['sch','z']};
  const current=(receipt,board_link)=>({...receipt,extension_version:'0.9.0',board_link});
  for(const mode of [plain,strict]){
    const base=mode===plain?pair:full;
    assert.equal(check(base,mode).board_link,undefined);
    const joined=(a,b)=>({...base,page:current(page,a),board:current(board,b)});
    for(const board_id of [null,'PrivateId']){
      const value={...link,board_id};
      assert.equal(check(joined(value,value),mode).board_link,'matching-observations');
    }
    for(const value of [null,undefined,{...link,board_name:'PrivateAlt'},{...link,board_id:'PrivateId'},
      {...link,schematic_id:'PrivateAlt'},{...link,page_ids:['sch']}]){
      check(joined(value,link),mode,1);
      check(joined(link,value),mode,1);
    }
    check({...base,board:current(board,link)},mode,1);
    check({...base,page:{...page,board_link:link}},mode,1);
    for(const patch of [{board_id:undefined},{board_id:''},{board_name:' '},{pcb_id:'other'},{page_ids:['z']},
      {page_ids:['z','sch']},{page_ids:['sch','sch']},{page_ids:['pcb','sch']},{extra:1},{board_id:'PrivateSch'}]){
      const bad={...link,...patch};
      check(joined(bad,bad),mode,1);
    }
  }
});
