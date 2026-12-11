"""OCR-associated rectangular symbol hypotheses; never electrical topology."""
from __future__ import annotations
from copy import deepcopy
from itertools import combinations
import argparse
import json
from pathlib import Path
import re

import evidence_base as eb
import kb
import library_page_store as common
import ocr_candidates as ocr
import reference_strokes as raster
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

TOLERANCE = 1.5  # PDF points, a development heuristic, not electrical clearance.
ROLE = 'reference-symbols-v1'


def discover(strokes, items):
    """Observe closed axis-aligned frames containing literal alphanumeric labels.

    Source validation belongs to the caller. No target circuit, expected MPN or
    desired pin count is accepted. Duplicate OCR identities are refused.
    """
    require(len(strokes) <= 2048 and len(items) <= 512, 'Symbol observation budget exceeded')
    require(len(eb.encode(dict(strokes=strokes,items=items)))<=2*1024*1024,'Symbol input byte budget exceeded')
    require(len({s['id'] for s in strokes}) == len(strokes), 'Duplicate stroke identity')
    require(len({i['id'] for i in items}) == len(items), 'Duplicate OCR identity')
    strokes=sorted(strokes,key=lambda s:s['id'])
    items=sorted(items,key=lambda i:i['id'])
    horizontal = [s for s in strokes if s['axis'] == 'horizontal']
    vertical = [s for s in strokes if s['axis'] == 'vertical']
    # Filter by shape before the rectangle search; thin 6pt caption glyphs can
    # otherwise create a large number of meaningless closed-frame combinations.
    horizontal = [s for s in horizontal if s['pdf_bbox'][2]-s['pdf_bbox'][0] >= 12]
    vertical = [s for s in vertical if s['pdf_bbox'][3]-s['pdf_bbox'][1] >= 12]
    require(len(horizontal) <= 128 and len(vertical) <= 128, 'Frame search budget exceeded')
    result=[];association_count=0
    for top,bottom in combinations(horizontal,2):
        a,b=top['pdf_bbox'],bottom['pdf_bbox']
        if a[1]>b[1]:top,bottom=bottom,top;a,b=b,a
        x0,x1=(a[0]+b[0])/2,(a[2]+b[2])/2
        y0,y1=(a[1]+a[3])/2,(b[1]+b[3])/2
        if y1-y0<12 or abs(a[0]-b[0])>TOLERANCE or abs(a[2]-b[2])>TOLERANCE:continue
        def sides(x):
            return [s for s in vertical if abs((s['pdf_bbox'][0]+s['pdf_bbox'][2])/2-x)<=TOLERANCE
                and abs(s['pdf_bbox'][1]-y0)<=TOLERANCE and abs(s['pdf_bbox'][3]-y1)<=TOLERANCE]
        left,right=sides(x0),sides(x1)
        if len(left)!=1 or len(right)!=1 or left[0]['id']==right[0]['id']:continue
        labels=[i for i in items if x0<i['bbox'][0]<i['bbox'][2]<x1
            and y0<i['bbox'][1]<i['bbox'][3]<y1 and re.search('[A-Za-z]',i['text']) and re.search('[0-9]',i['text'])]
        if not labels:continue
        association_count+=len(labels)
        require(association_count<=512,'Symbol association budget exceeded')
        require(len(result)<128,'Symbol frame budget exceeded')
        result.append(dict(frame_bbox=[x0,y0,x1,y1],frame_stroke_ids=[top['id'],bottom['id'],left[0]['id'],right[0]['id']],
            label_items=deepcopy(labels),label_state='unique-literal-candidate' if len(labels)==1 else 'ambiguous-labels'))
    result.sort(key=lambda r:r['frame_bbox'])
    for index,frame in enumerate(result):
        frame['id']=f'frame{index}'
        x0,y0,x1,y1=frame['frame_bbox'];leads=[]
        for s in strokes:
            if s['id'] in frame['frame_stroke_ids']:continue
            a,b,c,d=s['pdf_bbox'];side=None;point=None
            if s['axis']=='horizontal':
                y=(b+d)/2
                if y0+TOLERANCE<y<y1-TOLERANCE:
                    if a<x0-3 and abs(c-x0)<=TOLERANCE:side='left';point=[x0,y]
                    elif c>x1+3 and abs(a-x1)<=TOLERANCE:side='right';point=[x1,y]
            else:
                x=(a+c)/2
                if x0+TOLERANCE<x<x1-TOLERANCE:
                    if b<y0-3 and abs(d-y0)<=TOLERANCE:side='top';point=[x,y0]
                    elif d>y1+3 and abs(b-y1)<=TOLERANCE:side='bottom';point=[x,y1]
            if side is None:continue
            require(len(leads)<128,'Symbol lead budget exceeded')
            nearby=[]
            for item in items:
                if not re.fullmatch('[0-9]{1,32}',item['text']):continue
                p,q,r,t=item['bbox'];cx,cy=(p+r)/2,(q+t)/2
                # Numbers may be above/below a lead; preserve all plausible
                # items rather than choose the nearest and conceal ambiguity.
                if (cx-point[0])**2+(cy-point[1])**2<=15**2:
                    association_count+=1
                    require(association_count<=512,'Symbol association budget exceeded')
                    nearby.append(deepcopy(item))
            leads.append(dict(stroke_id=s['id'],side=side,boundary_point=point,number_items=nearby,
                number_state='unique-geometric-candidate' if len(nearby)==1 else 'ambiguous' if nearby else 'unknown',
                electrical_connection='unknown'))
        usage={}
        for lead in leads:
            for item in lead['number_items']:usage[item['id']]=usage.get(item['id'],0)+1
        for lead in leads:
            if any(usage[i['id']]>1 for i in lead['number_items']):lead['number_state']='shared-item-ambiguous'
        numbers={}
        for lead in leads:
            if len(lead['number_items'])==1:
                text=lead['number_items'][0]['text'];numbers[text]=numbers.get(text,0)+1
        for lead in leads:
            if lead['number_state']=='unique-geometric-candidate' and numbers[lead['number_items'][0]['text']]>1:
                lead['number_state']='duplicate-number-ambiguous'
        frame['lead_observations']=leads
    return dict(method='ocr-closed-frame-leads-v1',frames=result,assessment='candidate-unreviewed',
        design_use='not-authorized',topology='not-extracted',
        limitations=['Rectangular frames and nearby digit OCR only; labels are not verified MPNs.',
            'Shared/ambiguous number items retained; no pin identity, junction inference, nets or physical pads.'])


def build(root, stroke_id, ocr_id):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[stroke_id,ocr_id],True)
        observations=raster.resolve(root,stroke_id)
        record,path=eb.load_record(root,ocr_id)
        require(record['kind']=='ocr-candidates','OCR candidates required')
        payload=common.parse_json(limited_bytes(path,32*1024*1024),32*1024*1024)
        require(payload['source']['record_id']==observations['source_record_id'], 'Stroke/OCR source mismatch')
        require(len(payload['pages'])==1,'Single archived OCR page required')
        page=payload['pages'][0]
        require(page['page']==observations['page'] and page['state']=='completed','Matching completed OCR page required')
        source,_=eb.load_record(root,observations['source_record_id'])
        stroke_record,_=eb.load_record(root,stroke_id)
        require(record['license']==stroke_record['license']==source['license'],'Symbol source license mismatch')
        active={r['record_id'] for r in eb.active_records(eb.verified_records(root))}
        ocr.authoritative_units(root,record,source,active)
        # Include producer's adapter/schema checks omitted by the lexical unit
        # replay; this consumer must not silently accept another OCR producer.
        require(payload['producer']['adapter_sha256']==kb.file_digest(Path(ocr.__file__))
            and payload['producer']['schema_sha256']==kb.file_digest(ocr.SCHEMA),'OCR implementation mismatch')
        common.dependencies(root,[payload['structure']['record_id'],page['preview_record_id']],True)
        box=observations['bbox'];selected=[];clipped=[]
        for item in page['items']:
            a,b,c,d=item['bbox'];x,y,z,w=box
            if max(a,x)>=min(c,z) or max(b,y)>=min(d,w):continue
            selected.append(deepcopy(item))
            if not (x<=a<c<=z and y<=b<d<=w):clipped.append(item['id'])
        # Clipped text is evidence of an incomplete region, not a label to use.
        result=discover(observations['strokes'],[i for i in selected if i['id'] not in clipped])
        result.update(schema_version=1,kind=ROLE,stroke_record_id=stroke_id,ocr_record_id=ocr_id,
            source_record_id=source['record_id'],source_sha256=source['sha256'],page=observations['page'],
            bbox=deepcopy(box),selected_items=selected,clipped_item_ids=clipped,
            region_state='clipped' if clipped else 'selected',
            implementation=dict(provider_sha256=kb.file_digest(Path(__file__)),
                stroke_provider_sha256=kb.file_digest(Path(raster.__file__)),
                ocr_provider_sha256=kb.file_digest(Path(ocr.__file__)),tolerance_pdf_points=TOLERANCE))
        require(len(eb.encode(result))<=4*1024*1024,'Symbol report budget exceeded')
        return result


def derive(root,stroke_id,ocr_id):
    root=d_path(root);eb.require_write_scope(root)
    result=build(root,stroke_id,ocr_id)
    rid=eb.save_artifact(root,result,'derived://reference-symbols/'+eb.identity(result),'pipeline-run',stroke_id,
        metadata={'role':ROLE,'dependency_record_ids':[ocr_id]})
    return dict(record_id=rid,indexes='rebuild-required',design_use='not-authorized')


def resolve(root,rid):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],True)
        record,path=eb.load_record(root,rid)
        require(record['kind']=='pipeline-run' and record.get('metadata',{}).get('role')==ROLE,'Symbol role required')
        value=common.parse_json(limited_bytes(path,4*1024*1024),4*1024*1024)
        require(record['derived_from']==value['stroke_record_id'] and record.get('metadata',{}).get('dependency_record_ids')==[value['ocr_record_id']],
            'Symbol dependency mismatch')
        expected=build(root,value['stroke_record_id'],value['ocr_record_id'])
        parent,_=eb.load_record(root,value['stroke_record_id'])
        require(record['license']==parent['license'],'Symbol license mismatch')
        require(eb.encode(value)==eb.encode(expected),'Symbol replay differs')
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
