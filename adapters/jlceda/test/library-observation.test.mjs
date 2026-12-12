import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {planLibraryLookup,observeExactLibrary,LOOKUP_SOURCE,matchEnetLibrary} from '../build/library-lookup.js';
import {readLibraryHost,validateLibraryObservation,prepareModuleLibraryInputs,LIBRARY_SOURCE} from '../build/library-observation.js';
const box={minX:-10,minY:-10,maxX:10,maxY:10};
const req={deviceUuid:'d'.repeat(32),libraryUuid:'a'.repeat(32),subParts:[]};
function fixture(parts=[]){
 const calls=[];
 const device={libraryType:'3',uuid:req.deviceUuid,libraryUuid:req.libraryUuid,name:'ExactPart',property:{manufacturerId:'ExactPart'},
  subPartNames:parts,association:{symbol:{type:2,uuid:'sym',libraryUuid:'separate-symbol-library'},footprint:{uuid:'fp',libraryUuid:'separate-footprint-library'}}};
 const pin={pinId:'pin',pinNumber:'1',pinName:'VCC',x:-10,y:0,rotation:0,side:'left',length:5,direction:'Power'};
 const symbol={uuid:'sym',bodyBBox:box,fullBBox:box,pins:[pin],textAnchors:[]};
 const pad={padId:'pad',padNumber:'1',shape:'RECT',type:'NORMAL',plated:false,x:0,y:0,rotation:0,width:10,height:20,layerIds:[1],bbox:box};
 const footprint={uuid:'fp',bodyBBox:box,fullBBox:box,pads:[pad]};
 const api={lib_Device:{async get(...args){calls.push(['device',...args]);return device;}},
  lib_Symbol:{async getGeometry(...args){calls.push(['symbol',...args]);return {...symbol,...(args[2]?{subPartName:args[2]}:{})};},async getDocumentSource(...args){calls.push(['symbol-source',...args]);return 'raw symbol source';}},
  lib_Footprint:{async getGeometry(...args){calls.push(['footprint',...args]);return footprint;},async getDocumentSource(){return 'raw footprint source';}}};
 return {calls,api,device,pin,symbol,pad,footprint};
}
const observe=async(f=fixture(),request=req)=>validateLibraryObservation(await readLibraryHost(request,f.api),request);
const query={supplierId:'C123',manufacturerId:'EXACT-01'};
function lookupFixture(){
 const f=fixture();
 f.device.property={supplier:'LCSC',...query};
 f.api.lib_Device.getByLcscIds=async(ids,library,multi)=>{
  assert.equal(JSON.stringify(ids),'["C123"]');assert.equal(library,undefined);assert.equal(multi,true);
  return [{uuid:req.deviceUuid,libraryUuid:req.libraryUuid}];
 };
 return f;
}
function repeatedEnet(){
 const components={};
 for(const [id,name] of [['a','VCC'],['b','Vcc'],['c','']]){
  components[id]={props:{Supplier:'LCSC','Supplier Part':'C123','Manufacturer Part':'EXACT-01'},
   pinInfoMap:{'1':{name,number:'1',net:'',props:{}}}};
 }
 return JSON.stringify({version:'2.0.0',components,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}});
}
test('shared lookup checks each ENET instance separately and preserves unknown NC intent',async()=>{
 const f=lookupFixture(),get=f.api.lib_Device.getByLcscIds;let count=0;
 f.api.lib_Device.getByLcscIds=async(...args)=>{count++;return get(...args);};
 const out=await matchEnetLibrary(repeatedEnet(),['a','b','c'],f.api);
 assert.equal(count,1);assert.equal(out.observations.length,1);
 const [a,b,c]=out.components;
 assert.equal(a.target.pins[0].pinId,'pin');assert.equal(a.pins[0].intentional_nc,'unknown');
 assert.deepEqual(a.open_pins,['/components/a/pinInfoMap/1']);
 assert.equal(b.target,null);assert.equal(c.target,null);
 assert.deepEqual(b.reasons,['pin-identity-mismatch:/components/b/pinInfoMap/1']);
});
test('extra, missing, duplicate and multipart symbol pins cannot supply a mapping',async()=>{
 for(const mode of ['extra','missing','duplicate','multipart']){
  const f=lookupFixture();
  if(mode==='missing')f.symbol.pins=[];
  else if(mode==='multipart')f.device.subPartNames=['A'];
  else f.symbol.pins.push({...f.pin,pinId:'p2',pinNumber:mode==='extra'?'2':'1'});
  const out=await matchEnetLibrary(repeatedEnet(),['a'],f.api);
  assert.equal(out.components[0].target,null);assert.ok(out.components[0].reasons.length);
 }
});
test('invalid selection fails before the first library query',async()=>{
 const f=lookupFixture();let count=0;f.api.lib_Device.getByLcscIds=async()=>{count++;return [];};
 for(const ids of [[],['a','a'],['a','absent']])await assert.rejects(matchEnetLibrary(repeatedEnet(),ids,f.api),/distinct known/);
 assert.equal(count,0);
});
test('source lookup groups repeats, quarantines conflicting MPNs and keeps provenance',()=>{
 const components={};
 for(const [i,[code,mpn]] of [['C123','EXACT-01'],['C123','EXACT-01'],['C124','X'],['C124','x'],['C012','Y'],['C125','']].entries()){
  components['u'+i]={props:{'Unique ID':'u'+i,Supplier:'LCSC','Supplier Part':code,'Manufacturer Part':mpn},pinInfoMap:{'1':{name:'1',number:'1',net:'GND',props:{}}}};
 }
 const plan=planLibraryLookup(JSON.stringify({version:'2.0.0',components,designRule:{},differentialPair:{},netClass:{},equalLengthNetGroup:{}}));
 assert.deepEqual(plan.queries,[query]);assert.equal(plan.components.length,6);
 assert.equal(plan.components.filter(c=>c.reason==='conflicting-mpn').length,2);
 assert.equal(plan.components[0].source_pointer,'/components/u0');
});
test('fixed SDK query resolves the device library and reads associated geometry',async()=>{
 const f=lookupFixture();
 const result=await vm.runInNewContext(`(async()=>{${LOOKUP_SOURCE}})()`,{eda:f.api,__CLI__:{args:query}});
 assert.deepEqual(structuredClone(result.matches),[req]);
 const {inventory}=await observeExactLibrary(query,f.api);
 assert.equal(inventory.pins.length,1);assert.equal(inventory.pads.length,1);
 assert.ok(inventory.blockers.includes('device-pin-to-pad-map-not-verified'));
});
test('multiple exact hits and wrong MPNs never trigger geometry reads',async()=>{
 const f=lookupFixture();f.device.property.manufacturerId='exact-01';
 assert.equal((await observeExactLibrary(query,f.api)).lookup.state,'no-exact-match');
 f.device.property.manufacturerId=query.manufacturerId;
 f.api.lib_Device.getByLcscIds=async()=>['aa','bb'].map(uuid=>({uuid,libraryUuid:req.libraryUuid}));
 f.api.lib_Device.get=async uuid=>({...f.device,uuid});
 const result=await observeExactLibrary(query,f.api);assert.equal(result.lookup.state,'ambiguous');
 assert.equal(result.inventory,null);assert.ok(!f.calls.some(c=>c[0]==='symbol'));
});
test('malformed, repeated and excessive hits cannot establish uniqueness',async()=>{
 const row={uuid:req.deviceUuid,libraryUuid:req.libraryUuid};
 for(const [rows,error] of [[[row,row],/Duplicate/],[[{}],/identity/],[Array(33).fill(row),/oversized/]]){
  const f=lookupFixture();f.api.lib_Device.getByLcscIds=async()=>rows;
  await assert.rejects(observeExactLibrary(query,f.api),error);
  assert.ok(!f.calls.some(c=>c[0]==='symbol'));
 }
 const f=lookupFixture();delete f.device.property.manufacturerId;
 await assert.rejects(observeExactLibrary(query,f.api),/missing supplier identity/);
});
test('a stable but different device after search cannot be bound',async()=>{
 const f=lookupFixture();let calls=0;
 f.api.lib_Device.get=async()=>++calls===1?f.device:{...f.device,property:{...f.device.property,supplierId:'C321'}};
 await assert.rejects(observeExactLibrary(query,f.api),/changed after exact lookup/);
 await assert.rejects(observeExactLibrary({...query,supplierId:'C123;'},f.api),/Invalid exact lookup/);
});
const candidate=(pins=[{number:'1',name:'VCC'}])=>({connectivity:{components:[{id:'u',device:{deviceUuid:req.deviceUuid,libraryUuid:req.libraryUuid},pins}]}});
test('official references retain distinct device/symbol/footprint libraries and units',async()=>{
 const f=fixture(),o=await observe(f);
 assert.deepEqual(o.units,{symbol:'10mil',footprint:'mil'});assert.equal(o.pins[0].number,'1');assert.equal(o.pads[0].number,'1');
 assert.deepEqual(f.calls.find(c=>c[0]==='symbol'),['symbol','sym','separate-symbol-library']);
 assert.deepEqual(f.calls.find(c=>c[0]==='footprint'),['footprint','fp','separate-footprint-library']);
 assert.equal(o.raw.before.symbol_source.value,'raw symbol source');assert.ok(o.blockers.includes('capture-origin-not-authenticated'));
 assert.equal(prepareModuleLibraryInputs(candidate(),[o]).components[0].state,'inventory-matched-candidate');
});
test('serialized fixed host template runs without module helpers or imports',async()=>{
 const f=fixture();const raw=await vm.runInNewContext(`(async()=>{${LIBRARY_SOURCE}})()`,{eda:f.api,__CLI__:{args:req}});
 assert.equal(validateLibraryObservation(raw,req).pins.length,1);
});
test('undefined, SDK failure and unsupported are different and never empty success',async()=>{
 for(const state of ['undefined','error','unsupported']){
  const f=fixture();
  f.api.lib_Symbol.getGeometry=state==='unsupported'?undefined:async()=>{if(state==='error')throw new Error('offline');return undefined;};
  const o=await observe(f);assert.equal(o.raw.before.symbols[0].geometry.state,state);
  assert.equal(o.pins.length,0);assert.ok(o.blockers.includes(`symbol:single:${state}`));
  assert.equal(prepareModuleLibraryInputs(candidate(),[o]).components[0].state,'unavailable');
 }
 const f=fixture();f.api.lib_Device.get=async()=>undefined;const o=await observe(f);
 assert.equal(o.raw.before.dependency_state,'device-unavailable');assert.equal(f.calls.length,0);
});
test('all requested subparts read explicitly; missing parts reject before dependent calls',async()=>{
 const f=fixture(['A','B']),request={...req,subParts:['B','A']};const o=await observe(f,request);
 assert.deepEqual(f.calls.filter(c=>c[0]==='symbol').map(c=>c[3]),['B','A','B','A']);
 assert.ok(prepareModuleLibraryInputs(candidate(),[o]).components[0].blockers.includes('multipart-placement-binding-not-supported'));
 const g=fixture(['A','B']);await assert.rejects(()=>readLibraryHost(req,g.api),/subpart/);assert.equal(g.calls.length,1);
});
test('device and geometry identity mismatch cannot supply layout pins',async()=>{
 const f=fixture();f.device.uuid='other';await assert.rejects(()=>observe(f),/identity/);
 for(const field of ['symbol','footprint']){
  const g=fixture();g[field].uuid='other';await assert.rejects(()=>observe(g),/identity/);
 }
 const g=fixture();g.device.association.symbol.type=18;await assert.rejects(()=>observe(g),/component/);
});
test('library changes across captures reject rather than accepting stale dependency state',async()=>{
 const f=fixture();let count=0;f.api.lib_Device.get=async()=>({...f.device,name:count++?'new revision':'old revision'});
 await assert.rejects(()=>observe(f),/changed/);
});
test('no associated footprint stays unknown and raw no-footprint state retained',async()=>{
 const f=fixture();delete f.device.association.footprint;const o=await observe(f);
 assert.ok(o.blockers.includes('no-footprint-association'));assert.deepEqual(o.pads,[]);
 assert.equal(f.calls.some(c=>c[0]==='footprint'),false);
});
test('bad pin geometry, duplicate IDs, unsafe numbers and malformed boxes reject',async()=>{
 for(const mutate of [f=>f.pin.x=NaN,f=>f.pin.side='guess',f=>f.pin.direction='guess',f=>f.pin.length=-1,
  f=>f.symbol.pins.push({...f.pin}),f=>f.symbol.bodyBBox={...box,minX:100},f=>f.pad.width=0,f=>f.footprint.pads.push({...f.pad})]){
  const f=fixture();mutate(f);
  if(Number.isNaN(f.pin.x)){const o=await observe(f);assert.equal(o.raw.before.symbols[0].geometry.state,'error');}
  else await assert.rejects(()=>observe(f));
 }
});
test('layout input requires exact full pin identities and revalidates raw observation',async()=>{
 const o=await observe();
 for(const pins of [[{number:'1',name:'GND'}],[{number:'2',name:'VCC'}],[],[{number:'1',name:'VCC'},{number:'2',name:'X'}]]){
  const report=prepareModuleLibraryInputs(candidate(pins),[o]);assert.equal(report.components[0].state,'unavailable');assert.deepEqual(report.components[0].pins,[]);
 }
 o.pins[0].number='forged';assert.equal(prepareModuleLibraryInputs(candidate(),[o]).components[0].pins[0].number,'1');
 assert.throws(()=>prepareModuleLibraryInputs(candidate(),[o,o]),/Duplicate/);
 assert.equal(prepareModuleLibraryInputs(candidate(),[]).components[0].state,'unavailable');
});
test('duplicate numbered and empty pins retained in capture but refused for placement',async()=>{
 for(const mode of ['empty','duplicate']){
  const f=fixture();if(mode==='empty')f.pin.pinNumber='';else f.symbol.pins.push({...f.pin,pinId:'other'});
  const o=await observe(f),pins=o.pins.map(p=>({number:p.number,name:p.name}));
  const c=prepareModuleLibraryInputs(candidate(pins),[o]).components[0];assert.equal(c.state,'unavailable');
 }
});
test('caller request mutations during await do not redirect library identity',async()=>{
 const f=fixture(),request=structuredClone(req),original=f.api.lib_Device.get;
 f.api.lib_Device.get=async(...args)=>{request.libraryUuid='changed';return original(...args);};
 const raw=await readLibraryHost(request,f.api);assert.deepEqual(raw.request,req);assert.equal(validateLibraryObservation(raw,req).pins.length,1);
});
test('text anchors, optional footprint boxes and drilling fields reject malformed SDK geometry',async()=>{
 for(const mutate of [f=>f.symbol.textAnchors=[{key:'Designator',x:'NOT_A_NUMBER',y:0,rotation:0}],
  f=>f.symbol.textAnchors=[{key:'Value',x:0,y:0,rotation:0,alignHorizontal:'guess'}],
  f=>f.symbol.textAnchors=[{key:'Value',x:0,y:0,rotation:0,alignVertical:'guess'}],
  f=>f.pad.holeDiameter=-12,f=>f.pad.holeDiameter='12',f=>f.pad.holeType='UNSUPPORTED',
  f=>f.pad.slotSize={length:10,width:0},f=>f.pad.slotSize={length:10,width:'1'},
  f=>f.footprint.courtyardBBox={...box,maxX:-20},f=>f.footprint.model3DBBox={...box,minY:'0'}]){
  const f=fixture();mutate(f);await assert.rejects(()=>observe(f));
 }
 const f=fixture();f.symbol.textAnchors=[{key:'Designator',x:0,y:0,rotation:0,alignHorizontal:'left',alignVertical:'middle'}];
 Object.assign(f.pad,{holeType:'SLOT',holeDiameter:2,slotSize:{length:4,width:2}});
 f.footprint.courtyardBBox=box;assert.equal((await observe(f)).pins.length,1);
});
