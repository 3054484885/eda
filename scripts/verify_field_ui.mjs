// Scripted DOM consumer check, not a browser layout or visual acceptance test.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

class Element {
  constructor(tag){this.tag=tag;this.children=[];this.textContent='';this.style={};}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=[...nodes];}
  addEventListener(){}
}
const nodes=new Map();
const document={createElement:tag=>new Element(tag),getElementById:id=>{
  if(!nodes.has(id))nodes.set(id,new Element('div'));
  return nodes.get(id);
}};
let resolved;
const sandbox={document,URLSearchParams,fetch:async url=>({ok:true,json:async()=>url==='/api/status'
  ?{store:{records_checked:0},index:{units:0,corpus_id:'synthetic'}}:resolved})};
const script=path.join(path.dirname(fileURLToPath(import.meta.url)),'evidence_ui/app.js');
vm.createContext(sandbox);vm.runInContext(fs.readFileSync(script,'utf8'),sandbox);
const text=node=>node.textContent+' '+node.children.map(text).join(' ');
const all=node=>[node,...node.children.flatMap(all)];
const supports=[{role:'primary',page:1,quote:'minimum 0 V',preview_record_id:'synthetic-1'},
  {role:'condition',page:2,quote:'<script>untrusted source text</script>',preview_record_id:'synthetic-2'}];
resolved={evidence:{source_record_id:'synthetic',source_sha256:'synthetic',kind:'field',value_state:'known',
  identity_status:'unresolved',field:{assessment:'extracted'},text:'candidate 0 V'},supports};
await sandbox.show({chunk_id:'synthetic'});
const panel=document.getElementById('detail');
assert.equal(all(panel).filter(n=>n.tag==='h3').length,2);
assert.equal(all(panel).filter(n=>n.tag==='img').length,2);
assert.ok(text(panel).includes('unresolved'));
assert.ok(text(panel).includes('<script>untrusted source text</script>'));
assert.equal(all(panel).filter(n=>n.tag==='script').length,0);
resolved={evidence:{...resolved.evidence,value_state:'unknown'},supports:[]};
await sandbox.show({chunk_id:'synthetic'});
assert.equal(all(panel).filter(n=>n.tag==='img').length,0);
assert.ok(text(panel).includes('unknown'));
assert.ok(text(panel).includes('不代表 NC 或零'));
resolved={evidence:{source_record_id:'synthetic',source_sha256:'synthetic',kind:'field',value_state:'known',
  identity_status:'unresolved',field:{assessment:'extracted'},text:'candidate 999 V',
  semantic_check:{state:'contradicted',checks:[{reason:'exact-bound-cell-number'}]}},supports};
await sandbox.show({chunk_id:'synthetic-semantic'});
assert.ok(text(panel).includes('contradicted'));
assert.ok(text(panel).includes('不代表工程验证'));
assert.ok(text(panel).includes('exact-bound-cell-number'));
resolved={evidence:{source_record_id:'synthetic',source_sha256:'synthetic',kind:'table',text:'synthetic row group',
  table_evidence:{header_status:'unknown',continuation_candidates:[{state:'candidate'}],boundaries:['header-unresolved-whole-table']}},supports};
await sandbox.show({chunk_id:'synthetic-table'});
assert.equal(all(panel).filter(n=>n.tag==='img').length,2);
assert.ok(text(panel).includes('待确认'));
assert.ok(text(panel).includes('页上下文未分类'));
assert.ok(text(panel).includes('header-unresolved-whole-table'));
resolved.supports=[];
await sandbox.show({chunk_id:'synthetic-empty-table'});
assert.ok(text(panel).includes('需要原页核对'));
assert.equal(document.getElementById('error').textContent,'');
console.log(JSON.stringify({schema_version:1,node:process.version,scope:'Scripted DOM only; no visual/browser acceptance',
  supports_rendered:2,unknown_preserved:true,source_markup_remains_text:true,
  table_candidate_and_unknown_boundaries_rendered:true,semantic_diagnostics_rendered:true},null,2));
