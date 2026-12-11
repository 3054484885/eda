"""Source-bound opposed-lead/plate candidates, not capacitor identities or nets."""
from __future__ import annotations

from copy import deepcopy
import argparse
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
import reference_strokes as raster
import reference_symbols_v2 as symbols
import reference_raster_paths as paths
import reference_passive_bodies_v3 as passive
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROLE='reference-capacitor-bodies-v1'
SCHEMA=Path(__file__).resolve().parents[1]/'knowledge/schemas/reference-capacitor-bodies-v1.schema.json'
MAX_OPERATIONS=200_000
MAX_CANDIDATES=32
MAX_REPORT=8*1024*1024
MAX_TRIAL_PIXELS=32*1024*1024


def discover(gray,origin,scale,strokes,items):
    """Geometric plate hypotheses near C designators in both orientations.

    No model answer, expected body box, capacitance, polarity or pin-net input.
    The source stroke detector's minimum run length remains a scale limitation.
    """
    require(isinstance(gray,np.ndarray) and gray.ndim==2 and gray.dtype==np.uint8,'8-bit grayscale image required')
    h,w=gray.shape
    require(0<w and 0<h and w*h<=raster.MAX_PIXELS,'Capacitor pixel budget exceeded')
    ox,oy=paths.xy(origin)
    require(type(ox) is int and type(oy) is int and scale==raster.SCALE,'Fixed render coordinates required')
    require(len(strokes)<=2048 and len(items)<=512,'Capacitor observation budget exceeded')
    require(len({i['id'] for i in items})==len(items),'Duplicate OCR identity')
    require(len({s['id'] for s in strokes})==len(strokes),'Duplicate stroke identity')
    labels=[i for i in items if re.fullmatch(r'C[A-Za-z]*[0-9]+[+-]?',i['text'])]
    require(len(labels)<=32,'Capacitor label budget exceeded')
    # Validate all referenced stroke geometry, including axes not used below.
    for s in strokes:
        require(s['axis'] in ('vertical','horizontal'),'Unsupported stroke axis')
        a,b,c,d=paths.bbox(s['pixel_bbox'])
        require(all(type(v) is int for v in s['pixel_bbox']) and 0<=a<c<=w and 0<=b<d<=h,'Stroke outside render')
    operations=0;candidates=[];observations=[]
    def spend(n=1):
        nonlocal operations
        operations+=n
        require(operations<=MAX_OPERATIONS,'Capacitor operation budget exceeded')
    for item in sorted(labels,key=lambda i:i['id']):
        a,b,c,d=paths.bbox(item['bbox'])
        a,b,c,d=a*scale-ox,b*scale-oy,c*scale-ox,d*scale-oy
        require(0<=a<c<=w and 0<=b<d<=h,'OCR label outside render')
        height=d-b;ids=[]
        if not 10<=height<=24:
            observations.append(dict(label=paths.label(item),state='unsupported-text-scale',candidate_ids=[]));continue
        for orientation,image in [('vertical',gray),('horizontal',gray.T)]:
            labelbox=(a,b,c,d) if orientation=='vertical' else (b,a,d,c)
            la,lb,lc,ld=labelbox
            selected=[]
            for line in sorted(strokes,key=lambda s:s['id']):
                spend()
                if line['axis']!=orientation:continue
                x0,y0,x1,y1=line['pixel_bbox']
                box=[x0,y0,x1,y1] if orientation=='vertical' else [y0,x0,y1,x1]
                x,y,z,t=box
                if z-x<=4 and t-y>=raster.MIN_RUN and abs((x+z-la-lc)/2)<=height*3 and abs((y+t-lb-ld)/2)<=height*4:
                    selected.append((line['id'],box))
            for first,u in selected:
                for second,v in selected:
                    spend()
                    x,y,z,t=u;vx,vy,vz,vt=v
                    if not 2<=vy-t<=14 or abs((x+z-vx-vz)/2)>2:continue
                    center=(x+z+vx+vz)/4
                    cx=int(round(center));radius=int(math.ceil(height*.7))
                    lo,hi=cx-radius,cx+radius+1
                    top,bottom=t-3,vy+4
                    if lo<0 or hi>image.shape[1] or top<0 or bottom>image.shape[0]:continue
                    patch=image[top:bottom,lo:hi]<raster.THRESHOLD
                    spend(patch.size)
                    # Both ends need a broad transverse plate, with a continuous
                    # row of blank pixels between plates near the lead axis.
                    broad=[];plate_spans={}
                    for k,row in enumerate(patch):
                        # Only a continuous transverse run near the lead axis
                        # can be a plate. Disconnected text on both sides must
                        # not supply the two halves of an invented plate.
                        edges=np.diff(np.pad(row.astype(np.int8),(1,1)))
                        for start,end in zip(np.flatnonzero(edges==1),np.flatnonzero(edges==-1)):
                            if start<=radius-3 and end>=radius+4 and end-start>=9:
                                broad.append(k+top);plate_spans[k+top]=(lo+int(start),lo+int(end))
                                break
                    upper=[yy for yy in broad if t-3<=yy<=t]
                    lower=[yy for yy in broad if vy<=yy<=vy+3]
                    if not upper or not lower:continue
                    up=max(upper);down=min(lower)
                    if down-up<3:continue
                    center_slice=image[up+1:down,max(0,cx-3):cx+4]<raster.THRESHOLD
                    if not any(not row.any() for row in center_slice):continue
                    px0,py0,px1,py1=lo,up,hi,down+1
                    # Restrict the mask to the transverse extent of the two
                    # plate observations; nearby text stays visible evidence.
                    px0=min(plate_spans[up][0],plate_spans[down][0])
                    px1=max(plate_spans[up][1],plate_spans[down][1])
                    box=[px0,py0,px1,py1]
                    port=[[center,py0],[center,py1]]
                    if orientation=='horizontal':
                        box=[py0,px0,py1,px1];port=[[py0,center],[py1,center]]
                    require(len(candidates)<MAX_CANDIDATES,'Capacitor candidate budget exceeded')
                    cid='cap'+str(len(candidates));ids.append(cid)
                    ix0,iy0,ix1,iy1=max(box[0],a),max(box[1],b),min(box[2],c),min(box[3],d)
                    overlap=[ix0,iy0,ix1,iy1] if ix0<ix1 and iy0<iy1 else None
                    candidates.append(dict(id=cid,label_item_id=item['id'],orientation=orientation,
                        support_stroke_ids=[first,second],bbox_pixel=box,
                        bbox_pdf=[(box[0]+ox)/scale,(box[1]+oy)/scale,(box[2]+ox)/scale,(box[3]+oy)/scale],
                        port_observations=[[(xx+ox)/scale,(yy+oy)/scale] for xx,yy in port],
                        plate_separation_pixel=down-up,label_geometry_relation='overlapping' if overlap else 'disjoint',
                        label_overlap_bbox_pixel=overlap,label_overlap_area_pixel2=(ix1-ix0)*(iy1-iy0) if overlap else 0,
                        electrical_identity='unknown',polarity='unknown',capacitance='unknown',design_use='not-authorized'))
        observations.append(dict(label=paths.label(item),state='candidate-found' if ids else 'no-supported-body-found',candidate_ids=ids))
    return dict(label_observations=observations,body_candidates=candidates,scan_operations=operations)


def build(root,stroke_id,ocr_id,*,_locked=False):
    root=d_path(root)
    with eb.verification_scope(root,_locked=_locked):
        common.dependencies(root,[stroke_id,ocr_id],True)
        stroke=raster.resolve(root,stroke_id);symbol=symbols.build(root,stroke_id,ocr_id)
        source,pdf=eb.load_record(root,stroke['source_record_id'])
        with pymupdf.open(stream=limited_bytes(pdf,16*1024*1024),filetype='pdf') as doc:
            pix=doc[stroke['page']-1].get_pixmap(matrix=pymupdf.Matrix(2,2),clip=pymupdf.Rect(stroke['bbox']),colorspace=pymupdf.csGRAY,alpha=False)
            require(hashlib.sha256(pix.samples).hexdigest()==stroke['render']['samples_sha256'],'Capacitor source render differs')
            gray=np.frombuffer(pix.samples,np.uint8).reshape(pix.height,pix.width)
            origin=[pix.x,pix.y]
            observation=discover(gray,origin,2,stroke['strokes'],[i for i in symbol['selected_items'] if i['id'] not in symbol['clipped_item_ids']])
            require(gray.size*len(observation['body_candidates'])<=MAX_TRIAL_PIXELS,'Capacitor trial pixel budget exceeded')
            trials=[dict(candidate_id=c['id'],pixel_observation=passive.masked_observation(gray,origin,2,symbol,c),electrical_connection='unknown') for c in observation['body_candidates']]
            baseline=paths.observe_array(gray,origin,2,symbol)
        value=dict(schema_version=1,kind=ROLE,assessment='candidate-unreviewed',design_use='not-authorized',topology='not-extracted',
            source_record_id=source['record_id'],source_sha256=source['sha256'],stroke_record_id=stroke_id,ocr_record_id=ocr_id,
            page=stroke['page'],bbox_pdf=stroke['bbox'],**observation,baseline_pixel_observation=baseline,mask_trials=trials,
            implementation=dict(provider_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
                passive_provider_sha256=kb.file_digest(Path(passive.__file__)),pixel_path_provider_sha256=kb.file_digest(Path(paths.__file__))),
            limits=['C designators with optional trailing sign are syntax only, not polarity evidence.',
                'Fixed-scale opposed leads and transverse plates are development heuristics; text and other shapes may pass.',
                'Only single-body mask trials; no complete pin-net, semantic component identity or EDA design authorization.'])
        eb.configuration_validator(SCHEMA).validate(value)
        require(len(eb.encode(value))<=MAX_REPORT,'Capacitor report byte budget exceeded')
        return value


def derive(root,stroke_id,ocr_id):
    root=d_path(root);eb.require_write_scope(root)
    with kb.store_lock(root):
        value=build(root,stroke_id,ocr_id,_locked=True);parent,_=eb.load_record(root,stroke_id)
        scratch=Path(__file__).resolve().parents[1]/'.runtime/temporary';scratch.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as tmp:
            p=Path(tmp)/'capacitor.json';p.write_bytes(eb.encode(value))
            rid=kb._add(root,p,'derived://'+ROLE+'/'+eb.identity(value),kind='pipeline-run',derived_from=stroke_id,
                license=parent['license'],metadata={'role':ROLE,'dependency_record_ids':[ocr_id]})
    return dict(record_id=rid,body_candidates=len(value['body_candidates']),indexes='rebuild-required',design_use='not-authorized')


def resolve(root,rid):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],True);record,p=eb.load_record(root,rid)
        value=common.parse_json(limited_bytes(p,MAX_REPORT),MAX_REPORT)
        require(record['kind']=='pipeline-run' and record.get('metadata')==dict(role=ROLE,dependency_record_ids=[value['ocr_record_id']]) and record['derived_from']==value['stroke_record_id'],'Capacitor dependency mismatch')
        parent,_=eb.load_record(root,value['stroke_record_id'])
        require(record['license']==parent['license'],'Capacitor license mismatch')
        expected=build(root,value['stroke_record_id'],value['ocr_record_id'])
        require(eb.encode(value)==eb.encode(expected),'Capacitor replay differs')
        return expected


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',type=Path,required=True)
    sub=p.add_subparsers(dest='command',required=True)
    d=sub.add_parser('derive');d.add_argument('--strokes',required=True);d.add_argument('--ocr',required=True)
    r=sub.add_parser('resolve');r.add_argument('--record',required=True);r.add_argument('--out',type=Path,required=True)
    a=p.parse_args()
    if a.command=='derive':print(json.dumps(derive(a.root,a.strokes,a.ocr)))
    else:
        out=d_path(a.out);require(not out.is_relative_to(d_path(a.root)),'Output outside authority required')
        value=resolve(a.root,a.record)
        with out.open('xb') as stream:stream.write(eb.encode(value))
        print(json.dumps(dict(state='resolved-candidate',out=str(out))))


if __name__=='__main__':main()
