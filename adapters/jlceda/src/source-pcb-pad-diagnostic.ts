import type {DiagnosticPcbFile} from './project-inventory.js';
import {describeBindings} from './source-correspondence.js';
import {observeProjectDiagnosticPcb} from './source-project.js';
import {observeDiagnosticPcbSource} from './source-snapshot.js';

/** Report file-local declarations. This result cannot be used as a project binding. */
export function diagnosePcbPadDeclarations(manifest:string, files:ReadonlyMap<string,Buffer>, pcb:DiagnosticPcbFile) {
  const project=observeProjectDiagnosticPcb(manifest,files,pcb);
  const {path,uuid,board,title}=project.diagnostic_pcb;
  const observation=observeDiagnosticPcbSource(files.get(path)!,{uuid,board,title,parent:'',sha256:pcb.sha256});
  const {components}=describeBindings([{path,doc_type:'PCB',uuid,board,parent:null,observation}]);
  const states:Record<string,number>={
    'exact-template-reference':0,
    'unknown-footprint':0,
    'local-pad-not-found':0,
    'unknown-pad-number':0,
    'pad-number-conflict':0,
  };
  let named=0, empty=0;
  const sources=components.map(component=>({
    instance:component.source,
    designator:component.identifiers.designator,
    footprint:component.footprint,
    declarations:component.pad_net_declarations.map(({data:_data,...declaration})=>{
      states[declaration.state]=(states[declaration.state]??0)+1;
      if(declaration.assignment==='named-declaration') named++;
      else empty++;
      return declaration;
    }),
  }));
  return {
    schema_version:1,
    kind:'jlceda-pcb-pad-declarations-diagnostic',
    manifest:{path:project.manifest_path,sha256:project.inventory.find(file=>file.path===project.manifest_path)!.sha256},
    pcb:{path,uuid,board,title,source:observation.source,head_line:project.diagnostic_pcb.head_line,meta_line:project.diagnostic_pcb.meta_line},
    instances:sources,
    summary:{files:project.summary.files,records:observation.summary.records,components:sources.length,
      declarations:named+empty,named,empty,states,scope:'file-local-declarations'},
    limits:['Exact references locate template pads, not transformed instance geometry or physical pin mapping.',
      'Empty declarations do not establish NC. No host, ENET, revision, design-wide or migration verification.'],
  };
}
