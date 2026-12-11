"""Discover numbered-label groups from a complete archived OCR page.

Geometry heuristic only: no package, figure type or circuit connectivity claim.
The target ENET is deliberately unavailable to region selection.
"""
from __future__ import annotations
from copy import deepcopy
from pathlib import Path
import re
import evidence_base as eb
import enet_module_store as em
import kb
import library_page_store as common
import ocr_candidates as ocr
import ocr_pin_labels as labels
import ocr_pin_pairing as pairing
from verify_jlceda_probe import require

ALGORITHM='numbered-label-connected-groups-v1'
MAX_LABELS=512
PACKAGE_PATTERN=r'(?:VFDFPN|VFQFPN|TSSOP|VSSOP|SSOP|HSOP|MSOP|SOIC|LQFP|WSON|VSON|QFN|DFN|SOT|SOP|BGA|QFP|DIP|SON|SC|TO)(?:-?[0-9]{1,4})?'
PACKAGE_TOKEN=re.compile(PACKAGE_PATTERN)
PACKAGE_MENTION=re.compile(r'(?<![A-Z0-9-])('+PACKAGE_PATTERN+r')(?![A-Z0-9-])')


def caption_context(items,clusters):
    """Candidate-only links to nearby literal supported package caption lines."""
    captions=[]
    for item in items:
        if len(item['text'])>160:continue
        mentions=list(PACKAGE_MENTION.finditer(item['text']))
        # Multi-package prose is ambiguous; it is not a single package caption.
        if len(mentions)==1:captions.append(dict(deepcopy(item),package_token=mentions[0][1]))
    require(len(captions)<=MAX_LABELS,'Package caption budget exceeded')
    captions.sort(key=lambda i:(i['bbox'][1],i['bbox'][0],i['id']))
    associations=[]
    for index,cluster in enumerate(clusters):
        x0,y0,x1,y1=cluster['region']
        line_height=max(i['bbox'][3]-i['bbox'][1] for i in cluster['items'])
        nearby=[]
        for caption in captions:
            a,b,c,d=caption['bbox'];h=max(line_height,d-b)
            if h>0 and d<=y0 and 0<=y0-d<=8*h and abs(a-x0)<=2*h:
                nearby.append(dict(caption_item_id=caption['id'],token=caption['package_token'],distance=(y0-d)/h))
        nearby.sort(key=lambda c:(c['distance'],c['caption_item_id']))
        nearest=[c for c in nearby if abs(c['distance']-nearby[0]['distance'])<1e-9] if nearby else []
        chosen=deepcopy(nearest[0]) if len(nearest)==1 else None
        associations.append(dict(cluster_index=index,nearby=nearby,caption=chosen,
            state='geometric-caption-candidate' if chosen else 'ambiguous-caption' if nearest else 'no-caption-candidate'))
    used={}
    for link in associations:
        if link['caption']:used.setdefault(link['caption']['caption_item_id'],[]).append(link)
    for links in used.values():
        if len(links)>1:
            for link in links:link.update(caption=None,state='shared-caption-ambiguous')
    return dict(method='preceding-aligned-caption-v1',captions=captions,associations=associations,
        assessment='candidate-unreviewed',physical_applicability='not-proven')


def select_declared_package(found,component):
    """Select a source region using declared package only, never expected pin names."""
    result=deepcopy(found)
    declarations=[]
    for key in ('Supplier Footprint','Package'):
        if key in component['props']:
            value=component['props'][key]
            declarations.append(dict(field=key,value=deepcopy(value),component_id=component['id'],
                source_pointer=component['source_pointer']+'/props/'+key,
                state='literal-token' if isinstance(value,str) and PACKAGE_TOKEN.fullmatch(value) else 'unsupported-declaration'))
    tokens={d['value'] for d in declarations if d['state']=='literal-token'}
    state=('missing-package-declaration' if not declarations else
        'unsupported-package-declaration' if any(d['state']!='literal-token' for d in declarations) else
        'conflicting-package-declarations' if len(tokens)!=1 else 'package-not-found')
    matched=[]
    if declarations and len(tokens)==1 and all(d['state']=='literal-token' for d in declarations):
        for link in found['package_context']['associations']:
            if link['caption'] and link['caption']['token'] in tokens and found['clusters'][link['cluster_index']]['state']=='candidate-group':
                matched.append(link['cluster_index'])
        state='declared-package-candidate' if len(matched)==1 else 'ambiguous-package-groups' if matched else state
    result.update(selection_mode='declared-package',package_declarations=declarations,package_matched_groups=matched,
        selected_region=deepcopy(found['clusters'][matched[0]]['region']) if len(matched)==1 else None,state=state)
    result['limitations'].append('Declared supplier package and nearby OCR caption select a candidate only; neither is authenticated package applicability.')
    return result


def groups(items):
    """Scale/translation invariant grouping of supported numbered OCR lines."""
    numbered=[deepcopy(item) for item in items if labels.parse_numbered_label(item['text'])]
    require(len(numbered)<=MAX_LABELS,'Automatic numbered-label budget exceeded')
    numbered.sort(key=lambda item:(item['bbox'][1],item['bbox'][0],item['id']))
    parent=list(range(len(numbered)))
    def find(i):
        while parent[i]!=i:
            parent[i]=parent[parent[i]];i=parent[i]
        return i
    for i,a in enumerate(numbered):
        ax0,ay0,ax1,ay1=a['bbox']
        for j in range(i):
            bx0,by0,bx1,by1=numbered[j]['bbox']
            h=max(ay1-ay0,by1-by0)
            if h<=0:continue
            # Nearby aligned text lines, not assumed component/figure boundaries.
            if abs(ax0-bx0)<=2*h and abs((ay0+ay1-by0-by1)/2)<=4*h:
                parent[find(i)]=find(j)
    clusters={}
    for i,item in enumerate(numbered):clusters.setdefault(find(i),[]).append(item)
    result=[]
    for members in clusters.values():
        boxes=[item['bbox'] for item in members]
        region=[min(b[0] for b in boxes),min(b[1] for b in boxes),
                max(b[2] for b in boxes),max(b[3] for b in boxes)]
        result.append(dict(region=region,items=members,
            state='candidate-group' if len(members)>=2 else 'isolated-label'))
    return result


def build(root,ocr_record_id):
    root=em.d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[ocr_record_id],True)
        records=eb.verified_records(root);active_ids={r['record_id'] for r in eb.active_records(records)}
        record,path=eb.load_record(root,ocr_record_id)
        require(record['kind']=='ocr-candidates','OCR candidate record required')
        payload=common.parse_json(em.limited_bytes(path,labels.MAX_BYTES),labels.MAX_BYTES)
        require(len(payload.get('pages',[]))==1,'Single archived OCR page required')
        source,_=eb.load_record(root,payload['source']['record_id'])
        units=ocr.authoritative_units(root,record,source,active_ids)
        page=payload['pages'][0]
        common.dependencies(root,[source['record_id'],payload['structure']['record_id'],page['preview_record_id']],True)
        require(page['state'] in ('completed','empty'),'Completed or empty OCR page required')
        clusters=groups(page['items'])
        eligible=[c for c in clusters if c['state']=='candidate-group']
        # Isolated labels also block a unique selection: they could be another package.
        selected=clusters[0]['region'] if len(clusters)==len(eligible)==1 else None
        return dict(schema_version=1,kind='ocr-pin-region-discovery',algorithm=ALGORITHM,
            ocr_record_id=ocr_record_id,source_record_id=source['record_id'],
            structure_record_id=payload['structure']['record_id'],page=page['page'],
            preview_record_id=page['preview_record_id'],producer=deepcopy(payload['producer']),
            clusters=clusters,selected_region=selected,
            package_context=caption_context(page['items'],clusters),
            spatial_pin_pairs=pairing.discover(page['items']),
            state='unique-candidate' if selected is not None else 'ambiguous' if len(clusters)>1 else 'insufficient-labels',
            unparsed_item_ids=[item['id'] for item in page['items'] if not labels.parse_numbered_label(item['text'])],
            rebuilt_unit_count=len(units),assessment='candidate-unreviewed',
            physical_mapping='not-proven',design_use='not-authorized',
            implementation=dict(discovery=kb.file_digest(Path(__file__)),labels=kb.file_digest(Path(labels.__file__)),
                                pairing=kb.file_digest(Path(pairing.__file__))),
            limitations=['Only literal colon-separated numbered labels; tables and ordinary numbered text can be false positives.',
                'No figure classification, package applicability, wire topology, hidden pins or OCR correction.',
                'Groups are geometric text candidates; singletons and multiple groups prevent automatic selection.',
                'Spatial number/name candidates are mutual-nearest geometry only; whole-page text from tables and captions can be misleading.',
                'No target ENET, MPN or expected answers used to select a region.'])
