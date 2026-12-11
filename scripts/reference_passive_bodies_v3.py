"""OCR-guided zigzag body candidates and counterfactual pixel-path inspection.

This limited detector accepts no part catalogue, expected pin/net or answer box.
Body masks are hypotheses, never approved electrical component boundaries.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import re
import tempfile

import numpy as np
import pymupdf

import evidence_base as eb
import kb
import library_page_store as common
import reference_raster_paths as paths
import reference_strokes as raster
import reference_symbols_v2 as symbols
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROLE='reference-passive-bodies-v3'
SCHEMA=Path(__file__).resolve().parents[1]/'knowledge/schemas/reference-passive-bodies-v3.schema.json'
MAX_OPERATIONS=2_000_000
MAX_LABELS=32
MAX_CANDIDATES=32
MAX_REPORT=8*1024*1024
MAX_TRIAL_PIXELS=32*1024*1024


def _scan(gray, label_box, height, operation_budget):
    """Scan in vertical coordinates using the ORIGINAL OCR text height.

    Transposition changes the scan axes, not the text scale or search radius.
    The caller shares one operation budget across orientations and labels.
    """
    h,w=gray.shape
    a,b,c,d=label_box
    ya=max(0,int(b-height*2));yb=min(h,int(d+height*2))
    xa=max(0,int(a-height*2));xb=min(w,int(c+height*2))
    operations=0
    rows=[]
    for row in gray[ya:yb,xa:xb]:
        edges=np.diff(np.pad((row<raster.THRESHOLD).astype(np.int8),(1,1)))
        rows.append([(float(x+y-1)/2+xa,int(x)+xa,int(y)+xa)
            for x,y in zip(np.flatnonzero(edges==1),np.flatnonzero(edges==-1))
            if 0<x<y<xb-xa and y-x<=7])
    proposals=[]
    for x in range(xa,xb):
        track=[]
        for runs in rows:
            operations+=len(runs)+1
            require(operations<=operation_budget,'Passive scan operation budget exceeded')
            near=[r for r in runs if abs(r[0]-x)<=4]
            near.sort(key=lambda r:abs(r[0]-x))
            track.append(near[0] if near and (len(near)==1 or
                abs(near[0][0]-x)<abs(near[1][0]-x)) else None)
        for start in range(6,len(track)-14):
            pre=[r for r in track[start-6:start] if r is not None]
            if len(pre)<3:continue
            baseline=sum(r[0] for r in pre)/len(pre)
            if max(r[0] for r in pre)-min(r[0] for r in pre)>.6:continue
            for end in range(start+8,min(start+32,len(track)-6)):
                operations+=1
                require(operations<=operation_budget,'Passive scan operation budget exceeded')
                post=[r for r in track[end:end+6] if r is not None]
                raw_body=track[start:end];body=[r for r in raw_body if r is not None]
                if len(post)<3 or len(body)<.8*len(raw_body):continue
                if max(abs(r[0]-baseline) for r in post)>.6:continue
                values=[r[0]-baseline for r in body]
                if min(values)>-1.5 or max(values)<1.5:continue
                dif=[body[i+1][0]-body[i][0] for i in range(len(body)-1)]
                signs=[1 if v>0 else -1 for v in dif if abs(v)>=.5]
                turns=sum(signs[i]!=signs[i-1] for i in range(1,len(signs)))
                if turns<3:continue
                moving=[k for k,r in enumerate(raw_body) if r is not None and abs(r[0]-baseline)>=.75]
                first=max(0,min(moving)-1);last=min(len(raw_body),max(moving)+2)
                trimmed=[r for r in raw_body[first:last] if r is not None]
                box=[min(r[1] for r in trimmed),start+first+ya,max(r[2] for r in trimmed),start+last+ya]
                proposals.append(dict(bbox_pixel=box,baseline_pixel=baseline,
                    direction_changes=turns,missing_body_rows=len(raw_body)-len(body),
                    sampled_body_rows=len(raw_body)))
                break
    # Consolidate scan hypotheses on the same axis and overlapping rows.
    # This is not nonmaximum suppression by semantic confidence.
    selected=[]
    for p in sorted(proposals,key=lambda p:(p['missing_body_rows'],-p['direction_changes'],p['bbox_pixel'],p['baseline_pixel'])):
        if any(abs(p['baseline_pixel']-q['baseline_pixel'])<2 and
               max(p['bbox_pixel'][1],q['bbox_pixel'][1])<min(p['bbox_pixel'][3],q['bbox_pixel'][3]) for q in selected):
            continue
        selected.append(p)
    return sorted(selected,key=lambda p:(p['bbox_pixel'],p['baseline_pixel'])),operations


def discover(gray,origin,scale,items):
    """OCR-relative axis-aligned zigzag hypotheses, never electrical parts."""
    require(isinstance(gray,np.ndarray) and gray.dtype==np.uint8 and gray.ndim==2,
            '8-bit grayscale image required')
    h,w=gray.shape
    require(w>0 and h>0 and w*h<=raster.MAX_PIXELS,'Passive pixel budget exceeded')
    ox,oy=paths.xy(origin)
    require(type(ox) is int and type(oy) is int and scale==raster.SCALE,'Fixed render coordinates required')
    require(len(items)<=512,'OCR item budget exceeded')
    require(len({i['id'] for i in items})==len(items),'Duplicate OCR identity')
    labels=[i for i in items if re.fullmatch(r'R[A-Za-z]*[0-9]+',i['text'])]
    require(len(labels)<=MAX_LABELS,'Passive label budget exceeded')
    operations=0;out=[];all_candidates=[]
    for item in sorted(labels,key=lambda i:i['id']):
        a,b,c,d=paths.bbox(item['bbox'])
        a,b,c,d=a*scale-ox,b*scale-oy,c*scale-ox,d*scale-oy
        require(0<=a<c<=w and 0<=b<d<=h,'OCR label outside render')
        height=d-b
        if not 10<=height<=24:
            out.append(dict(label=paths.label(item),state='unsupported-text-scale',candidate_ids=[]))
            continue
        ids=[]
        for orientation,image,box in [('vertical',gray,(a,b,c,d)),('horizontal',gray.T,(b,a,d,c))]:
            proposals,used=_scan(image,box,height,MAX_OPERATIONS-operations)
            operations+=used
            for proposal in proposals:
                require(len(all_candidates)<MAX_CANDIDATES,'Passive body candidate budget exceeded')
                cid='body'+str(len(all_candidates));ids.append(cid)
                x0,y0,x1,y1=proposal['bbox_pixel'];center=proposal['baseline_pixel']
                if orientation=='vertical':
                    pixel_box=[x0,y0,x1,y1];ports=[[center,y0],[center,y1]]
                else:
                    pixel_box=[y0,x0,y1,x1];ports=[[y0,center],[y1,center]]
                px0,py0,px1,py1=pixel_box
                ix0,iy0,ix1,iy1=max(px0,a),max(py0,b),min(px1,c),min(py1,d)
                overlap=[ix0,iy0,ix1,iy1] if ix0<ix1 and iy0<iy1 else None
                area=(ix1-ix0)*(iy1-iy0) if overlap else 0
                relation='overlapping' if overlap else 'disjoint'
                all_candidates.append(dict(id=cid,label_item_id=item['id'],orientation=orientation,
                    bbox_pdf=[(px0+ox)/scale,(py0+oy)/scale,(px1+ox)/scale,(py1+oy)/scale],
                    bbox_pixel=pixel_box,baseline_pixel=center,text_height_pixel=height,
                    label_geometry_relation=relation,label_overlap_bbox_pixel=overlap,
                    label_overlap_area_pixel2=area,
                    port_observations=[[(x+ox)/scale,(y+oy)/scale] for x,y in ports],
                    direction_changes=proposal['direction_changes'],
                    missing_scanlines=proposal['missing_body_rows'],sampled_scanlines=proposal['sampled_body_rows'],
                    electrical_identity='unknown',design_use='not-authorized'))
        out.append(dict(label=paths.label(item),state='candidate-found' if ids else 'no-supported-body-found',candidate_ids=ids))
    return dict(label_observations=out,body_candidates=all_candidates,scan_operations=operations)


def masked_observation(gray,origin,scale,symbol,candidate):
    """Consume a single body hypothesis; report pixel continuity consequences."""
    paths.bbox(candidate['bbox_pdf'])
    require(len(candidate['port_observations'])==2,'Two passive port observations required')
    extra=dict(id='hypothesis:'+candidate['id'],frame_bbox=deepcopy(candidate['bbox_pdf']),
        screen_state='withheld',screen_reasons=['unverified-passive-body-hypothesis'],
        label_items=[],lead_observations=[])
    # These ports have no electrical pin number and remain unknown observations.
    require(candidate['orientation'] in ('vertical','horizontal'),'Unsupported body orientation')
    sides=('top','bottom') if candidate['orientation']=='vertical' else ('left','right')
    for side,point in zip(sides,candidate['port_observations']):
        extra['lead_observations'].append(dict(stroke_id=candidate['id']+':'+side,side=side,
            boundary_point=point,number_state='unknown',number_items=[]))
    working=deepcopy(symbol)
    require(extra['id'] not in {f['id'] for f in working['frames']},'Hypothesis frame identity collision')
    working['frames'].append(extra)
    return paths.observe_array(gray,origin,scale,working)


def build(root,stroke_id,ocr_id,*,_locked=False):
    root=d_path(root)
    with eb.verification_scope(root,_locked=_locked):
        common.dependencies(root,[stroke_id,ocr_id],True)
        stroke=raster.resolve(root,stroke_id);symbol=symbols.build(root,stroke_id,ocr_id)
        source,pdf=eb.load_record(root,stroke['source_record_id'])
        with pymupdf.open(stream=limited_bytes(pdf,16*1024*1024),filetype='pdf') as doc:
            pix=doc[stroke['page']-1].get_pixmap(matrix=pymupdf.Matrix(raster.SCALE,raster.SCALE),
                clip=pymupdf.Rect(stroke['bbox']),colorspace=pymupdf.csGRAY,alpha=False)
            require(hashlib.sha256(pix.samples).hexdigest()==stroke['render']['samples_sha256'],
                    'Passive source render differs')
            gray=np.frombuffer(pix.samples,np.uint8).reshape(pix.height,pix.width)
            origin=[pix.x,pix.y];scale=raster.SCALE
            observation=discover(gray,origin,scale,[i for i in symbol['selected_items'] if i['id'] not in symbol['clipped_item_ids']])
            baseline=paths.observe_array(gray,origin,scale,symbol)
            trials=[]
            require(len(observation['body_candidates'])*gray.size<=MAX_TRIAL_PIXELS,
                    'Passive mask trial pixel budget exceeded')
            for candidate in observation['body_candidates']:
                trial=masked_observation(gray,origin,scale,symbol,candidate)
                trials.append(dict(candidate_id=candidate['id'],pixel_observation=trial,
                    electrical_connection='unknown'))
                require(len(eb.encode(trials))<=MAX_REPORT,'Passive trial report byte budget exceeded')
        value=dict(schema_version=1,kind=ROLE,assessment='candidate-unreviewed',design_use='not-authorized',
            topology='not-extracted',source_record_id=source['record_id'],source_sha256=source['sha256'],
            stroke_record_id=stroke_id,ocr_record_id=ocr_id,page=stroke['page'],bbox_pdf=stroke['bbox'],
            implementation=dict(provider_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
                pixel_path_provider_sha256=kb.file_digest(Path(paths.__file__))),
            **observation,baseline_pixel_observation=baseline,mask_trials=trials,
            limits=['Only OCR R-prefixed designators and axis-aligned zigzag shapes at supported original text height are screened.',
                'Rectangular, oblique, unlabeled and missed components are unsupported; false candidates remain possible.',
                'Fixed scan thresholds are development heuristics, not learned confidence or electrical validation.',
                'OCR label overlap is retained as a conflict observation, never semantic identity or rejection proof.',
                'Each body mask is a counterfactual hypothesis, not an accepted component boundary.',
                'Pixel membership can still pass through other components; no pin-net or EDA generation is authorized.'])
        eb.configuration_validator(SCHEMA).validate(value)
        require(len(eb.encode(value))<=MAX_REPORT,'Passive report byte budget exceeded')
        return value


def derive(root,stroke_id,ocr_id):
    root=d_path(root);eb.require_write_scope(root)
    with kb.store_lock(root):
        value=build(root,stroke_id,ocr_id,_locked=True);parent,_=eb.load_record(root,stroke_id)
        scratch=Path(__file__).resolve().parents[1]/'.runtime'/'temporary';scratch.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as tmp:
            p=Path(tmp)/'passive-bodies.json';p.write_bytes(eb.encode(value))
            rid=kb._add(root,p,'derived://'+ROLE+'/'+eb.identity(value),kind='pipeline-run',derived_from=stroke_id,
                license=parent['license'],metadata={'role':ROLE,'dependency_record_ids':[ocr_id]})
    return dict(record_id=rid,body_candidates=len(value['body_candidates']),indexes='rebuild-required',design_use='not-authorized')


def resolve(root,rid):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],True);record,p=eb.load_record(root,rid)
        value=common.parse_json(limited_bytes(p,MAX_REPORT),MAX_REPORT)
        require(record['kind']=='pipeline-run' and record.get('metadata')==dict(role=ROLE,dependency_record_ids=[value['ocr_record_id']])
                and record['derived_from']==value['stroke_record_id'],'Passive dependency mismatch')
        parent,_=eb.load_record(root,value['stroke_record_id'])
        require(record['license']==parent['license'],'Passive license mismatch')
        expected=build(root,value['stroke_record_id'],value['ocr_record_id'])
        require(eb.encode(value)==eb.encode(expected),'Passive replay differs')
        return expected


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',type=Path,required=True)
    sub=p.add_subparsers(dest='command',required=True);d=sub.add_parser('derive')
    d.add_argument('--strokes',required=True);d.add_argument('--ocr',required=True)
    r=sub.add_parser('resolve');r.add_argument('--record',required=True);r.add_argument('--out',type=Path,required=True)
    a=p.parse_args()
    if a.command=='derive':print(json.dumps(derive(a.root,a.strokes,a.ocr)))
    else:
        out=d_path(a.out);require(not out.is_relative_to(d_path(a.root)),'Output outside authority required')
        v=resolve(a.root,a.record)
        with out.open('xb') as stream:stream.write(eb.encode(v))
        print(json.dumps(dict(state='resolved-candidate',out=str(out))))


if __name__=='__main__':main()
