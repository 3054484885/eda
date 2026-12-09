"""Source-supported diagram labels and exposed-pad candidates, not order applicability."""
from copy import deepcopy
import argparse
import json
from pathlib import Path
import re

import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes
import library_pin_correspondence as lpc
import native_pinout as pinout
from package_pins import active_chain
from verify_jlceda_probe import require, same_json

ROOT=Path(__file__).resolve().parents[1]
SCHEMA=ROOT/'knowledge/schemas/pinout-scope-v1.schema.json'
MAX_BYTES=64*1024*1024
ROLES=('device_block_id','package_block_id','pad_statement_block_id','pad_label_block_id')


def spaces(text):
    return ' '.join(text.split())


def selected_block(pins,block_id):
    """A structure quote must also agree with original native words at that location."""
    if block_id is None:return None
    hits=[b for b in pins['page_context']['blocks'] if b['id']==block_id]
    require(len(hits)==1 and hits[0]['type']=='text','Unique text block on pinout page required')
    block=hits[0]
    require(pinout.contained(block['bbox'],pins['request']['crop']),'Selected block outside pinout crop')
    x0,y0,x1,y1=block['bbox']
    # Structure coordinates are rounded to .001 PDF point by the parser.
    box=[x0-.01,y0-.01,x1+.01,y1+.01]
    ids=[i for i,w in enumerate(pins['words']) if pinout.contained(w['bbox'],box)]
    text=' '.join(pins['words'][i]['text'] for i in ids)
    return dict(block=deepcopy(block),word_ids=ids,
                native_text_supported=bool(ids) and spaces(text)==spaces(block['text']),
                evidence=dict(structure_record_id=pins['structure_record_id'],page=pins['request']['page'],
                              block_id=block_id,quote=block['text']))


def interpret(pins,request):
    eb.configuration_validator(SCHEMA).validate({'request':request})
    chosen={key:selected_block(pins,request[key]) for key in ROLES}
    def text(key):
        b=chosen[key]
        return b['block']['text'] if b and b['native_text_supported'] else None
    labels=text('device_block_id')
    lines=[s.strip() for s in labels.splitlines() if s.strip()] if labels else []
    devices=[]
    if lines and lines[1:] in ([],['TOP VIEW']) and re.fullmatch(r'[A-Z0-9][A-Z0-9.+-]*(?:/[A-Z0-9][A-Z0-9.+-]*)*',lines[0]):
        devices=lines[0].split('/')
    package=text('package_block_id')
    lines=[s.strip() for s in package.splitlines() if s.strip()] if package else []
    tag=re.fullmatch(r'([A-Z][A-Z0-9]*) PACKAGE',lines[0]) if lines else None
    lead=re.fullmatch(r'([1-9][0-9]{0,2})-LEAD (.+)',lines[1]) if len(lines)>=2 else None
    package_ok=bool(tag and lead and int(lead[1])<=512)
    package_info=dict(state='caption-candidate' if package_ok else 'unresolved',
                      label=tag[1] if package_ok else None,
                      lead_count=int(lead[1]) if package_ok else None,
                      description=lines[1] if package_ok else None)
    statement=text('pad_statement_block_id')
    claims=re.findall(r'(?:^|\n)EXPOSED PAD \(PIN ([1-9][0-9]{0,2})\) IS ([A-Z][A-Z0-9/]*)(?=[,.\n]|$)',statement or '')
    label=text('pad_label_block_id')
    pad_lines=[s.strip() for s in label.splitlines() if s.strip()] if label else []
    number=pad_lines[0] if len(pad_lines)==2 and re.fullmatch(r'[1-9][0-9]{0,2}',pad_lines[0]) else None
    name=pad_lines[1] if number is not None and re.fullmatch(r'[A-Z][A-Z0-9/]*',pad_lines[1]) else None
    state='unresolved'
    if len(claims)>1:state='ambiguous-caption'
    elif len(claims)==1 and number and name:
        block=chosen['pad_label_block_id']['block']
        internal=pins['request']['left_band'][1]<=block['bbox'][0] and block['bbox'][2]<=pins['request']['right_band'][0]
        if not internal:state='label-outside-interior'
        elif claims[0]!=(number,name):state='caption-label-conflict'
        elif any(row['number']==number for row in pins['geometry']['rows']):state='side-number-collision'
        elif pins['geometry']['clipped_words']:state='crop-clipped'
        else:state='pad-caption-label-candidate'
    pad=dict(state=state,number=number,name=name,caption_claims=[dict(number=n,name=s) for n,s in claims])
    inventory=[dict(role='side-lead',number=p['number'],name=p['name'],state=p['state'],
                    parent_row=i) for i,p in enumerate(pins['geometry']['rows'])]
    if state=='pad-caption-label-candidate':
        inventory.append(dict(role='exposed-pad',number=number,name=name,state=state,parent_row=None))
    side=pins['geometry']['rows']
    sequence='package-unresolved'
    if package_ok:
        if pins['geometry']['clipped_words']:sequence='crop-clipped'
        elif any(r['state']!='geometry-candidate' for r in side):sequence='side-pins-withheld'
        elif len(side)!=package_info['lead_count'] or {r['number'] for r in side}!={str(i) for i in range(1,package_info['lead_count']+1)}:
            sequence='caption-sequence-mismatch'
        else:sequence='caption-sequence-candidate'
    return dict(selected_blocks=chosen,device_labels=devices,
                device_state='label-candidate' if devices else 'unresolved',package=package_info,
                exposed_pad=pad,side_sequence=sequence,inventory=inventory,
                counts=dict(side_rows=len(side),exposed_pad_candidates=int(state=='pad-caption-label-candidate'),
                            inventory_rows=len(inventory)),
                applicability='not-evaluated',completeness='not-proven',design_use='not-authorized')


def _build(root,pinout_id,request):
    pins=pinout.resolve(root,pinout_id)
    interpreted=interpret(pins,request)
    value=dict(schema_version=1,adapter='pinout-scope-v1',request=deepcopy(request),
               pinout_record_id=pinout_id,source_record_id=pins['source_record_id'],
               source_sha256=pins['source_sha256'],pinout=pins,scope=interpreted,
               implementation_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
               limitations=[
                   'Caller selects blocks inside one existing crop; diagram grouping is not independently authenticated.',
                   'Selected structure text must agree with native words at its bbox; this is not semantic proof.',
                   'Device labels and package captions are candidates, not exact order-code or footprint identity.',
                   'Only explicit EXPOSED PAD (PIN n) IS NAME plus a matching internal two-line label is supported.',
                   'Number sequence agreement is structural, not proof of inventory completeness or electrical correctness.',
                   'No automatic figure discovery, OCR, aliases, variant expansion, ordering applicability or design authorization.',
               ])
    eb.configuration_validator(SCHEMA).validate(value)
    require(len(eb.encode(value))<=MAX_BYTES,'Scope report byte budget exceeded')
    return value


def build(root,pinout_id,request):
    root=d_path(root);kb.checked_id(pinout_id)
    eb.configuration_validator(SCHEMA).validate({'request':request})
    with eb.verification_scope(root):return deepcopy(_build(root,pinout_id,request))


def derive(root,pinout_id,request_path):
    root=d_path(root)
    request=kb.read_json_from_bytes(limited_bytes(d_path(request_path),65536))
    value=build(root,pinout_id,request)
    rid=eb.save_artifact(root,value,f'run://pinout-scope-v1/{eb.identity(value)}','pipeline-run',pinout_id)
    return dict(record_id=rid,counts=value['scope']['counts'],design_use='not-authorized')


def resolve(root,record_id):
    root=d_path(root);kb.checked_id(record_id)
    with eb.verification_scope(root):
        active_chain(root,record_id)
        record,path=eb.load_record(root,record_id)
        require(record['kind']=='pipeline-run','Expected scope pipeline-run')
        value=kb.read_json_from_bytes(limited_bytes(path,MAX_BYTES))
        eb.configuration_validator(SCHEMA).validate(value)
        require('scope' in value,'Full scope report required')
        require(record['derived_from']==value['pinout_record_id'],'Scope parent mismatch')
        expected=_build(root,value['pinout_record_id'],value['request'])
        require(same_json(value,expected),'Scope differs from full current replay')
        return expected


def query(root,record_id,number):
    require(isinstance(number,str) and re.fullmatch(r'[0-9]+',number),'Exact ASCII pin number required')
    value=resolve(root,record_id)
    return dict(record_id=record_id,report=value,
                matches=[r for r in value['scope']['inventory'] if r['number']==number],design_use='not-authorized')


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',required=True,type=Path)
    sub=p.add_subparsers(dest='command',required=True)
    a=sub.add_parser('derive');a.add_argument('--pinout',required=True);a.add_argument('--request',required=True,type=Path)
    for name in ('resolve','query'):
        a=sub.add_parser(name);a.add_argument('--record',required=True);a.add_argument('--out',required=True,type=Path)
        if name=='query':a.add_argument('--number',required=True)
    a=p.parse_args()
    from jsonschema import ValidationError
    try:
        root=d_path(a.root)
        if a.command=='derive':result=derive(root,a.pinout,a.request)
        else:
            out=lpc.checked_output(root,d_path(a.out));require(not out.is_relative_to(root),'Output must stay outside explicit store')
            result=query(root,a.record,a.number) if a.command=='query' else resolve(root,a.record)
            out.parent.mkdir(parents=True,exist_ok=True)
            with out.open('xb') as stream:stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True,**result) if a.command=='derive' else dict(ok=True,design_use='not-authorized')))
        return 0
    except (ValueError,OSError,KeyError,TypeError,RuntimeError,RecursionError,ValidationError) as exc:
        print(json.dumps(dict(ok=False,error=str(exc)),ensure_ascii=True));return 1


if __name__=='__main__':raise SystemExit(main())
