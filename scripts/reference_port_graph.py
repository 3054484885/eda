"""Compose observed IC/passive ports and pixel regions; never electrical nets."""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import tempfile

import numpy as np
import pymupdf

import evidence_base as eb
import kb
import library_page_store as common
import reference_strokes as raster
import reference_symbols_v2 as symbols
import reference_passive_bodies_v3 as resistors
import reference_capacitor_bodies as capacitors
import reference_raster_paths as paths
from enet_module_store import d_path,limited_bytes
from verify_jlceda_probe import require

ROLE='reference-port-graph-v1'
SCHEMA=Path(__file__).resolve().parents[1]/'knowledge/schemas/reference-port-graph-v1.schema.json'
MAX_REPORT=8*1024*1024


def compose(gray,origin,scale,symbol,resistor_report,capacitor_report):
    """All observed body masks are a joint counterfactual, not adopted parts.

    Keep frame identity distinct from OCR identity. Duplicate observations and
    overlapping bodies remain visible conflicts instead of merging components.
    """
    working=deepcopy(symbol);components=[];conflicts=[]
    require(len(working['frames'])<=128,'Port graph frame budget exceeded')
    for frame in sorted(working['frames'],key=lambda f:f['id']):
        original=frame['id'];frame['id']='frame:'+original
        components.append(dict(id=frame['id'],kind='rectangular-frame-observation',
            observation_id=original,label_items=[paths.label(i) for i in frame['label_items']],bbox_pdf=deepcopy(frame['frame_bbox']),
            identity='unknown',assessment='candidate-unreviewed'))
    for prefix,kind,report in [('resistor','zigzag-body-hypothesis',resistor_report),('capacitor','plate-body-hypothesis',capacitor_report)]:
        require(len(report['body_candidates'])<=32,'Port graph body budget exceeded')
        lookup={i['label']['id']:i['label'] for i in report['label_observations']}
        require(len({c['id'] for c in report['body_candidates']})==len(report['body_candidates']),'Duplicate body identity')
        for c in sorted(report['body_candidates'],key=lambda c:c['id']):
            require(c['orientation'] in ('vertical','horizontal'),'Unsupported body orientation')
            require(c['label_item_id'] in lookup,'Missing body OCR observation')
            require(len(c['port_observations'])==2,'Two body ports required')
            cid=prefix+':'+c['id']
            sides=('top','bottom') if c['orientation']=='vertical' else ('left','right')
            working['frames'].append(dict(id=cid,frame_bbox=deepcopy(c['bbox_pdf']),screen_state='withheld',
                screen_reasons=['joint-unverified-body-hypothesis'],label_items=[deepcopy(lookup[c['label_item_id']])],
                lead_observations=[dict(stroke_id=side,side=side,boundary_point=deepcopy(point),number_state='unknown',number_items=[])
                    for side,point in zip(sides,c['port_observations'])]))
            components.append(dict(id=cid,kind=kind,observation_id=c['id'],label_items=[deepcopy(lookup[c['label_item_id']])],
                bbox_pdf=deepcopy(c['bbox_pdf']),identity='unknown',assessment='candidate-unreviewed'))
            if c['label_geometry_relation']=='overlapping':
                conflicts.append(dict(kind='body-ocr-overlap',component_ids=[cid]))
    require(len({c['id'] for c in components})==len(components),'Duplicate graph component identity')
    components.sort(key=lambda c:c['id'])
    for index,a in enumerate(components):
        for b in components[index+1:]:
            x,y,z,t=paths.bbox(a['bbox_pdf']);p,q,r,s=paths.bbox(b['bbox_pdf'])
            if max(x,p)<min(z,r) and max(y,q)<min(t,s):
                conflicts.append(dict(kind='body-mask-overlap',component_ids=[a['id'],b['id']]))
    observation=paths.observe_array(gray,origin,scale,working)
    ports=[];edges=[];region_members={p['id']:[] for p in observation['pixel_components']}
    for frame in observation['frames']:
        for lead in frame['leads']:
            # JSON tuple identity avoids collisions from user/source delimiters.
            pid=json.dumps([frame['id'],lead['stroke_id']],ensure_ascii=False,separators=(',',':'))
            regions=lead['pixel_component_ids']
            ports.append(dict(id=pid,component_id=frame['id'],observation_id=lead['stroke_id'],side=lead['side'],
                point_pdf=lead['boundary_point_pdf'],number_state=lead['number_state'],number_items=lead['number_items'],
                probe_state=lead['probe_state'],region_ids=deepcopy(regions),electrical_pin='unknown',electrical_connection='unknown'))
            for region in regions:
                require(region in region_members,'Missing pixel region')
                region_members[region].append(pid)
                edges.append(dict(port_id=pid,region_id=region,relation='probe-overlap',
                    multiplicity='unique-region' if len(regions)==1 else 'ambiguous-regions',electrical_connection='unknown'))
    ports.sort(key=lambda p:p['id']);edges.sort(key=lambda e:(e['port_id'],e['region_id']))
    require(len({p['id'] for p in ports})==len(ports),'Duplicate port identity')
    return dict(components=components,ports=ports,region_incidence=edges,
        shared_regions=[dict(region_id=rid,port_ids=sorted(members),electrical_connection='unknown')
            for rid,members in sorted(region_members.items()) if len(members)>=2],
        conflicts=conflicts,pixel_observation=observation,
        coverage=dict(components=len(components),ports=len(ports),
            unique_region_ports=sum(len(p['region_ids'])==1 for p in ports),
            ambiguous_region_ports=sum(len(p['region_ids'])>1 for p in ports),
            missing_region_ports=sum(not p['region_ids'] for p in ports),
            electrical_coverage='not-established'))


def build(root,resistor_id,capacitor_id,*,_locked=False):
    root=d_path(root)
    with eb.verification_scope(root,_locked=_locked):
        common.dependencies(root,[resistor_id,capacitor_id],True)
        r=resistors.resolve(root,resistor_id);c=capacitors.resolve(root,capacitor_id)
        for key in ('source_record_id','source_sha256','stroke_record_id','ocr_record_id','page','bbox_pdf'):
            require(r[key]==c[key],'Port graph inputs differ: '+key)
        symbol=symbols.build(root,r['stroke_record_id'],r['ocr_record_id'])
        stroke=raster.resolve(root,r['stroke_record_id']);source,pdf=eb.load_record(root,r['source_record_id'])
        with pymupdf.open(stream=limited_bytes(pdf,16*1024*1024),filetype='pdf') as doc:
            pix=doc[r['page']-1].get_pixmap(matrix=pymupdf.Matrix(2,2),clip=pymupdf.Rect(r['bbox_pdf']),colorspace=pymupdf.csGRAY,alpha=False)
            require(hashlib.sha256(pix.samples).hexdigest()==stroke['render']['samples_sha256'],'Port graph render differs')
            gray=np.frombuffer(pix.samples,np.uint8).reshape(pix.height,pix.width)
            result=compose(gray,[pix.x,pix.y],2,symbol,r,c)
        value=dict(schema_version=1,kind=ROLE,assessment='candidate-unreviewed',topology='not-extracted',design_use='not-authorized',
            source_record_id=source['record_id'],source_sha256=source['sha256'],stroke_record_id=r['stroke_record_id'],ocr_record_id=r['ocr_record_id'],
            resistor_record_id=resistor_id,capacitor_record_id=capacitor_id,page=r['page'],bbox_pdf=r['bbox_pdf'],**result,
            implementation=dict(provider_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
                symbol_provider_sha256=kb.file_digest(Path(symbols.__file__)),path_provider_sha256=kb.file_digest(Path(paths.__file__))),
            limits=['Joint masks are counterfactual: conflicting or missed bodies can invalidate pixel relations.',
                'Shared pixel regions and unique probes are not electrical net or pin identities.',
                'Crossings, remote labels, hidden pins, values, package mapping and independent topology labels remain unresolved.'])
        eb.configuration_validator(SCHEMA).validate(value)
        require(len(eb.encode(value))<=MAX_REPORT,'Port graph report byte budget exceeded')
        return value


def derive(root,resistor_id,capacitor_id):
    root=d_path(root);eb.require_write_scope(root)
    with kb.store_lock(root):
        value=build(root,resistor_id,capacitor_id,_locked=True);parent,_=eb.load_record(root,resistor_id)
        scratch=Path(__file__).resolve().parents[1]/'.runtime/temporary';scratch.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as tmp:
            p=Path(tmp)/'port-graph.json';p.write_bytes(eb.encode(value))
            rid=kb._add(root,p,'derived://'+ROLE+'/'+eb.identity(value),kind='pipeline-run',derived_from=resistor_id,
                license=parent['license'],metadata={'role':ROLE,'dependency_record_ids':[capacitor_id]})
    return dict(record_id=rid,coverage=value['coverage'],indexes='rebuild-required',design_use='not-authorized')


def resolve(root,rid):
    root=d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],True);record,p=eb.load_record(root,rid)
        value=common.parse_json(limited_bytes(p,MAX_REPORT),MAX_REPORT)
        require(record['kind']=='pipeline-run' and record.get('metadata')==dict(role=ROLE,dependency_record_ids=[value['capacitor_record_id']])
                and record['derived_from']==value['resistor_record_id'],'Port graph dependency mismatch')
        parent,_=eb.load_record(root,value['resistor_record_id'])
        require(record['license']==parent['license'],'Port graph license mismatch')
        expected=build(root,value['resistor_record_id'],value['capacitor_record_id'])
        require(eb.encode(value)==eb.encode(expected),'Port graph replay differs')
        return expected


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',type=Path,required=True)
    sub=p.add_subparsers(dest='command',required=True)
    d=sub.add_parser('derive');d.add_argument('--resistors',required=True);d.add_argument('--capacitors',required=True)
    r=sub.add_parser('resolve');r.add_argument('--record',required=True);r.add_argument('--out',type=Path,required=True)
    a=p.parse_args()
    if a.command=='derive':print(json.dumps(derive(a.root,a.resistors,a.capacitors)))
    else:
        out=d_path(a.out);require(not out.is_relative_to(d_path(a.root)),'Output outside authority required')
        value=resolve(a.root,a.record)
        with out.open('xb') as stream:stream.write(eb.encode(value))
        print(json.dumps(dict(state='resolved-pixel-port-graph',out=str(out))))


if __name__=='__main__':main()
