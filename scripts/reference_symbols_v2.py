"""Scale-normalized frame observations with explicit circuit-shape screening."""
from __future__ import annotations
from copy import deepcopy
from pathlib import Path
from statistics import median
import argparse
import json
import re

import evidence_base as eb
import kb
import library_page_store as common
import reference_symbols as v1
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROLE='reference-symbols-v2'


def discover(strokes,items):
    # Local OCR height supplies a scale estimate, not a physical dimension.
    require(len(strokes)<=2048 and len(items)<=512,'Symbol observation budget exceeded')
    require(len(eb.encode(dict(strokes=strokes,items=items)))<=2*1024*1024,'Symbol input byte budget exceeded')
    heights=[i['bbox'][3]-i['bbox'][1] for i in items]
    require(all(h>0 for h in heights),'Positive OCR height required')
    height=median(heights) if heights else None
    factor=8/height if height is not None else 1
    lines=deepcopy(strokes);labels=deepcopy(items)
    for objects,key in [(lines,'pdf_bbox'),(labels,'bbox')]:
        for obj in objects:obj[key]=[n*factor for n in obj[key]]
    result=v1.discover(lines,labels)
    original={i['id']:i for i in items}
    for frame in result['frames']:
        frame['frame_bbox']=[v/factor for v in frame['frame_bbox']]
        frame['label_items']=[deepcopy(original[i['id']]) for i in frame['label_items']]
        for lead in frame['lead_observations']:
            lead['boundary_point']=[v/factor for v in lead['boundary_point']]
            lead['number_items']=[deepcopy(original[i['id']]) for i in lead['number_items']]
        reasons=[]
        # Compact token is a syntactic shape, not a device catalogue identity.
        if len(frame['label_items'])!=1:reasons.append('multiple-label-items')
        elif not re.fullmatch(r'(?=[A-Za-z0-9_.+/-]*[A-Za-z])(?=[A-Za-z0-9_.+/-]*[0-9])[A-Za-z0-9][A-Za-z0-9_.+/-]{1,63}',frame['label_items'][0]['text']):
            reasons.append('label-not-compact-alphanumeric-token')
        leads=frame['lead_observations']
        if len(leads)<2:reasons.append('insufficient-boundary-leads')
        if len({l['side'] for l in leads})<2:reasons.append('single-side-boundary-leads')
        numbered=[l for l in leads if l['number_state']=='unique-geometric-candidate']
        if len(numbered)<2:reasons.append('insufficient-unique-number-observations')
        if any(l['number_state']!='unique-geometric-candidate' for l in leads):reasons.append('unresolved-lead-number')
        frame.update(screen_state='withheld' if reasons else 'circuit-shape-candidate',screen_reasons=reasons)
    result.update(method='ocr-normalized-frame-leads-v2',normalization=dict(
        method='median-selected-ocr-height-to-eight-points',median_height_pdf_points=height,factor=factor),
        candidate_frame_ids=[f['id'] for f in result['frames'] if f['screen_state']=='circuit-shape-candidate'])
    result['limitations']+=['Screening is heuristic; retained withheld frames may be real circuits.',
        'Page OCR text-height median may mix body text and figure scales; no image-type classifier or MPN verification.']
    return result


def build(root,stroke_id,ocr_id):
    root=d_path(root)
    with eb.verification_scope(root):
        # Reuse all existing source, OCR, licence and evaluation checks.
        prior=v1.build(root,stroke_id,ocr_id)
        observations=v1.raster.resolve(root,stroke_id)
        items=[i for i in prior['selected_items'] if i['id'] not in prior['clipped_item_ids']]
        result=discover(observations['strokes'],items)
        for key in ['schema_version','stroke_record_id','ocr_record_id','source_record_id','source_sha256',
                    'page','bbox','selected_items','clipped_item_ids','region_state']:
            result[key]=deepcopy(prior[key])
        result['kind']=ROLE
        result['implementation']=dict(provider_sha256=kb.file_digest(Path(__file__)),
            source_consumer=deepcopy(prior['implementation']))
        require(len(eb.encode(result))<=4*1024*1024,'Symbol report budget exceeded')
        return result


def derive(root,stroke_id,ocr_id):
    root=d_path(root);eb.require_write_scope(root)
    result=build(root,stroke_id,ocr_id)
    rid=eb.save_artifact(root,result,'derived://reference-symbols-v2/'+eb.identity(result),'pipeline-run',stroke_id,
        metadata={'role':ROLE,'dependency_record_ids':[ocr_id]})
    return dict(record_id=rid,indexes='rebuild-required',design_use='not-authorized')


def resolve(root,rid):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],True)
        record,path=eb.load_record(root,rid)
        require(record['kind']=='pipeline-run' and record.get('metadata',{}).get('role')==ROLE,'Symbol v2 role required')
        value=common.parse_json(limited_bytes(path,4*1024*1024),4*1024*1024)
        require(record['derived_from']==value['stroke_record_id'] and record.get('metadata',{}).get('dependency_record_ids')==[value['ocr_record_id']],
                'Symbol dependency mismatch')
        parent,_=eb.load_record(root,value['stroke_record_id'])
        require(parent['license']==record['license'],'Symbol license mismatch')
        expected=build(root,value['stroke_record_id'],value['ocr_record_id'])
        require(eb.encode(value)==eb.encode(expected),'Symbol v2 replay differs')
        return value


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',type=Path,required=True)
    sub=p.add_subparsers(dest='command',required=True)
    d=sub.add_parser('derive');d.add_argument('--strokes',required=True);d.add_argument('--ocr',required=True)
    r=sub.add_parser('resolve');r.add_argument('--record',required=True);r.add_argument('--out',type=Path,required=True)
    args=p.parse_args()
    if args.command=='derive':print(json.dumps(derive(args.root,args.strokes,args.ocr)))
    else:
        out=d_path(args.out);require(not out.is_relative_to(d_path(args.root)),'Output outside authority required')
        result=resolve(args.root,args.record)
        with out.open('xb') as f:f.write(eb.encode(result))
        print(json.dumps(dict(state='resolved-candidate',out=str(out))))


if __name__=='__main__':main()
