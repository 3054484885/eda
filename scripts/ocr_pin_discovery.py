"""Discover numbered-label groups from a complete archived OCR page.

Geometry heuristic only: no package, figure type or circuit connectivity claim.
The target ENET is deliberately unavailable to region selection.
"""
from __future__ import annotations
from copy import deepcopy
from pathlib import Path
import evidence_base as eb
import enet_module_store as em
import kb
import library_page_store as common
import ocr_candidates as ocr
import ocr_pin_labels as labels
from verify_jlceda_probe import require

ALGORITHM='numbered-label-connected-groups-v1'
MAX_LABELS=512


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
            state='unique-candidate' if selected is not None else 'ambiguous' if len(clusters)>1 else 'insufficient-labels',
            unparsed_item_ids=[item['id'] for item in page['items'] if not labels.parse_numbered_label(item['text'])],
            rebuilt_unit_count=len(units),assessment='candidate-unreviewed',
            physical_mapping='not-proven',design_use='not-authorized',
            implementation=dict(discovery=kb.file_digest(Path(__file__)),labels=kb.file_digest(Path(labels.__file__))),
            limitations=['Only literal colon-separated numbered labels; tables and ordinary numbered text can be false positives.',
                'No figure classification, package applicability, wire topology, hidden pins or OCR correction.',
                'Groups are geometric text candidates; singletons and multiple groups prevent automatic selection.',
                'No target ENET, MPN or expected answers used to select a region.'])
