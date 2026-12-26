import {projectPagesWithExportGraph} from './scoped-multiunit-endpoints.js';
import type {observeProjectReadOnly} from './source-project.js';

type Project=ReturnType<typeof observeProjectReadOnly>;
type Component=ReturnType<typeof projectPagesWithExportGraph>['projections'][number]['components'][number];

/** Reverse lookup against all observed folder pages. A unique location is not proof of exporter scope. */
export function observeEnetPages(project:Project,raw:Buffer,projectId:string,activePage:string) {
  return observePageSelection(project,raw,projectId,activePage).census;
}

export function observePageSelection(project:Project,raw:Buffer,projectId:string,activePage:string,ids?:readonly string[]) {
  const witness=project.revision_witness;
  const bindings=project.bindings.filter(b=>b.doc_type==='SCH_PAGE');
  const active=bindings.find(b=>b.uuid===activePage);
  if(!active||new Set(bindings.map(b=>b.uuid)).size!==bindings.length||
    witness.project_uuid!==projectId||!witness.enet_binding)throw Error('Unbound project, ENET or active page');
  const {sheets,schematics}=project.manifest.profile as Record<string,Record<string,Record<string,unknown>>>;
  const sources=new Map(witness.inputs.filter(i=>i.kind==='source-binding').map(i=>[i.locator,i]));
  if(Object.keys(sheets!).length!==bindings.length||bindings.some(b=>{
    const sheet=sheets![b.uuid],parent=b.parent&&schematics![b.parent],source=sources.get(b.path);
    return !sheet||sheet.uuid!==b.uuid||sheet.schematic_uuid!==b.parent||!parent||parent.board!==b.board||
      b.path!=='sch/'+parent.name+'/'+sheet.title+'.esch2'||!source||
      source.sha256!==b.observation.source.sha256||source.bytes!==b.observation.source.bytes;
  }))throw Error('Incomplete or inconsistent source pages');
  const {graph,projections,sha256}=projectPagesWithExportGraph(bindings,raw,projectId,ids?{page:activePage,ids}:undefined);
  if(sha256!==witness.enet_binding.sha256)throw Error('ENET witness mismatch');

  const owners=new Map<string,Map<string,Component[]>>();
  const pages=projections.map(({source,components})=>{
    let withoutKey=0,withoutExport=0;
    for(const c of components){
      const keys=new Set(c.unique_id.claims.map(x=>x.value).filter((v):v is string=>typeof v==='string'&&!!v.trim()));
      if(!keys.size)withoutKey++;
      else if(!c.enet_component)withoutExport++;
      for(const key of keys){
        const byPage=owners.get(key)??new Map<string,Component[]>();
        const units=byPage.get(source.page_uuid)??[];
        units.push(c);
        byPage.set(source.page_uuid,units);
        owners.set(key,byPage);
      }
    }
    return {uuid:source.page_uuid,board:source.board_uuid,parent:source.schematic_uuid,path:source.path,
      sha256:source.sha256,primitives:components.length,without_key:withoutKey,without_export:withoutExport,exact_pins:0};
  });
  const byId=new Map(pages.map(p=>[p.uuid,p]));
  const counts={'active-page':0,'same-board':0,'other-board':0,'multiple-pages':0,'no-source-key':0,unresolved:0};
  const components=graph.components.map(entry=>{
    const matches=owners.get(entry.id);
    const candidates=[...matches??[]].flatMap(([page,units])=>units.map(c=>({page,source:c.source,
      identity_issues:c.identity_issues,pin_coverage:c.pin_coverage,footprint_state:c.footprint_state,
      footprint:c.footprint,device_footprint:c.device_footprint,
      conflicts:c.pins.filter(p=>p.state!=='matched-pin').map(p=>({source:p.source,state:p.state}))})));
    const page=matches?.size===1?byId.get(candidates[0]!.page):undefined;
    const units=page?matches!.get(page.uuid)!:[];
    const links=new Map<string,{component:Component['source'];pin:Component['pins'][number]['source']}>();
    const name_conflicts=entry.pins.filter(p=>p.props&&Object.hasOwn(p.props,'Pin Name')&&p.props['Pin Name']!==p.name)
      .map(p=>p.source_pointer);
    const footprint_conflict=candidates.some(c=>c.footprint_state==='conflict');
    const exact=!!page&&!name_conflicts.length&&units.every(c=>c.unique_id.value===entry.id&&c.identity_state==='matched-identity'&&
      c.pin_coverage==='exact'&&c.pins.every(p=>{
        const pointer=p.enet_pin?.pointer;
        if(p.state!=='matched-pin'||!pointer||links.has(pointer))return false;
        links.set(pointer,{component:c.source,pin:p.source});
        return true;
      }))&&links.size===entry.pins.length&&entry.pins.every(p=>links.has(p.source_pointer));
    const state=!matches?'no-source-key':matches.size>1?'multiple-pages':!exact?'unresolved':
      page.uuid===activePage?'active-page':page.board===active.board?'same-board':'other-board';
    counts[state]+=entry.pins.length;
    if(exact)page.exact_pins+=entry.pins.length;
    return {uid:entry.id,pointer:entry.source_pointer,state,page:exact?page.uuid:null,candidates,name_conflicts,
      export_footprint:entry.props.Footprint??null,footprint_conflict,
      rows:entry.pins.map(p=>({uid:entry.id,number:p.number,name:p.name,net:p.net,pointer:p.source_pointer,
        intentional_nc:'unknown',footprint_conflict,state,page:exact?page.uuid:null,source:exact?links.get(p.source_pointer)!:null}))};
  });
  const pins=components.flatMap(c=>c.rows);
  const exactPins=pages.reduce((sum,p)=>sum+p.exact_pins,0);
  if(pins.length!==graph.summary.pin_count||Object.values(counts).reduce((a,b)=>a+b,0)!==pins.length||
     exactPins!==counts['active-page']+counts['same-board']+counts['other-board'])throw Error('Page pin census mismatch');
  const census={schema_version:1,kind:'jlceda-enet-page-census',state:'candidate',scope:'one-export-against-folder-pages',
    active_page:activePage,active_board:active.board,export_source:projections[0]!.export_source,
    inventory:witness.inventory,manifest_sha256:witness.manifest.sha256,excluded_design_files:project.excluded_design_files,
    pages,components:components.map(({rows,...c})=>({...c,pin_count:rows.length})),pins,
    summary:{export_components:components.length,export_pins:pins.length,exact_pins:exactPins,
      footprint_conflict_components:components.filter(c=>c.footprint_conflict).length,
      footprint_conflict_pins:pins.filter(p=>p.footprint_conflict).length,
      located_with_footprint_conflict:pins.filter(p=>p.page&&p.footprint_conflict).length,
      empty_net_pins:graph.summary.unconnected_pin_count,by_state:counts},
    engineering_gate:'blocked',engineering_verified:false,producer_authenticated:false,revision_authority:'unknown',
    enet_page_scope:'unknown',design_wide_coverage:'unverified',electrical_verification:'not-run',atomic_snapshot:false};
  return {census,projection:projections.find(p=>p.source.page_uuid===activePage)!};
}
