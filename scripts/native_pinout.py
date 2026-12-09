"""Explicit-region native PDF side-pin geometry candidates, not design truth."""
from collections import Counter
from copy import deepcopy
import argparse
import json
from pathlib import Path
import re

import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes
import library_pin_correspondence as lpc
import native_stat_geometry as geom
from package_pins import active_chain
from verify_jlceda_probe import require, same_json

ROOT=Path(__file__).resolve().parents[1]
SCHEMA=ROOT/'knowledge/schemas/native-pinout-v1.schema.json'
MAX_BYTES=32*1024*1024
LIMITS=[
    'Caller-selected crop, number bands and tolerance; no diagram or package applicability discovery.',
    'Native horizontal words only; alignment is a geometry candidate, not semantic or electrical proof.',
    'Whole page words, clipped words, rejected numbers and unassigned crop words retained.',
    'Internal exposed pads, rotated text, split names and subscripts are not reconstructed.',
    'NC is text only, never connection permission; repeated names may refer to different numbers.',
    'No OCR, model, independent accuracy labels, completeness proof or design authorization.',
    'Byte/word budgets do not isolate native PDF parser CPU or memory usage.',
]


def contained(a,b):
    return b[0]<=a[0] and b[1]<=a[1] and a[2]<=b[2] and a[3]<=b[3]


def intersects(a,b):
    return a[0]<b[2] and b[0]<a[2] and a[1]<b[3] and b[1]<a[3]


def pair(words,request):
    """Pure bounded geometry; positional IDs refer to complete original page words."""
    geom.bounded_json(request)
    eb.configuration_validator(SCHEMA).validate({'request':request})
    require(len(words)<=20000,'Page word budget exceeded')
    for w in words:geom.checked_word(w)
    geom.bbox(request['crop'])
    left,right=request['left_band'],request['right_band']
    require(request['crop'][0]<=left[0]<left[1]<right[0]<right[1]<=request['crop'][2],
            'Ordered nonoverlapping number bands within crop required')
    full=[i for i,w in enumerate(words) if contained(w['bbox'],request['crop'])]
    clipped=[i for i,w in enumerate(words) if intersects(w['bbox'],request['crop']) and i not in full]
    rows=[]
    cy=lambda w:(w['bbox'][1]+w['bbox'][3])/2
    for side,band in [('left',left),('right',right)]:
        nums=[i for i in full if re.fullmatch('[0-9]+',words[i]['text']) and
              band[0]<=words[i]['bbox'][0] and words[i]['bbox'][2]<=band[1]]
        names=[i for i in full if re.fullmatch('[A-Z][A-Z0-9/]*',words[i]['text']) and
               (words[i]['bbox'][2]<band[0] if side=='left' else words[i]['bbox'][0]>band[1])]
        for n in nums:
            hits=[i for i in names if abs(cy(words[i])-cy(words[n]))<=request['tolerance']]
            reciprocal=[i for i in hits if sum(abs(cy(words[i])-cy(words[k]))<=request['tolerance'] for k in nums)==1]
            unique=len(hits)==len(reciprocal)==1
            rows.append(dict(number_word=n,name_candidates=hits,name_word=hits[0] if unique else None,
                             number=words[n]['text'],name=words[hits[0]]['text'] if unique else None,
                             side=side,state='geometry-candidate' if unique else 'unresolved-alignment'))
    counts=Counter(row['number'] for row in rows)
    for row in rows:
        if counts[row['number']]>1:
            row.update(state='duplicate-number',name_word=None,name=None)
        elif clipped:
            row.update(state='crop-clips-words',name_word=None,name=None)
    used={i for row in rows if row['state']=='geometry-candidate' for i in (row['number_word'],row['name_word'])}
    return dict(rows=rows,crop_words=full,clipped_words=clipped,
                unassigned_words=[i for i in full if i not in used],
                counts=dict(rows=len(rows),candidates=sum(r['state']=='geometry-candidate' for r in rows),
                            withheld=sum(r['state']!='geometry-candidate' for r in rows)),
                exposed_pads='not-paired',completeness='not-proven',design_use='not-authorized')


def _propose(root,structure_id,request):
    import pymupdf
    geom.bounded_json(request)
    eb.configuration_validator(SCHEMA).validate({'request':request})
    active_chain(root,structure_id)
    sr,sp=eb.load_record(root,structure_id)
    limited_bytes(sp,MAX_BYTES)
    doc,source=eb.load_structure(root,structure_id)
    require(doc['schema_version']==2 and doc.get('coordinates')=='PDF points; unrotated page; top-left origin; page is 1-based',
            'Structure v2 and unrotated PDF points required')
    require(doc.get('pipeline',{}).get('pymupdf')==pymupdf.VersionBind,'Structure parser version mismatch')
    require(sr['license']==source['license'],'Structure/source license mismatch')
    _,path=eb.load_record(root,source['record_id'])
    raw=limited_bytes(path,MAX_BYTES)
    require(raw.startswith(b'%PDF'),'Original PDF bytes required')
    pages=[p for p in doc['pages'] if p['page']==request['page']]
    require(len(pages)==1,'Requested page missing or ambiguous')
    with pymupdf.open(stream=raw,filetype='pdf') as pdf:
        require(not pdf.needs_pass and len(pdf)==len(doc['pages']),'PDF encryption or page coverage unsupported')
        page=pdf[request['page']-1]
        require(page.rotation==0,'Rotated pages unsupported by pinout v1')
        require(contained(request['crop'],[0,0,page.rect.width,page.rect.height]),'Crop outside page')
        words=[geom.word(w) for w in page.get_text('words')]
    value=dict(request=deepcopy(request),schema_version=1,adapter='native-pinout-v1',
               structure_record_id=structure_id,structure_sha256=sr['sha256'],
               source_record_id=source['record_id'],source_sha256=source['sha256'],
               page_context=deepcopy(pages[0]),words=words,pymupdf=pymupdf.VersionBind,
               scope_identity='caller-declared-not-authenticated',
               implementation={k:kb.file_digest(p) for k,p in dict(provider=Path(__file__),geometry=Path(geom.__file__),schema=SCHEMA).items()},
               geometry=pair(words,request),limitations=list(LIMITS))
    eb.configuration_validator(SCHEMA).validate(value)
    require(len(eb.encode(value))<=MAX_BYTES,'Pinout report byte budget exceeded')
    return value


def propose(root,structure_id,request):
    root=d_path(root);kb.checked_id(structure_id)
    with eb.verification_scope(root):return deepcopy(_propose(root,structure_id,request))


def derive(root,structure_id,request_path):
    root=d_path(root)
    request=kb.read_json_from_bytes(limited_bytes(d_path(request_path),65536))
    value=propose(root,structure_id,request)
    rid=eb.save_artifact(root,value,f'run://native-pinout-v1/{eb.identity(value)}','pipeline-run',structure_id)
    return dict(record_id=rid,counts=value['geometry']['counts'],design_use='not-authorized')


def resolve(root,record_id):
    root=d_path(root);kb.checked_id(record_id)
    with eb.verification_scope(root):
        active_chain(root,record_id)
        record,path=eb.load_record(root,record_id)
        require(record['kind']=='pipeline-run','Expected pinout pipeline-run')
        value=kb.read_json_from_bytes(limited_bytes(path,MAX_BYTES))
        eb.configuration_validator(SCHEMA).validate(value)
        require('geometry' in value,'Full pinout report required')
        require(record['derived_from']==value['structure_record_id'],'Pinout parent mismatch')
        expected=_propose(root,value['structure_record_id'],value['request'])
        require(same_json(value,expected),'Pinout differs from full current replay')
        return expected


def query(root,record_id,number):
    require(isinstance(number,str) and re.fullmatch('[0-9]+',number),'Exact ASCII pin number required')
    value=resolve(root,record_id)
    return dict(record_id=record_id,report=value,matches=[r for r in value['geometry']['rows'] if r['number']==number],design_use='not-authorized')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',required=True,type=Path)
    sub=parser.add_subparsers(dest='command',required=True)
    add=sub.add_parser('derive');add.add_argument('--structure',required=True);add.add_argument('--request',required=True,type=Path)
    for name in ('resolve','query'):
        p=sub.add_parser(name);p.add_argument('--record',required=True);p.add_argument('--out',required=True,type=Path)
        if name=='query':p.add_argument('--number',required=True)
    args=parser.parse_args()
    from jsonschema import ValidationError
    try:
        root=d_path(args.root)
        if args.command=='derive':result=derive(root,args.structure,args.request)
        else:
            output=lpc.checked_output(root,d_path(args.out))
            require(not output.is_relative_to(root),'Output must stay outside explicit store')
            result=query(root,args.record,args.number) if args.command=='query' else resolve(root,args.record)
            output.parent.mkdir(parents=True,exist_ok=True)
            with output.open('xb') as stream:stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True,**result) if args.command=='derive' else dict(ok=True,design_use='not-authorized')))
        return 0
    except (ValueError,OSError,KeyError,TypeError,RecursionError,RuntimeError,ValidationError) as exc:
        print(json.dumps(dict(ok=False,error=str(exc)),ensure_ascii=True));return 1


if __name__=='__main__':raise SystemExit(main())
