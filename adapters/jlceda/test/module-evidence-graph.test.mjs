import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
  compileModuleEvidenceGraph, MODULE_EVIDENCE_GRAPH_KIND, MODULE_NODE_KINDS, MODULE_EVIDENCE_STATES,
  MODULE_RELATIONS, MODULE_WITNESS_KINDS, MODULE_GRAPH_BLOCKER_CODES, moduleGraphNodeId,
} from '../build/module-evidence-graph.js';

const root='a'.repeat(64), artifact='b'.repeat(64), attestation='c'.repeat(64);
const snapshot={snapshot_id:'snap:one',project_id:'project-a',root_sha256:root,revision:'rev:7'};
const locator=(pointer='/components/U1')=>({...snapshot,artifact_path:'design/project.json',artifact_sha256:artifact,json_pointer:pointer});
const witness=(kind='snapshot-binding')=>({kind,locator:locator('/attestations/snapshot'),attestation_sha256:attestation});
const nodes=[
 {kind:'component',identity:{ref:'U1'},state:'candidate',locator:locator('/components/U1')},
 {kind:'pin',identity:{component:'U1',number:'1'},state:'candidate',locator:locator('/components/U1/pins/1')},
 {kind:'net',identity:{name:'VIN'},state:'candidate',locator:locator('/nets/0')},
 {kind:'boundary_port',identity:{name:'VIN_IN'},state:'candidate',locator:locator('/ports/0')},
];
function coverage(graph){graph.coverage={expected_node_count:graph.nodes.length,observed_node_count:graph.nodes.length,expected_edge_count:graph.edges.length,observed_edge_count:graph.edges.length,truncated:false};return graph;}
function sourceGraph(){return coverage({schema_version:1,kind:MODULE_EVIDENCE_GRAPH_KIND,source_snapshot:structuredClone(snapshot),nodes:structuredClone(nodes),edges:[],witnesses:[witness()]});}
function linkGraph(){const input=sourceGraph();
 input.edges=[
  {relation:'has-pin',from:moduleGraphNodeId(snapshot,'component',{ref:'U1'}),to:moduleGraphNodeId(snapshot,'pin',{component:'U1',number:'1'}),state:'candidate',locator:locator('/components/U1/pins/1')},
  {relation:'pin-on-net',from:moduleGraphNodeId(snapshot,'pin',{component:'U1',number:'1'}),to:moduleGraphNodeId(snapshot,'net',{name:'VIN'}),state:'candidate',locator:locator('/nets/0/pins/0')},
  {relation:'boundary-on-net',from:moduleGraphNodeId(snapshot,'boundary_port',{name:'VIN_IN'}),to:moduleGraphNodeId(snapshot,'net',{name:'VIN'}),state:'candidate',locator:locator('/ports/0/net')},
 ];return coverage(input);}
const has=(result,code)=>result.blockers.some(b=>b.code===code);
function schemaErrors(schema,value,root=schema,path='$'){
 if(schema.$ref){const target=schema.$ref.split('/').slice(1).reduce((v,k)=>v[k.replaceAll('~1','/').replaceAll('~0','~')],root);return schemaErrors(target,value,root,path);}
 if(schema.oneOf){const matches=schema.oneOf.filter(branch=>schemaErrors(branch,value,root,path).length===0).length;return matches===1?[]:[`${path}: oneOf matched ${matches} branches`];}
 if(schema.anyOf&& !schema.anyOf.some(branch=>schemaErrors(branch,value,root,path).length===0))return [`${path}: anyOf matched no branches`];
 if(schema.allOf){const all=schema.allOf.flatMap(branch=>schemaErrors(branch,value,root,path));if(all.length)return all;}
 const errors=[];const typeOk={object:value!==null&&typeof value==='object'&&!Array.isArray(value),array:Array.isArray(value),string:typeof value==='string',integer:Number.isInteger(value),number:typeof value==='number',boolean:typeof value==='boolean'};
 if(schema.type&&!typeOk[schema.type])return [`${path}: type`];
 if('const'in schema&&value!==schema.const)errors.push(`${path}: const`);if(schema.enum&&!schema.enum.includes(value))errors.push(`${path}: enum`);
 if(schema.minLength!==undefined&&value.length<schema.minLength)errors.push(`${path}: minLength`);if(schema.minProperties!==undefined&&Object.keys(value).length<schema.minProperties)errors.push(`${path}: minProperties`);if(schema.minimum!==undefined&&value<schema.minimum)errors.push(`${path}: minimum`);if(schema.pattern&&!new RegExp(schema.pattern).test(value))errors.push(`${path}: pattern`);
 if(schema.minItems!==undefined&&value.length<schema.minItems)errors.push(`${path}: minItems`);if(schema.maxItems!==undefined&&value.length>schema.maxItems)errors.push(`${path}: maxItems`);
 if(schema.propertyNames)for(const key of Object.keys(value))errors.push(...schemaErrors(schema.propertyNames,key,root,`${path}.<key>`));
 if(schema.required)for(const k of schema.required)if(!Object.hasOwn(value,k))errors.push(`${path}: missing ${k}`);
 if(schema.properties){for(const [k,v]of Object.entries(value)){if(schema.properties[k])errors.push(...schemaErrors(schema.properties[k],v,root,`${path}.${k}`));else if(schema.additionalProperties===false)errors.push(`${path}: additional ${k}`);}}
 if(schema.additionalProperties&&typeof schema.additionalProperties==='object')for(const [k,v]of Object.entries(value))if(!schema.properties?.[k])errors.push(...schemaErrors(schema.additionalProperties,v,root,`${path}.${k}`));
 if(schema.items)for(let i=0;i<value.length;i++)errors.push(...schemaErrors(schema.items,value[i],root,`${path}[${i}]`));return errors;
}

test('schema is the versioned machine contract and matches compiler enums',async()=>{
 const schema=JSON.parse(await readFile(new URL('../../../knowledge/schemas/module-evidence-graph-v1.schema.json',import.meta.url),'utf8'));
 assert.equal(schema.$schema,'https://json-schema.org/draft/2020-12/schema');
 assert.equal(schema.$id,'https://eda.local/schemas/module-evidence-graph-v1.schema.json');
 assert.equal(schema.$defs.source.properties.schema_version.const,1);
 assert.equal(schema.$defs.source.properties.kind.const,MODULE_EVIDENCE_GRAPH_KIND);
 assert.deepEqual(schema.$defs.nodeKind.enum,MODULE_NODE_KINDS);
 assert.deepEqual(schema.$defs.state.enum,MODULE_EVIDENCE_STATES);
 assert.deepEqual(schema.$defs.relation.enum,MODULE_RELATIONS);
 assert.deepEqual(schema.$defs.witness.properties.kind.enum,MODULE_WITNESS_KINDS);
 for(const name of ['source','compiled','snapshot','locator','witness','node','edge','blocker']) assert.equal(schema.$defs[name].additionalProperties,false);
 const source=sourceGraph();const compiled=compileModuleEvidenceGraph(source);
  assert.deepEqual(schema.$defs.blocker.properties.code.enum,MODULE_GRAPH_BLOCKER_CODES);
 assert.deepEqual(schemaErrors(schema,source),[]);assert.deepEqual(schemaErrors(schema,compiled),[]);
 const incomplete=structuredClone(source);incomplete.coverage.truncated=true;assert.deepEqual(schemaErrors(schema,incomplete),[]);assert.ok(has(compileModuleEvidenceGraph(incomplete),'coverage-incomplete'));
});

test('snapshot witness never authenticates and graph references retain exact cross-links',()=>{
 const result=compileModuleEvidenceGraph(linkGraph());
 assert.equal(result.state,'candidate');assert.equal(result.identity_assessment,'unverified');assert.ok(has(result,'identity-witness-unverified'));
 assert.equal(result.nodes.length,4);assert.equal(result.edges.length,3);
 assert.ok(result.nodes.every(n=>/^[a-z_]+:[a-f0-9]{64}$/.test(n.node_id)));
 assert.equal(result.edges[0].from_id,result.nodes[0].node_id);
 assert.equal(result.edges[0].to_id,result.nodes[1].node_id);
 assert.equal(result.nodes[0].evidence_state,'candidate');
});

test('matching root hash without a trusted verifier stays candidate and unverified',()=>{
 const input=sourceGraph();
 const result=compileModuleEvidenceGraph(input);
 assert.equal(result.source_snapshot.root_sha256,root);
 assert.equal(result.identity_assessment,'unverified');assert.equal(result.state,'candidate');
 assert.ok(has(result,'identity-witness-unverified'));
 assert.ok(result.nodes.every(n=>n.evidence_state==='candidate'));
});

test('reviewed and validated declarations remain candidates without an external gate',()=>{
 const input=sourceGraph();input.nodes[0].state='reviewed';input.nodes[1].state='validated';
 let result=compileModuleEvidenceGraph(input);
 assert.equal(result.nodes[0].evidence_state,'candidate');assert.equal(result.nodes[1].evidence_state,'candidate');
 assert.ok(has(result,'state-witness-missing'));
 input.nodes[0].witness=witness('review');input.nodes[1].witness=witness('engineering-validation');
 result=compileModuleEvidenceGraph(input);
 assert.equal(result.nodes[0].evidence_state,'candidate');assert.equal(result.nodes[1].evidence_state,'candidate');
 assert.equal(result.nodes[0].state_authority,'declared-unverified');
});

test('unknown, conflict, and unsupported remain distinct and are never converted to absence',()=>{
 const input=sourceGraph();input.nodes[0].state='unknown';input.nodes[1].state='conflict';input.nodes[2].state='unsupported';
 const result=compileModuleEvidenceGraph(input);
 assert.deepEqual(result.nodes.slice(0,3).map(n=>n.evidence_state),['unknown','conflict','unsupported']);
 assert.ok(!('absent' in result.nodes[0]));assert.ok(!('nc' in result.nodes[0]));
});

test('NFC-equivalent duplicate identities fail closed and IDs preserve case',()=>{
 const input=sourceGraph();input.nodes.push({...structuredClone(input.nodes[0]),identity:{ref:'U\u0301'}});input.nodes[0].identity={ref:'\u00DA'};
 let result=compileModuleEvidenceGraph(input);assert.ok(has(result,'duplicate-identity'));assert.equal(result.state,'blocked');
 const one=sourceGraph();one.nodes[0].identity={ref:'U1'};const upper=compileModuleEvidenceGraph(one).nodes[0].node_id;
 one.nodes[0].identity={ref:'u1'};const lower=compileModuleEvidenceGraph(one).nodes[0].node_id;
 assert.notEqual(upper,lower);
  assert.equal(moduleGraphNodeId(snapshot,'component',{'é':'a','e\u0301':'b'}),null);
});

test('orphan, incompatible, duplicate edges and locator snapshot mismatches fail closed',()=>{
 const input=linkGraph();input.edges.push({...input.edges[0],to:'missing'});
 let result=compileModuleEvidenceGraph(input);assert.ok(has(result,'orphan-edge'));
 const wrong=linkGraph();wrong.edges[0].relation='pin-on-net';result=compileModuleEvidenceGraph(wrong);assert.ok(has(result,'incompatible-edge'));
 const duplicate=linkGraph();duplicate.edges.push(structuredClone(duplicate.edges[0]));result=compileModuleEvidenceGraph(duplicate);assert.ok(has(result,'duplicate-edge'));
 const mismatch=sourceGraph();mismatch.nodes[0].locator.revision='rev:8';result=compileModuleEvidenceGraph(mismatch);assert.ok(has(result,'locator-snapshot-mismatch'));
});

test('malformed paths, hashes, unknown keys and invalid identities are rejected',()=>{
 for(const mutate of [
  g=>g.nodes[0].locator.artifact_path='../outside.json',
  g=>g.nodes[0].locator.artifact_path='design/.',
  g=>g.nodes[0].locator.artifact_path='design/..',
  g=>g.nodes[0].locator.artifact_path='C:/outside.json',
  g=>g.nodes[0].locator.json_pointer='/items/~2bad',
  g=>g.nodes[0].locator.artifact_sha256='bad',
  g=>g.nodes[0].mystery='extra',
  g=>g.nodes[0].identity={},
  g=>g.nodes[0].identity={name:'   '},
 ]){const input=sourceGraph();mutate(input);const result=compileModuleEvidenceGraph(input);assert.equal(result.state,'blocked');}
});

test('raw root flags cannot authenticate a synthetic witness and verifier hooks are absent from the compiler API',()=>{
 const input=sourceGraph();input.authenticated=true;input.identity_assessment='authenticated';
 assert.equal(compileModuleEvidenceGraph.length,1);
 const result=compileModuleEvidenceGraph(input);
 assert.equal(result.identity_assessment,'unverified');assert.equal(result.state,'blocked');
 assert.ok(result.blockers.some(b=>b.code==='identity-witness-unverified'));
});

test('coverage must be complete and exact; conflicting snapshot witnesses and normalized key collisions fail closed',()=>{
 let input=sourceGraph();input.coverage.truncated=true;let result=compileModuleEvidenceGraph(input);assert.ok(has(result,'coverage-incomplete'));
 input=sourceGraph();input.coverage.expected_node_count++;result=compileModuleEvidenceGraph(input);assert.ok(has(result,'coverage-incomplete'));
 input=sourceGraph();input.witnesses.push(witness());result=compileModuleEvidenceGraph(input);assert.ok(has(result,'conflicting-snapshot-witnesses'));
 input=sourceGraph();input.nodes[0].identity={'é':'a','e\u0301':'b'};result=compileModuleEvidenceGraph(input);assert.ok(has(result,'normalized-identity-key-collision'));
});





test('root witness policy rejects malformed, null, unknown, review, and engineering-validation entries without selecting a usable sibling',async()=>{
 const schema=JSON.parse(await readFile(new URL('../../../knowledge/schemas/module-evidence-graph-v1.schema.json',import.meta.url),'utf8'));
 const invalid=[null,{kind:'snapshot-binding',locator:locator('/attestations/snapshot'),attestation_sha256:'bad'},{kind:'mystery',locator:locator('/attestations/snapshot'),attestation_sha256:attestation},witness('review'),witness('engineering-validation')];
 for(const entry of invalid){
  const input=sourceGraph();input.witnesses=[entry];
  const result=compileModuleEvidenceGraph(input);
  assert.equal(result.state,'blocked');assert.ok(has(result,'invalid-input'));
  assert.notDeepEqual(schemaErrors(schema,input),[]);
 }
 const mixed=sourceGraph();mixed.witnesses=[witness(),null];const result=compileModuleEvidenceGraph(mixed);
 assert.equal(result.state,'blocked');assert.ok(has(result,'invalid-input'));
 assert.ok(!has(result,'identity-witness-unverified'));
});

test('duplicate root witnesses are rejected as ambiguous without verifying the first',()=>{
 const input=sourceGraph();input.witnesses=[witness(),witness()];
 const result=compileModuleEvidenceGraph(input);
 assert.equal(result.state,'blocked');assert.ok(has(result,'conflicting-snapshot-witnesses'));
 assert.ok(!has(result,'identity-witness-unverified'));
});

test('schema and compiler agree on whitespace, empty graph scope, and blocker vocabulary',async()=>{
 const schema=JSON.parse(await readFile(new URL('../../../knowledge/schemas/module-evidence-graph-v1.schema.json',import.meta.url),'utf8'));
 for(const code of MODULE_GRAPH_BLOCKER_CODES) assert.deepEqual(schemaErrors(schema.$defs.blocker,{code,path:'/',detail:'x'}),[]);
 const empty=coverage({schema_version:1,kind:MODULE_EVIDENCE_GRAPH_KIND,source_snapshot:structuredClone(snapshot),nodes:[],edges:[],witnesses:[witness()]});
 assert.deepEqual(schemaErrors(schema,empty),[]);assert.equal(compileModuleEvidenceGraph(empty).state,'candidate');
 assert.match(schema.description,/low-level graph contract.*cannot admit A1/i);
 assert.ok(compileModuleEvidenceGraph(empty).limits.some(limit=>/cannot admit A1 evidence/.test(limit)));
 const whitespace=sourceGraph();whitespace.nodes[0].identity={ref:'\u00a0U1'};
 assert.notDeepEqual(schemaErrors(schema,whitespace),[]);assert.equal(compileModuleEvidenceGraph(whitespace).state,'blocked');
});

test('invalid coverage counts are sanitized to schema-valid values while blocking compilation',async()=>{
 const schema=JSON.parse(await readFile(new URL('../../../knowledge/schemas/module-evidence-graph-v1.schema.json',import.meta.url),'utf8'));
 for(const mutate of [
  c=>delete c.expected_node_count,
  c=>{c.observed_node_count=-1;},
  c=>{c.expected_edge_count=Number.MAX_SAFE_INTEGER+1;},
  c=>delete c.observed_edge_count,
 ]){
  const input=sourceGraph();mutate(input.coverage);const result=compileModuleEvidenceGraph(input);
  assert.ok(has(result,'coverage-incomplete'));assert.equal(result.state,'blocked');
  assert.deepEqual(schemaErrors(schema,result),[]);
  for(const key of ['expected_node_count','observed_node_count','expected_edge_count','observed_edge_count'])assert.ok(Number.isSafeInteger(result.coverage[key])&&result.coverage[key]>=0);
 }
});
test('artifact paths reject terminal dot segments in both schema and compiler',async()=>{
 const schema=JSON.parse(await readFile(new URL('../../../knowledge/schemas/module-evidence-graph-v1.schema.json',import.meta.url),'utf8'));
 for(const artifactPath of ['design/.','design/..']){
  const input=sourceGraph();input.nodes[0].locator.artifact_path=artifactPath;
  assert.notDeepEqual(schemaErrors(schema,input),[]);
  assert.equal(compileModuleEvidenceGraph(input).state,'blocked');
 }
});

test('resolved graph requires every graph and witness locator to resolve against exact snapshot bytes',async()=>{
 const {compileResolvedModuleEvidenceGraph}=await import('../build/module-evidence-graph.js');
 const {createHash}=await import('node:crypto');
 const source=Buffer.from(JSON.stringify({components:{U1:{ref:'U1',pins:{'1':'VIN'}},U2:{ref:'U2'}},nets:[{name:'VIN'}],ports:[{name:'VIN_IN'}],attestations:{snapshot:{id:'snap:one'}}}));
 const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const entry={path:'design/project.json',bytes:source.length,sha256:sha(source)};
 const inventory={snapshot:structuredClone(snapshot),coverage:'complete',entries:[entry],inventory_sha256:sha(Buffer.from(JSON.stringify([entry])))};
 const input=sourceGraph();
 for(const node of input.nodes) node.locator.artifact_sha256=entry.sha256;
 input.witnesses[0].locator.artifact_sha256=entry.sha256;
 const ok=compileResolvedModuleEvidenceGraph(input,inventory,new Map([[entry.path,source]]));
 assert.equal(ok.state,'candidate');assert.equal(ok.locator_resolutions.length,input.nodes.length+input.witnesses.length);
 assert.ok(ok.locator_resolutions.every(row=>row.resolution.state==='resolved'));
 assert.ok(ok.limits.some(limit=>/cannot admit M4\.1-A1/.test(limit)));
 const missing=compileResolvedModuleEvidenceGraph(input,inventory,new Map());
 assert.equal(missing.state,'blocked');assert.ok(missing.blockers.some(row=>row.code==='locator-artifact-bytes-absent'));
});
test('edge locator resolution failure blocks the whole resolved graph',async()=>{
 const {compileResolvedModuleEvidenceGraph}=await import('../build/module-evidence-graph.js');
 const {createHash}=await import('node:crypto');
 const source=Buffer.from(JSON.stringify({components:{U1:{ref:'U1',pins:{'1':'VIN'}},U2:{ref:'U2'}},nets:[{name:'VIN'}],ports:[{name:'VIN_IN'}],attestations:{snapshot:{id:'snap:one'}}}));
 const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const entry={path:'design/project.json',bytes:source.length,sha256:sha(source)};
 const inventory={snapshot:structuredClone(snapshot),coverage:'complete',entries:[entry],inventory_sha256:sha(Buffer.from(JSON.stringify([entry])))};
 const input=linkGraph();
 for(const node of input.nodes) node.locator.artifact_sha256=entry.sha256;
 input.edges.forEach(edge=>edge.locator.artifact_sha256=entry.sha256);
 input.witnesses[0].locator.artifact_sha256=entry.sha256;
 input.edges[0].locator.artifact_path='design/missing-edge.json';
 const result=compileResolvedModuleEvidenceGraph(input,inventory,new Map([[entry.path,source]]));
 assert.equal(result.state,'blocked');
 assert.ok(result.blockers.some(row=>row.path==='/edges/0/locator'&&row.code==='locator-locator-path-absent'));
 assert.ok(result.locator_resolutions.some(row=>row.path==='/edges/0/locator'&&row.resolution.state==='blocked'));
});

test('node witness locator resolution failure blocks the whole resolved graph',async()=>{
 const {compileResolvedModuleEvidenceGraph}=await import('../build/module-evidence-graph.js');
 const {createHash}=await import('node:crypto');
 const source=Buffer.from(JSON.stringify({components:{U1:{ref:'U1',pins:{'1':'VIN'}},U2:{ref:'U2'}},nets:[{name:'VIN'}],ports:[{name:'VIN_IN'}],attestations:{snapshot:{id:'snap:one'}}}));
 const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const entry={path:'design/project.json',bytes:source.length,sha256:sha(source)};
 const inventory={snapshot:structuredClone(snapshot),coverage:'complete',entries:[entry],inventory_sha256:sha(Buffer.from(JSON.stringify([entry])))};
 const input=sourceGraph();
 for(const node of input.nodes) node.locator.artifact_sha256=entry.sha256;
 input.witnesses[0].locator.artifact_sha256=entry.sha256;
 input.nodes[0].state='reviewed';input.nodes[0].witness=witness('review');
 input.nodes[0].witness.locator.artifact_sha256=entry.sha256;
 input.nodes[0].witness.locator.artifact_path='design/missing-node-witness.json';
 const result=compileResolvedModuleEvidenceGraph(input,inventory,new Map([[entry.path,source]]));
 assert.equal(result.state,'blocked');
 assert.ok(result.blockers.some(row=>row.path==='/nodes/0/witness/locator'&&row.code==='locator-locator-path-absent'));
 assert.ok(result.locator_resolutions.some(row=>row.path==='/nodes/0/witness/locator'&&row.resolution.state==='blocked'));
});

test('edge witness locator resolution failure blocks the whole resolved graph',async()=>{
 const {compileResolvedModuleEvidenceGraph}=await import('../build/module-evidence-graph.js');
 const {createHash}=await import('node:crypto');
 const source=Buffer.from(JSON.stringify({components:{U1:{ref:'U1',pins:{'1':'VIN'}},U2:{ref:'U2'}},nets:[{name:'VIN'}],ports:[{name:'VIN_IN'}],attestations:{snapshot:{id:'snap:one'}}}));
 const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const entry={path:'design/project.json',bytes:source.length,sha256:sha(source)};
 const inventory={snapshot:structuredClone(snapshot),coverage:'complete',entries:[entry],inventory_sha256:sha(Buffer.from(JSON.stringify([entry])))};
 const input=linkGraph();
 for(const node of input.nodes) node.locator.artifact_sha256=entry.sha256;
 input.edges.forEach(edge=>edge.locator.artifact_sha256=entry.sha256);
 input.witnesses[0].locator.artifact_sha256=entry.sha256;
 input.edges[0].state='reviewed';input.edges[0].witness=witness('review');
 input.edges[0].witness.locator.artifact_sha256=entry.sha256;
 input.edges[0].witness.locator.artifact_path='design/missing-edge-witness.json';
 const result=compileResolvedModuleEvidenceGraph(input,inventory,new Map([[entry.path,source]]));
 assert.equal(result.state,'blocked');
 assert.ok(result.blockers.some(row=>row.path==='/edges/0/witness/locator'&&row.code==='locator-locator-path-absent'));
 assert.ok(result.locator_resolutions.some(row=>row.path==='/edges/0/witness/locator'&&row.resolution.state==='blocked'));
});
