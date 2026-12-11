"""Bind explicit visual circuit candidates to a PDF region and compare native ENET pins."""
from __future__ import annotations
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import subprocess

import pymupdf
from jsonschema.exceptions import ValidationError
import evidence_base as eb
import enet_module_store as em
import kb
import library_page_store as common
import module_topology_compare as topology
from verify_jlceda_probe import require

ROOT=Path(__file__).resolve().parents[1]
SCHEMA=ROOT/'knowledge/schemas/reference-circuit-candidate-v1.schema.json'
PLAN=ROOT/'knowledge/schemas/reference-circuit-comparison-plan-v1.schema.json'
MAX_BYTES=4*1024*1024


def box(value,bounds):
    require(len(value)==4 and all(type(x) in (int,float) for x in value),'Numeric region required')
    require(bounds[0]<=value[0]<value[2]<=bounds[2] and bounds[1]<=value[1]<value[3]<=bounds[3],
            'Region must be nonempty and contained in its parent')


def validate(root,value,*,require_active=True):
    root=em.d_path(root)
    require(type(require_active) is bool,'Boolean history policy required')
    require(len(eb.encode(value))<=MAX_BYTES,'Reference candidate byte budget exceeded')
    eb.configuration_validator(SCHEMA).validate(value)
    require(type(value['schema_version']) is int and type(value['region']['page']) is int,'Integer version/page required')
    with eb.verification_scope(root):
        region=value['region'];common.dependencies(root,[region['source_record_id']],require_active)
        record,path=eb.load_record(root,region['source_record_id'])
        require(record['kind'] in ('document','datasheet') and record['derived_from'] is None,
                'Original PDF document source required')
        raw=em.limited_bytes(path,16*1024*1024)
        with pymupdf.open(stream=raw,filetype='pdf') as pdf:
            require(not pdf.needs_pass and 1<=region['page']<=len(pdf)<=256,'Bounded source page required')
            page=pdf[region['page']-1]
            # Rotated pages need a coordinate contract; do not silently normalize.
            require(page.rotation==0,'Unrotated PDF page required for explicit region v1')
            box(region['bbox'],[0,0,page.rect.width,page.rect.height])
            width=region['bbox'][2]-region['bbox'][0];height=region['bbox'][3]-region['bbox'][1]
            require((width+2)*(height+2)<=4*1024*1024,'Reference region pixel budget exceeded')
            crop=page.get_pixmap(matrix=pymupdf.Matrix(1,1),clip=pymupdf.Rect(region['bbox']),alpha=False)
            require(crop.width*crop.height<=4*1024*1024,'Reference region pixel budget exceeded')
            crop_sha=hashlib.sha256(crop.samples).hexdigest()
            shape=dict(width=crop.width,height=crop.height,channels=crop.n)
        seen=set();pin_count=0
        for component in value['components']:
            require(component['id'] not in seen,'Duplicate reference component')
            seen.add(component['id']);pins=set()
            for pin in component['pins']:
                require(pin['id'] not in pins,'Duplicate reference pin')
                pins.add(pin['id']);pin_count+=1
                box(pin['evidence_bbox'],region['bbox'])
        require(0<pin_count<=512,'Reference pin budget exceeded')
        return dict(candidate=deepcopy(value),source={k:deepcopy(record.get(k)) for k in common.DESCRIPTOR_KEYS},
            region_image=dict(samples_sha256=crop_sha,**shape,parser_version=pymupdf.VersionBind,
                              coordinate_system='PDF points, top-left, unrotated'),
            transcription_verification='not-established',design_use='not-authorized')


def ingest(root,path,uri):
    root=em.d_path(root);eb.require_write_scope(root)
    value=common.parse_json(em.limited_bytes(em.d_path(path),MAX_BYTES),MAX_BYTES)
    validate(root,value)
    # Persist exact candidate through the existing immutable object/record API.
    rid=eb.save_artifact(root,value,uri,'pipeline-run',value['region']['source_record_id'],
                         metadata={'role':'reference-circuit-candidate-v1'})
    return dict(record_id=rid,assessment='candidate-unreviewed',indexes='rebuild-required')


def resolve(root,rid,*,require_active=True):
    root=em.d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root,[rid],require_active)
        record,path=eb.load_record(root,rid)
        require(record['kind']=='pipeline-run' and record.get('metadata')=={'role':'reference-circuit-candidate-v1'},
                'Reference candidate record role required')
        value=common.parse_json(em.limited_bytes(path,MAX_BYTES),MAX_BYTES)
        result=validate(root,value,require_active=require_active)
        require(record['derived_from']==value['region']['source_record_id'],'Reference source parent mismatch')
        return dict(record_id=rid,license=record['license'],**result)


def compare(root,plan,*,require_active=True):
    root=em.d_path(root)
    require(type(require_active) is bool,'Boolean history policy required')
    require(len(eb.encode(plan))<=MAX_BYTES,'Reference comparison plan budget exceeded')
    eb.configuration_validator(PLAN).validate(plan)
    require(type(plan['schema_version']) is int,'Integer plan version required')
    with eb.verification_scope(root):
        common.dependencies(root,[plan['reference_record_id'],plan['target_record_id']],require_active)
        reference=resolve(root,plan['reference_record_id'],require_active=require_active)
        target=em.resolve_candidate(root,plan['target_record_id'],require_active=require_active)
        require(target['candidate']['schema_version']==2,'Observed ENET v2 target required')
        left={c['id']:c for c in reference['candidate']['components']}
        right={c['id']:c for c in target['candidate']['components']}
        seen_l=set();seen_r=set();rows=[];bindings=[];unmapped=[]
        for link in plan['components']:
            lc,rc=link['reference_component_id'],link['target_component_id']
            require(lc in left and lc not in seen_l and rc in right and rc not in seen_r,
                    'Unique existing component mapping required')
            seen_l.add(lc);seen_r.add(rc)
            lp={p['id']:p for p in left[lc]['pins']};rp={p['id']:p for p in right[rc]['pins']}
            ls=set();rs=set()
            for pair in link['pins']:
                a,b=pair['reference_pin_id'],pair['target_pin_id']
                require(a in lp and a not in ls and b in rp and b not in rs,'Unique existing pin mapping required')
                ls.add(a);rs.add(b);eid=str(len(rows))
                rows.append(dict(id=eid,reference_net=lp[a]['net'],target_net=rp[b]['net'] or None))
                bindings.append(dict(endpoint_id=eid,reference_component_id=lc,target_component_id=rc,
                                     reference=deepcopy(lp[a]),target=deepcopy(rp[b])))
            require(ls==set(lp),'Every transcribed reference pin must be mapped')
            unmapped.extend(dict(component_id=rc,pin=deepcopy(rp[pid])) for pid in rp if pid not in rs)
        require(seen_l==set(left) and seen_r==set(right),'Every selected component must be mapped')
        request=dict(schema_version=1,endpoints=rows)
        eb.configuration_validator(topology.REQUEST).validate(request)
        hashes=implementation()
        completed=subprocess.run([str(topology.KERNEL)],input=eb.encode(request),capture_output=True,
            cwd=ROOT,timeout=20,shell=False,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        require(completed.returncode==0 and not completed.stderr,'Fixed partition kernel failed')
        out=common.parse_json(completed.stdout,4*1024*1024)
        eb.configuration_validator(topology.RESPONSE).validate(out)
        unknown=[r['id'] for r in rows if r['reference_net'] is None or r['target_net'] is None]
        require(type(out['endpoint_count']) is int and out['endpoint_count']==len(rows) and
                type(out['compared_count']) is int and out['compared_count']==len(rows)-len(unknown) and
                out['unresolved_ids']==unknown,'Partition response coverage differs')
        require(out['state']==('different' if out['split_groups'] or out['merged_groups'] else 'unresolved' if unknown else 'equal'),
                'Partition response state differs')
        require(implementation()==hashes,'Reference comparison implementation changed')
        result=dict(schema_version=1,kind='reference-circuit-comparison-result',plan=deepcopy(plan),
            reference=reference,target=target,endpoint_bindings=bindings,kernel_request=request,topology=out,
            unmapped_target_pins=unmapped,coverage='partial-target' if unmapped else 'all-selected-export-pins',
            assessment='candidate-unreviewed',functional_ownership='not-established',operating_conditions='not-assessed',
            design_use='not-authorized',implementation=hashes,limitations=[
                'Explicit AI/developer visual transcription and mapping, not automatic recognition or human validation.',
                'Crop hash and containment prove location, not that the drawn wires support each transcribed net.',
                'Extra target terminals are fully listed; equal mapped topology never proves complete reference coverage.',
                'No MPN/value/pin-function/condition compatibility, host write, simulation or manufacturing acceptance.',
                'PIPE collects before size checks; budgets and timeout are not OS memory isolation.'])
        require(len(eb.encode(result))<=64*1024*1024,'Reference result budget exceeded')
        return result


def implementation():
    return dict(topology=topology.implementation(),provider=kb.file_digest(Path(__file__)),
                schema=kb.file_digest(SCHEMA),plan=kb.file_digest(PLAN),pdf_parser=pymupdf.VersionBind)


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',required=True,type=Path)
    sub=p.add_subparsers(dest='command',required=True)
    add=sub.add_parser('ingest');add.add_argument('--input',required=True,type=Path);add.add_argument('--uri',required=True)
    run=sub.add_parser('compare');run.add_argument('--plan',required=True,type=Path);run.add_argument('--output',required=True,type=Path);run.add_argument('--historical',action='store_true')
    export=sub.add_parser('resolve');export.add_argument('--record-id',required=True);export.add_argument('--output',required=True,type=Path)
    args=p.parse_args()
    try:
        root=em.d_path(args.root)
        if args.command=='ingest':result=ingest(root,args.input,args.uri)
        else:
            output=em.d_path(args.output)
            require(not output.is_relative_to(root) and not output.exists(),'New output outside authority store required')
            if args.command=='resolve':
                value=resolve(root,args.record_id)
            else:
                plan=common.parse_json(em.limited_bytes(em.d_path(args.plan),MAX_BYTES),MAX_BYTES)
                value=compare(root,plan,require_active=not args.historical)
            with output.open('xb') as f:f.write(eb.encode(value))
            result=(dict(record_id=value['record_id'],assessment=value['candidate']['assessment'],
                         transcription_verification=value['transcription_verification'],design_use=value['design_use'])
                    if args.command=='resolve' else
                    dict(topology=value['topology']['state'],coverage=value['coverage'],design_use=value['design_use']))
        print(json.dumps(dict(ok=True,**result)))
    except (ValueError,OSError,KeyError,TypeError,RuntimeError,RecursionError,ValidationError,subprocess.SubprocessError) as exc:
        print(json.dumps(dict(ok=False,error=type(exc).__name__,message=str(exc)[:512])));raise SystemExit(1) from None


if __name__=='__main__':main()
