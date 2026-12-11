"""Source-bound pixel continuity outside observed rectangular symbol frames.

Pixel continuity can pass through component graphics and is never an electrical net.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import tempfile

import numpy as np
import pymupdf

import evidence_base as eb
import kb
import library_page_store as common
import reference_strokes as raster
import reference_symbols_v2 as symbols
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROLE = 'reference-raster-paths-v1'
SCHEMA = Path(__file__).resolve().parents[1] / 'knowledge/schemas/reference-raster-paths-v1.schema.json'
MAX_RUNS = 200_000
MAX_OPERATIONS = 2_000_000
MAX_LEADS = 8192
MAX_REPORT = 8 * 1024 * 1024
MASK_MARGIN = 2
PROBE_OFFSET = 5
PROBE_RADIUS = 1


def finite(value):
    try:
        valid = type(value) in (int, float) and math.isfinite(value)
    except OverflowError:
        valid = False
    require(valid, 'Finite coordinate required')
    return value


def xy(point):
    require(type(point) is list and len(point) == 2, 'Two coordinates required')
    return tuple(map(finite, point))


def bbox(value):
    require(type(value) is list and len(value) == 4, 'Four-coordinate bbox required')
    a,b,c,d = map(finite, value)
    require(a < c and b < d, 'Positive bbox required')
    return a,b,c,d


def label(item):
    return {key: deepcopy(item[key]) for key in ('id', 'text', 'bbox')}


def observe_array(gray, pixel_origin, scale, symbol):
    """4-connected threshold components, after masking all observed frames.

    A fixed outward probe samples only image evidence. It does not assert pin
    identity, component boundaries beyond the observed frames, or wire semantics.
    """
    require(isinstance(gray,np.ndarray) and gray.dtype == np.uint8 and gray.ndim == 2,
            '8-bit grayscale image required')
    h,w = gray.shape
    require(0 < w and 0 < h and w*h <= raster.MAX_PIXELS, 'Raster path pixel budget exceeded')
    ox,oy = xy(pixel_origin)
    require(type(ox) is int and type(oy) is int, 'Integer render origin required')
    require(finite(scale) == raster.SCALE, 'Fixed source render scale required')
    frames = symbol['frames']
    require(len(frames) <= 512 and sum(len(f['lead_observations']) for f in frames) <= MAX_LEADS,
            'Raster path lead budget exceeded')
    dark = gray < raster.THRESHOLD
    masks=[]
    frame_ids=set()
    for frame in sorted(frames,key=lambda f:f['id']):
        require(frame['id'] not in frame_ids, 'Duplicate frame identity')
        frame_ids.add(frame['id'])
        a,b,c,d = bbox(frame['frame_bbox'])
        require(ox <= a*scale < c*scale <= ox+w and oy <= b*scale < d*scale <= oy+h,
                'Frame outside render')
        x0=max(0,math.floor(a*scale-ox)-MASK_MARGIN)
        y0=max(0,math.floor(b*scale-oy)-MASK_MARGIN)
        x1=min(w,math.ceil(c*scale-ox)+MASK_MARGIN)
        y1=min(h,math.ceil(d*scale-oy)+MASK_MARGIN)
        dark[y0:y1,x0:x1]=False
        masks.append(dict(frame_id=frame['id'],bbox_pixel=[x0,y0,x1,y1]))

    parent=[];runs=[];previous=[]
    operations=0

    def find(i):
        while parent[i]!=i:
            parent[i]=parent[parent[i]]
            i=parent[i]
        return i

    # Adjacent rows overlap in at least one column. Diagonal contact alone is
    # deliberately excluded; no dilation, gap closing or inferred bridge.
    for y,row in enumerate(dark):
        edges=np.diff(np.pad(row.astype(np.int8),(1,1)))
        current=[];cursor=0
        for a,b in zip(np.flatnonzero(edges==1),np.flatnonzero(edges==-1)):
            a,b=int(a),int(b)
            i=len(parent)
            require(i < MAX_RUNS, 'Raster path run budget exceeded')
            parent.append(i);runs.append((y,a,b));current.append((a,b,i))
            while cursor < len(previous) and previous[cursor][1] <= a:
                operations+=1
                require(operations <= MAX_OPERATIONS, 'Raster path operation budget exceeded')
                cursor+=1
            j=cursor
            while j<len(previous) and previous[j][0]<b:
                operations+=1
                require(operations <= MAX_OPERATIONS, 'Raster path operation budget exceeded')
                p,q=find(previous[j][2]),find(i)
                if p!=q:parent[p]=q
                j+=1
        previous=current
    groups={};lookup=defaultdict(list)
    for i,(y,a,b) in enumerate(runs):
        key=find(i)
        if key not in groups:groups[key]=dict(bbox=[a,y,b,y+1],pixels=0,run_count=0)
        g=groups[key];p=g['bbox']
        p[:]=[min(p[0],a),min(p[1],y),max(p[2],b),max(p[3],y+1)]
        g['pixels']+=b-a;g['run_count']+=1
        lookup[y].append((a,b,key))
    # Stable identity depends on component geometry, not union-find root choices.
    ordered=sorted(groups,key=lambda k:(groups[k]['bbox'],k))
    ids={key:f'pc{index}' for index,key in enumerate(ordered)}
    used=set();out_frames=[];members_by_component=defaultdict(list)
    for frame in sorted(frames,key=lambda f:f['id']):
        leads=[];seen=set()
        fx0,fy0,fx1,fy1=bbox(frame['frame_bbox'])
        for lead in sorted(frame['lead_observations'],key=lambda l:(l['side'],l['stroke_id'])):
            require(lead['stroke_id'] not in seen, 'Duplicate lead identity')
            seen.add(lead['stroke_id'])
            x,y=xy(lead['boundary_point'])
            side=lead['side']
            require(side in ('left','right','top','bottom'), 'Unsupported lead side')
            edge={'left':fx0,'right':fx1,'top':fy0,'bottom':fy1}[side]
            coordinate=x if side in ('left','right') else y
            require(fx0-1/scale <= x <= fx1+1/scale and fy0-1/scale <= y <= fy1+1/scale
                    and abs(coordinate-edge) <= 1/scale, 'Lead boundary outside observed frame side')
            dx,dy={'left':(-1,0),'right':(1,0),'top':(0,-1),'bottom':(0,1)}[side]
            px=int(round(x*scale-ox))+dx*PROBE_OFFSET
            py=int(round(y*scale-oy))+dy*PROBE_OFFSET
            a,b=max(0,px-PROBE_RADIUS),max(0,py-PROBE_RADIUS)
            c,d=min(w,px+PROBE_RADIUS+1),min(h,py+PROBE_RADIUS+1)
            if a>=c or b>=d:
                probe=None;state='outside-render';found=set()
            else:
                probe=[a,b,c,d];found=set()
                for yy in range(b,d):
                    for lo,hi,key in lookup.get(yy,[]):
                        operations+=1
                        require(operations <= MAX_OPERATIONS, 'Raster path operation budget exceeded')
                        if lo<c and hi>a:found.add(key)
                state='no-dark-component' if not found else 'single-pixel-component' if len(found)==1 else 'ambiguous-pixel-components'
            used.update(found)
            for key in found:
                members_by_component[key].append(dict(frame_id=frame['id'],stroke_id=lead['stroke_id']))
            leads.append(dict(stroke_id=lead['stroke_id'],side=side,boundary_point_pdf=list((x,y)),
                number_state=lead['number_state'],number_items=[label(i) for i in lead['number_items']],
                probe_bbox_pixel=probe,probe_state=state,pixel_component_ids=sorted(ids[k] for k in found),
                electrical_connection='unknown'))
        out_frames.append(dict(id=frame['id'],screen_state=frame['screen_state'],
            screen_reasons=deepcopy(frame['screen_reasons']),label_items=[label(i) for i in frame['label_items']],leads=leads))
    components=[]
    for key in ordered:
        if key not in used:continue
        g=groups[key];a,b,c,d=g['bbox']
        members=members_by_component[key]
        components.append(dict(id=ids[key],bbox_pixel=deepcopy(g['bbox']),
            bbox_pdf=[(a+ox)/scale,(b+oy)/scale,(c+ox)/scale,(d+oy)/scale],
            dark_pixel_count=g['pixels'],run_count=g['run_count'],lead_members=members,
            electrical_connection='unknown'))
    return dict(frames=out_frames,pixel_components=components,frame_masks=masks,
        counts=dict(runs=len(runs),all_pixel_components=len(groups),lead_pixel_components=len(used),operations=operations))


def build(root,stroke_id,ocr_id,*,_locked=False):
    root=d_path(root)
    with eb.verification_scope(root,_locked=_locked):
        common.dependencies(root,[stroke_id,ocr_id],True)
        stroke=raster.resolve(root,stroke_id)
        symbol=symbols.build(root,stroke_id,ocr_id)
        source,path=eb.load_record(root,stroke['source_record_id'])
        raw=limited_bytes(path,16*1024*1024)
        with pymupdf.open(stream=raw,filetype='pdf') as doc:
            page=doc[stroke['page']-1]
            pix=page.get_pixmap(matrix=pymupdf.Matrix(raster.SCALE,raster.SCALE),clip=pymupdf.Rect(stroke['bbox']),
                colorspace=pymupdf.csGRAY,alpha=False)
            render=dict(samples_sha256=hashlib.sha256(pix.samples).hexdigest(),width=pix.width,height=pix.height,
                pixel_origin=[pix.x,pix.y],scale=raster.SCALE)
            require(render==stroke['render'],'Raster path source render differs')
            gray=np.frombuffer(pix.samples,np.uint8).reshape(pix.height,pix.width)
            observation=observe_array(gray,render['pixel_origin'],render['scale'],symbol)
        value=dict(schema_version=1,kind=ROLE,assessment='candidate-unreviewed',design_use='not-authorized',
            topology='not-extracted',source_record_id=source['record_id'],source_sha256=source['sha256'],
            stroke_record_id=stroke_id,ocr_record_id=ocr_id,page=stroke['page'],bbox_pdf=deepcopy(stroke['bbox']),
            render=render,implementation=dict(provider_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
                method='masked-frame-four-connected-dark-pixels-v1',threshold=raster.THRESHOLD,
                mask_margin_pixels=MASK_MARGIN,probe_offset_pixels=PROBE_OFFSET,probe_radius_pixels=PROBE_RADIUS),
            **observation,limits=['Pixel continuity can pass through resistor/diode/other symbol graphics; it is not an electrical net.',
                'Only observed rectangular frames are masked; missed frames, text and other components remain.',
                'Four-connected threshold pixels only; diagonal joins, gaps, wire bridges and junction semantics are unresolved.',
                'Probe can miss a thin lead or hit adjacent graphics; absent pixels do not mean NC or open circuit.',
                'Fixed pixel margins/probes are development heuristics; no independent topology accuracy is established.'])
        eb.configuration_validator(SCHEMA).validate(value)
        require(len(eb.encode(value)) <= MAX_REPORT, 'Raster path report byte budget exceeded')
        return value


def derive(root,stroke_id,ocr_id):
    root=d_path(root);eb.require_write_scope(root)
    with kb.store_lock(root):
        value=build(root,stroke_id,ocr_id,_locked=True)
        record,_=eb.load_record(root,stroke_id)
        scratch=Path(__file__).resolve().parents[1]/'.runtime'/'temporary';scratch.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as tmp:
            path=Path(tmp)/'raster-paths.json';path.write_bytes(eb.encode(value))
            rid=kb._add(root,path,'derived://'+ROLE+'/'+eb.identity(value),kind='pipeline-run',derived_from=stroke_id,
                license=record['license'],metadata={'role':ROLE,'dependency_record_ids':[ocr_id]})
    return dict(record_id=rid,counts=value['counts'],indexes='rebuild-required',topology='not-extracted',design_use='not-authorized')


def resolve(root,rid):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],True)
        record,path=eb.load_record(root,rid);value=common.parse_json(limited_bytes(path,MAX_REPORT),MAX_REPORT)
        require(record['kind']=='pipeline-run' and record.get('metadata')==dict(role=ROLE,dependency_record_ids=[value['ocr_record_id']])
                and record['derived_from']==value['stroke_record_id'],'Raster path dependencies differ')
        parent,_=eb.load_record(root,value['stroke_record_id'])
        require(record['license']==parent['license'],'Raster path license differs')
        expected=build(root,value['stroke_record_id'],value['ocr_record_id'])
        require(eb.encode(value)==eb.encode(expected),'Raster path replay differs')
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
        value=resolve(a.root,a.record)
        with out.open('xb') as stream:stream.write(eb.encode(value))
        print(json.dumps(dict(state='resolved-candidate',out=str(out))))


if __name__=='__main__':main()
