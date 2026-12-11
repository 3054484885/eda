"""Measure local dark pixels unexplained by a two-line cross baseline."""
from __future__ import annotations
import argparse, hashlib, json, math
from copy import deepcopy
from pathlib import Path
import numpy as np
import pymupdf
from jsonschema.exceptions import ValidationError
import evidence_base as eb
import kb
import library_page_store as common
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require
import reference_junction_screen as screen
import reference_lead_contacts as contacts

ROLE='reference-junction-morphology-v2'
SCHEMA=Path(__file__).resolve().parents[1]/'knowledge/schemas/reference-junction-morphology-v2.schema.json'
SCALE=2
THRESHOLD=224
CENTER_RADIUS=2
AXIS_PROBE_RADIUS=8
MAX_PIXELS=4*1024*1024
MAX_BYTES=8*1024*1024

def _median_width(samples):
    widths=[width for width in samples if width is not None]
    if not widths: return None,0
    return int(round(float(np.median(np.asarray(widths,dtype=np.int32))))),len(widths)

def _centered_span(mask, center):
    if not mask[center]: return None
    left=center
    while left>0 and mask[left-1]: left-=1
    right=center+1
    while right<len(mask) and mask[right]: right+=1
    return right-left

def _unresolved_measurement():
    """Represent a skipped sample without fabricating zero-valued observations."""
    return dict(analysis_state='point-unresolved',horizontal_width_pixels=None,horizontal_support_offsets=None,
        vertical_width_pixels=None,vertical_support_offsets=None,center_dark_pixel_count=None,cross_model_pixel_count=None,
        unexplained_dark_pixel_count=None,sample_bbox_pixel=None)

def analyze_cross(gray, px, py, *, center_radius=CENTER_RADIUS, probe_radius=AXIS_PROBE_RADIUS, threshold=THRESHOLD):
    require(isinstance(gray,np.ndarray) and gray.dtype==np.uint8 and gray.ndim==2,'8-bit grayscale image required')
    require(type(px) is int and type(py) is int and type(center_radius) is int and 1<=center_radius<=16 and
            type(probe_radius) is int and center_radius<probe_radius<=32 and type(threshold) is int and
            0<=threshold<=255,'Invalid morphology sample parameters')
    h,w=gray.shape
    require(0<=px<w and 0<=py<h,'Morphology sample outside render')
    dark=gray<threshold
    # Probe perpendicular cross-sections away from the center blob so a dot
    # does not define the line width used to explain that same blob.
    horizontal=[]; vertical=[]
    for offset in range(-probe_radius,probe_radius+1):
        if abs(offset)<=center_radius: continue
        x=px+offset
        if 0<=x<w:
            y0=max(0,py-probe_radius); y1=min(h,py+probe_radius+1)
            horizontal.append(_centered_span(dark[y0:y1,x],py-y0))
        y=py+offset
        if 0<=y<h:
            x0=max(0,px-probe_radius); x1=min(w,px+probe_radius+1)
            vertical.append(_centered_span(dark[y,x0:x1],px-x0))
    hwidth,hsupport=_median_width(horizontal); vwidth,vsupport=_median_width(vertical)
    x0=max(0,px-center_radius); x1=min(w,px+center_radius+1)
    y0=max(0,py-center_radius); y1=min(h,py+center_radius+1)
    patch=dark[y0:y1,x0:x1]
    center_count=int(np.count_nonzero(patch))
    if hwidth is None or vwidth is None or hsupport<2 or vsupport<2:
        baseline=None; state='insufficient-axis-support'
    else:
        # Pixel-center strip widths are expressed with half-open integer bands.
        hy0=max(0,min(patch.shape[0],(py-hwidth//2)-y0)); hy1=max(hy0,min(patch.shape[0],(py-hwidth//2)+hwidth-y0))
        vx0=max(0,min(patch.shape[1],(px-vwidth//2)-x0)); vx1=max(vx0,min(patch.shape[1],(px-vwidth//2)+vwidth-x0))
        baseline=np.zeros_like(patch,dtype=bool)
        baseline[hy0:hy1,:]=True; baseline[:,vx0:vx1]=True
        state='cross-baseline-measured'
    model_count=None if baseline is None else int(np.count_nonzero(baseline))
    residual=None if baseline is None else int(np.count_nonzero(patch & ~baseline))
    return dict(analysis_state=state,horizontal_width_pixels=hwidth,horizontal_support_offsets=hsupport,
        vertical_width_pixels=vwidth,vertical_support_offsets=vsupport,center_dark_pixel_count=center_count,
        cross_model_pixel_count=model_count,unexplained_dark_pixel_count=residual,
        sample_bbox_pixel=[x0,y0,x1,y1])

def observe(root, screen_record_id, *, require_active=True):
    root=d_path(root)
    with eb.verification_scope(root):
        screen_report=screen.resolve(root,screen_record_id,require_active=require_active)
        contact_report=contacts.resolve(root,screen_report['contact_record_id'],require_active=require_active)
        source_id=contact_report['source_record_id']; common.dependencies(root,[source_id],require_active)
        record,path=eb.load_record(root,source_id)
        require(record['kind'] in ('document','datasheet') and record['derived_from'] is None,'Original PDF required')
        raw=limited_bytes(path,16*1024*1024)
        with pymupdf.open(stream=raw,filetype='pdf') as doc:
            require(1<=contact_report['page']<=len(doc)<=256 and doc[contact_report['page']-1].rotation==0,'Unsupported source page')
            page=doc[contact_report['page']-1]; bbox=contact_report['bbox_pdf']; x0,y0,x1,y1=bbox
            require(0<=x0<x1<=page.rect.width and 0<=y0<y1<=page.rect.height,'Source crop outside page')
            require((math.ceil((x1-x0)*SCALE)+2)*(math.ceil((y1-y0)*SCALE)+2)<=MAX_PIXELS,'Morphology render budget exceeded')
            pix=page.get_pixmap(matrix=pymupdf.Matrix(SCALE,SCALE),clip=pymupdf.Rect(bbox),colorspace=pymupdf.csGRAY,alpha=False)
            gray=np.frombuffer(pix.samples,dtype=np.uint8).reshape(pix.height,pix.width)
        frames=[]
        for frame in contact_report['frames']:
            leads=[]
            for lead in frame['leads']:
                results=[]
                for item in lead['contacts']:
                    point=item['point_pdf']
                    if point is None:
                        measured=_unresolved_measurement()
                    else:
                        px=int(round(point[0]*SCALE-pix.x)); py=int(round(point[1]*SCALE-pix.y))
                        if not (0<=px<pix.width and 0<=py<pix.height):
                            measured=_unresolved_measurement()
                        else: measured=analyze_cross(gray,px,py)
                    results.append(dict(partner_stroke_id=item['partner_stroke_id'],geometry_kind=item['geometry_kind'],point_pdf=deepcopy(point),
                        **measured,marker_state='not-assessed',electrical_connection='unknown'))
                leads.append(dict(stroke_id=lead['stroke_id'],contacts=results))
            frames.append(dict(id=frame['id'],screen_state=frame['screen_state'],leads=leads))
        result=dict(schema_version=2,kind=ROLE,assessment='candidate-unreviewed',design_use='not-authorized',topology='not-extracted',
            source_record_id=source_id,screen_record_id=screen_record_id,contact_record_id=screen_report['contact_record_id'],page=contact_report['page'],bbox_pdf=deepcopy(contact_report['bbox_pdf']),
            render=dict(samples_sha256=hashlib.sha256(pix.samples).hexdigest(),width=pix.width,height=pix.height,pixel_origin=[pix.x,pix.y],scale=SCALE),
            implementation=dict(provider_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
                screen_provider_sha256=screen_report['implementation']['provider_sha256'],contact_provider_sha256=contact_report['implementation']['provider_sha256'],
                method='local-cross-model-residual-v3',threshold=THRESHOLD,center_radius=CENTER_RADIUS,axis_probe_radius=AXIS_PROBE_RADIUS),frames=frames,
            limits=['Residual dark pixels are unexplained by a local two-line baseline, not evidence of a junction marker.',
                'When axis support is insufficient, model and residual counts are null; the center dark-pixel count remains a raw local observation.',
                'When the contact point is unresolved, all measurements and the sample bounds are null because no sampling occurred.',
                'The residual measurement is confined to a 5-by-5 pixel center window; nearby parallel strokes outside it are excluded from the center residual.',
                'The baseline width estimator assumes short axis-aligned strokes and may fail on antialiasing, bends, gaps, text or nearby geometry.',
                'No residual threshold, marker classification, electrical connection, pin-net or design authorization is produced.',
                'Withheld frames remain withheld; unresolved points remain unresolved.'])
        try: eb.configuration_validator(SCHEMA).validate(result)
        except ValidationError: raise ValueError('Junction morphology report schema rejected') from None
        require(len(eb.encode(result))<=MAX_BYTES,'Junction morphology report budget exceeded')
        return result

def derive(root,screen_record_id):
    root=d_path(root); eb.require_write_scope(root); value=observe(root,screen_record_id)
    rid=eb.save_artifact(root,value,'derived://reference-junction-morphology-v2/'+eb.identity(value),'pipeline-run',screen_record_id,metadata={'role':ROLE})
    return dict(record_id=rid,assessment='candidate-unreviewed',topology='not-extracted',design_use='not-authorized',indexes='rebuild-required')

def resolve(root,rid,*,require_active=True):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],require_active); record,path=eb.load_record(root,rid)
        require(record['kind']=='pipeline-run' and record.get('metadata',{}).get('role')==ROLE,'Junction morphology role required')
        value=common.parse_json(limited_bytes(path,MAX_BYTES),MAX_BYTES)
        require(record['derived_from']==value['screen_record_id'],'Junction morphology parent mismatch')
        expected=observe(root,value['screen_record_id'],require_active=require_active)
        require(eb.encode(value)==eb.encode(expected),'Junction morphology replay differs')
        return value

def main():
    p=argparse.ArgumentParser();p.add_argument('--root',type=Path,required=True);s=p.add_subparsers(dest='command',required=True)
    d=s.add_parser('derive');d.add_argument('--screen',required=True)
    r=s.add_parser('resolve');r.add_argument('--record',required=True);r.add_argument('--out',type=Path,required=True)
    a=p.parse_args()
    if a.command=='derive':print(json.dumps(derive(a.root,a.screen)));return
    out=d_path(a.out);require(not out.is_relative_to(d_path(a.root)),'Resolve output must be outside authority')
    with out.open('xb') as stream:stream.write(eb.encode(resolve(a.root,a.record)))
    print(json.dumps(dict(state='resolved-candidate',out=str(out))))
if __name__=='__main__':main()
