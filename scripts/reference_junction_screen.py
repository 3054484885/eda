"""Source-pixel evidence around geometric contacts; never electrical connectivity."""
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
import reference_lead_contacts as contacts

ROLE = 'reference-junction-screen-v1'
SCHEMA = Path(__file__).resolve().parents[1] / 'knowledge/schemas/reference-junction-screen-v1.schema.json'
SCALE = 2
THRESHOLD = 224
RADIUS = 2
MAX_BYTES = 4 * 1024 * 1024
MAX_PIXELS = 4 * 1024 * 1024

def screen_array(gray, px, py, *, radius=RADIUS, threshold=THRESHOLD):
    require(isinstance(gray, np.ndarray) and gray.dtype == np.uint8 and gray.ndim == 2, '8-bit grayscale image required')
    require(type(px) is int and type(py) is int and type(radius) is int and 0 <= radius <= 16 and
            type(threshold) is int and 0 <= threshold <= 255, 'Integer screen sample required')
    h, w = gray.shape
    x0, y0, x1, y1 = max(0, px-radius), max(0, py-radius), min(w, px+radius+1), min(h, py+radius+1)
    require(x0 < x1 and y0 < y1, 'Screen sample outside render')
    patch = gray[y0:y1, x0:x1]
    dark = int(np.count_nonzero(patch < threshold))
    return dict(visual_state='dark-pixel-observed' if dark else 'no-dark-pixel-observed', dark_pixel_count=dark, sample_bbox_pixel=[x0,y0,x1,y1])

def observe(root, contact_record_id, *, require_active=True):
    root = d_path(root)
    with eb.verification_scope(root):
        value = contacts.resolve(root, contact_record_id, require_active=require_active)
        source_id = value['source_record_id']
        common.dependencies(root, [source_id], require_active)
        record, path = eb.load_record(root, source_id)
        require(record['kind'] in ('document','datasheet') and record['derived_from'] is None, 'Original PDF document required')
        raw = limited_bytes(path, 16 * 1024 * 1024)
        with pymupdf.open(stream=raw, filetype='pdf') as doc:
            require(1 <= value['page'] <= len(doc) <= 256 and doc[value['page']-1].rotation == 0, 'Unsupported source page')
            page = doc[value['page']-1]
            bbox = value['bbox_pdf']; x0,y0,x1,y1 = bbox
            require(0 <= x0 < x1 <= page.rect.width and 0 <= y0 < y1 <= page.rect.height, 'Source bbox outside page')
            require((math.ceil((x1-x0)*SCALE)+2)*(math.ceil((y1-y0)*SCALE)+2) <= MAX_PIXELS, 'Junction screen render budget exceeded')
            pix = page.get_pixmap(matrix=pymupdf.Matrix(SCALE,SCALE), clip=pymupdf.Rect(bbox), colorspace=pymupdf.csGRAY, alpha=False)
            gray = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
        frames=[]
        for frame in value['frames']:
            leads=[]
            for lead in frame['leads']:
                out=[]
                for item in lead['contacts']:
                    point=item['point_pdf']
                    if point is None:
                        sample=dict(visual_state='point-unresolved', dark_pixel_count=0, sample_bbox_pixel=[0,0,0,0])
                    else:
                        px=int(round(point[0]*SCALE-pix.x)); py=int(round(point[1]*SCALE-pix.y))
                        if not (0 <= px < pix.width and 0 <= py < pix.height):
                            sample=dict(visual_state='point-unresolved', dark_pixel_count=0, sample_bbox_pixel=[0,0,0,0])
                        else: sample=screen_array(gray,px,py)
                    out.append(dict(partner_stroke_id=item['partner_stroke_id'], geometry_kind=item['geometry_kind'], point_pdf=deepcopy(point), **sample, junction_marker_state='not-assessed', electrical_connection='unknown'))
                leads.append(dict(stroke_id=lead['stroke_id'], contacts=out))
            frames.append(dict(id=frame['id'], screen_state=frame['screen_state'], leads=leads))
        result=dict(schema_version=1, kind=ROLE, assessment='candidate-unreviewed', design_use='not-authorized', topology='not-extracted', source_record_id=source_id, contact_record_id=contact_record_id, page=value['page'], bbox_pdf=deepcopy(bbox), render=dict(samples_sha256=hashlib.sha256(pix.samples).hexdigest(), width=pix.width, height=pix.height, pixel_origin=[pix.x,pix.y], scale=SCALE), implementation=dict(provider_sha256=kb.file_digest(Path(__file__)), schema_sha256=kb.file_digest(SCHEMA), contact_provider_sha256=value['implementation']['provider_sha256'], method='local-dark-pixel-screen-v1', threshold=THRESHOLD, radius=RADIUS), frames=frames, limits=['A dark pixel is only source-image evidence at a geometric candidate, not a junction-marker classification.', 'PDF text, line width, anti-aliasing and overlapping strokes can create false visual evidence.', 'No electrical connection, pin-net, open-circuit, NC or design authorization is inferred.', 'Withheld frames and unresolved points remain withheld/unresolved.'])
        try: eb.configuration_validator(SCHEMA).validate(result)
        except ValidationError: raise ValueError('Reference junction screen report schema rejected') from None
        require(len(eb.encode(result)) <= MAX_BYTES, 'Junction screen report budget exceeded')
        return result

def derive(root, contact_record_id):
    root=d_path(root); eb.require_write_scope(root); value=observe(root,contact_record_id)
    rid=eb.save_artifact(root,value,'derived://reference-junction-screen-v1/'+eb.identity(value),'pipeline-run',contact_record_id,metadata={'role':ROLE})
    return dict(record_id=rid,assessment='candidate-unreviewed',topology='not-extracted',design_use='not-authorized',indexes='rebuild-required')

def resolve(root, rid, *, require_active=True):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],require_active); record,path=eb.load_record(root,rid)
        require(record['kind']=='pipeline-run' and record.get('metadata',{}).get('role')==ROLE,'Junction screen role required')
        value=common.parse_json(limited_bytes(path,MAX_BYTES),MAX_BYTES)
        require(record['derived_from']==value['contact_record_id'],'Junction screen parent mismatch')
        expected=observe(root,value['contact_record_id'],require_active=require_active); require(eb.encode(value)==eb.encode(expected),'Junction screen replay differs')
        return value

def main():
    p=argparse.ArgumentParser(); p.add_argument('--root',type=Path,required=True); s=p.add_subparsers(dest='command',required=True); d=s.add_parser('derive'); d.add_argument('--contacts',required=True); r=s.add_parser('resolve'); r.add_argument('--record',required=True); r.add_argument('--out',type=Path,required=True); a=p.parse_args()
    if a.command=='derive': print(json.dumps(derive(a.root,a.contacts))); return
    out=d_path(a.out); require(not out.is_relative_to(d_path(a.root)),'Resolve output must be outside authority')
    with out.open('xb') as stream: stream.write(eb.encode(resolve(a.root,a.record)))
    print(json.dumps(dict(state='resolved-candidate',out=str(out))))
if __name__=='__main__': main()
