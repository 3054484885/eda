"""Source-linked raster stroke observations, never electrical nets or components."""
from __future__ import annotations
import argparse
import hashlib
import json
import math
from pathlib import Path

import numpy as np
import pymupdf
from jsonschema.exceptions import ValidationError

import evidence_base as eb
import kb
import library_page_store as common
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROLE = 'reference-strokes-v1'
SCHEMA = Path(__file__).resolve().parents[1] / 'knowledge/schemas/reference-strokes-v1.schema.json'
MAX_PIXELS = 4 * 1024 * 1024
MAX_STROKES = 2048
SCALE = 2
MIN_RUN = 12
THRESHOLD = 224


def _axis_runs(dark, axis):
    matrix=dark if axis=='horizontal' else dark.T
    previous=[];parent=[];boxes=[];areas=[]
    def find(i):
        while parent[i]!=i:
            parent[i]=parent[parent[i]];i=parent[i]
        return i
    for y,row in enumerate(matrix):
        edges=np.diff(np.pad(row.astype(np.int8),(1,1)))
        runs=[(int(a),int(b)) for a,b in zip(np.flatnonzero(edges==1),np.flatnonzero(edges==-1)) if b-a>=MIN_RUN]
        current=[];cursor=0
        for a,b in runs:
            i=len(parent);require(i<65536,'Raster run budget exceeded')
            parent.append(i);boxes.append([a,y,b,y+1]);areas.append(b-a)
            while cursor<len(previous) and previous[cursor][1]<=a:cursor+=1
            j=cursor
            while j<len(previous) and previous[j][0]<b:
                r=find(previous[j][2]);s=find(i)
                if r!=s:parent[r]=s
                j+=1
            current.append((a,b,i))
        previous=current
    merged={}
    for i,box in enumerate(boxes):
        key=find(i)
        if key not in merged:merged[key]=[box.copy(),0]
        out=merged[key];p=out[0]
        p[:]=[min(p[0],box[0]),min(p[1],box[1]),max(p[2],box[2]),max(p[3],box[3])];out[1]+=areas[i]
    return [dict(axis=axis,pixel_bbox=p if axis=='horizontal' else [p[1],p[0],p[3],p[2]],pixels=n) for p,n in merged.values()]


def extract(gray):
    require(isinstance(gray, np.ndarray) and gray.dtype == np.uint8 and gray.ndim == 2,
            '8-bit grayscale image required')
    height, width = gray.shape
    require(width > 0 and height > 0 and width * height <= MAX_PIXELS, 'Stroke pixel budget exceeded')
    binary = gray < THRESHOLD
    strokes = []
    for axis in ('horizontal','vertical'):
        strokes.extend(_axis_runs(binary,axis))
        require(len(strokes)<=MAX_STROKES,'Stroke count budget exceeded')
    strokes.sort(key=lambda s: (s['axis'], s['pixel_bbox']))
    for index, stroke in enumerate(strokes):stroke['id'] = f's{index}'
    # Bounding-box contacts only; thick strokes/text can produce false contacts.
    # Every contact stays ambiguous, including T contacts and apparent dots.
    contacts = []
    for i, a in enumerate(strokes):
        for b in strokes[i+1:]:
            if a['axis'] == b['axis']:continue
            p, q = a['pixel_bbox'], b['pixel_bbox']
            if max(p[0],q[0]) < min(p[2],q[2]) and max(p[1],q[1]) < min(p[3],q[3]):
                require(len(contacts) < 4096, 'Stroke contact budget exceeded')
                contacts.append(dict(stroke_ids=[a['id'],b['id']], electrical_connection='unknown'))
    return dict(strokes=strokes, contacts=contacts)


def observe(root, source_id, page_number, bbox, *, require_active=True):
    root=d_path(root)
    require(type(require_active) is bool, 'Boolean history policy required')
    require(type(page_number) is int and page_number > 0, 'Positive integer page required')
    require(type(bbox) is list and len(bbox)==4 and all(type(v) in (int,float) and math.isfinite(v) for v in bbox),
            'Finite PDF bbox required')
    with eb.verification_scope(root):
        common.dependencies(root,[source_id],require_active)
        record,path=eb.load_record(root,source_id)
        require(record['kind'] in ('document','datasheet') and record['derived_from'] is None,
                'Original PDF document required')
        raw=limited_bytes(path,16*1024*1024)
        with pymupdf.open(stream=raw,filetype='pdf') as doc:
            require(not doc.needs_pass and 1 <= page_number <= len(doc) <= 256, 'Bounded unencrypted PDF required')
            page=doc[page_number-1]
            require(page.rotation==0, 'Rotated page unsupported')
            x0,y0,x1,y1=bbox
            require(0<=x0<x1<=page.rect.width and 0<=y0<y1<=page.rect.height,'Nonempty contained PDF bbox required')
            require((math.ceil((x1-x0)*SCALE)+2)*(math.ceil((y1-y0)*SCALE)+2)<=MAX_PIXELS,
                    'Stroke render budget exceeded')
            pix=page.get_pixmap(matrix=pymupdf.Matrix(SCALE,SCALE),clip=pymupdf.Rect(bbox),colorspace=pymupdf.csGRAY,alpha=False)
            gray=np.frombuffer(pix.samples,dtype=np.uint8).reshape(pix.height,pix.width)
            observations=extract(gray)
            # Pixmap integer origin accounts for fractional crop rounding.
            for s in observations['strokes']:
                p=s['pixel_bbox'];s['pdf_bbox']=[(p[0]+pix.x)/SCALE,(p[1]+pix.y)/SCALE,(p[2]+pix.x)/SCALE,(p[3]+pix.y)/SCALE]
            render=dict(samples_sha256=hashlib.sha256(pix.samples).hexdigest(),width=pix.width,height=pix.height,
                        pixel_origin=[pix.x,pix.y],scale=SCALE)
        result = dict(schema_version=1,kind=ROLE,assessment='candidate-unreviewed',design_use='not-authorized',
            source_record_id=source_id,source_sha256=record['sha256'],page=page_number,bbox=bbox,render=render,
            implementation=dict(provider_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),algorithm='threshold-axis-runs-v1',
                pymupdf=pymupdf.VersionBind,numpy=np.__version__,threshold=THRESHOLD,min_run=MIN_RUN),
            **observations,limits=['Axis-aligned raster strokes only; labels and symbol outlines may be included.',
                'No gap repair, OCR, component/pin identity, junction inference or electrical net extraction.'])
        eb.configuration_validator(SCHEMA).validate(result)
        return result


def derive(root,source,page,bbox):
    root=d_path(root);eb.require_write_scope(root)
    value=observe(root,source,page,bbox)
    rid=eb.save_artifact(root,value,'derived://reference-strokes/'+eb.identity(value),'pipeline-run',source,
                         metadata={'role':ROLE})
    return dict(record_id=rid,assessment='candidate-unreviewed',indexes='rebuild-required')


def resolve(root,rid,*,require_active=True):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],require_active)
        record,path=eb.load_record(root,rid)
        require(record['kind']=='pipeline-run' and record.get('metadata',{}).get('role')==ROLE,'Stroke role required')
        value=common.parse_json(limited_bytes(path,4*1024*1024),4*1024*1024)
        try:eb.configuration_validator(SCHEMA).validate(value)
        except ValidationError:raise ValueError('Stroke replay differs from schema') from None
        require(record['derived_from']==value['source_record_id'],'Stroke parent mismatch')
        expected=observe(root,value['source_record_id'],value['page'],value['bbox'],require_active=require_active)
        require(eb.encode(value)==eb.encode(expected),'Stroke replay differs from current source/implementation')
        return value


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',type=Path,required=True)
    subs=p.add_subparsers(dest='command',required=True)
    d=subs.add_parser('derive');d.add_argument('--source',required=True);d.add_argument('--page',type=int,required=True);d.add_argument('--bbox',type=float,nargs=4,required=True)
    r=subs.add_parser('resolve');r.add_argument('--record',required=True);r.add_argument('--out',type=Path,required=True)
    a=p.parse_args()
    if a.command=='derive':print(json.dumps(derive(a.root,a.source,a.page,a.bbox)))
    else:
        value=resolve(a.root,a.record);out=d_path(a.out)
        require(not out.is_relative_to(d_path(a.root)),'Resolve output must be outside authoritative store')
        with out.open('xb') as f:f.write(eb.encode(value))
        print(json.dumps(dict(state='resolved-candidate',out=str(out))))

if __name__=='__main__':main()
