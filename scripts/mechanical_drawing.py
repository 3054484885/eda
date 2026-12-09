"""Trace catalog-linked mechanical PDFs to exact drawing references in a datasheet."""
from copy import deepcopy
from pathlib import Path
import argparse
import json
import re

import pymupdf
import catalog_packages as catalog
import evidence_base as eb
import kb
from enet_module_store import d_path,limited_bytes
import library_pin_correspondence as lpc
from package_pins import active_chain
from verify_jlceda_probe import require,same_json

ROOT=Path(__file__).resolve().parents[1]
SCHEMA=ROOT/'knowledge/schemas/mechanical-drawing-v1.schema.json'
REFERENCE=re.compile(r'^\(Reference LTC DWG # (\d{2}-\d{2}-\d{4}) Rev ([A-Za-z0-9Ø]+)\)$')


def references(path):
    raw=limited_bytes(path,64*1024*1024)
    pages=[];found=[]
    with pymupdf.open(stream=raw,filetype='pdf') as doc:
        require(not doc.needs_pass and 0<len(doc)<=256,'Unencrypted bounded PDF required')
        for i,page in enumerate(doc):
            text=page.get_text();words=page.get_text('words')
            require(len(text)<=1024*1024 and len(words)<=100000,'PDF text budget exceeded')
            lines=text.splitlines()
            # Only an explicit standalone manufacturer reference is interpreted.
            for j,line in enumerate(lines):
                match=REFERENCE.fullmatch(line.strip())
                if match:
                    found.append(dict(page=i+1,line=j,quote=line,number=match[1],revision=match[2]))
            pages.append(dict(page=i+1,width=page.rect.width,height=page.rect.height,text=text,
                              words=[dict(text=w[4],bbox=list(w[:4]),block=w[5],line=w[6],word=w[7]) for w in words]))
    return dict(pages=pages,references=found)


def _build(root,catalog_id,code,drawing_source_id):
    selected=catalog.query(root,catalog_id,code)
    require(len(selected['joins'])==1 and selected['joins'][0]['state']=='exact-code-link-candidate',
            'Unique exact ordering/catalog join required')
    rows=selected['catalog_matches'];require(len(rows)==1,'Unique catalog row required')
    link=rows[0]['drawing_links'][0]
    active_chain(root,drawing_source_id)
    source,path=eb.load_record(root,drawing_source_id)
    require(source['derived_from'] is None and source['kind']=='document','Original mechanical document source required')
    require(source['source_uri']==link['url'],'Mechanical source URI differs from archived catalog link')
    # Both source identities are retained; reference equality does not prove geometric equality.
    datasheet_id=selected['report']['ordering']['source_record_id']
    _,datasheet=eb.load_record(root,datasheet_id)
    drawing=references(path);manual=references(datasheet)
    refs=drawing['references'];links=[]
    for r in refs:
        hits=[m for m in manual['references'] if (m['number'],m['revision'])==(r['number'],r['revision'])]
        links.append(dict(drawing_reference=deepcopy(r),datasheet_references=deepcopy(hits),
                          state='unique-reference-candidate' if len(hits)==1 else 'reference-missing' if not hits else 'reference-ambiguous'))
    state='unique-reference-candidate' if len(refs)==1 and links[0]['state']=='unique-reference-candidate' else 'withheld'
    deps={d['record_id']:deepcopy(d) for d in selected['report']['dependencies']}
    for rid in (catalog_id,drawing_source_id):
        r,_=eb.load_record(root,rid);deps[rid]={k:r[k] for k in ('record_id','sha256','kind','license')}
    value=dict(schema_version=1,adapter='mechanical-drawing-v1',catalog_record_id=catalog_id,code=code,
               drawing_source_record_id=drawing_source_id,drawing_source_sha256=source['sha256'],
               datasheet_source_record_id=datasheet_id,catalog=selected['report'],catalog_row=rows[0],
               drawing=drawing,datasheet=manual,reference_links=links,state=state,
               dependencies=[deps[k] for k in sorted(deps)],parser_version=pymupdf.VersionBind,
               implementation_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
               applicability='not-evaluated',geometry='not-compared',design_use='not-authorized',
               limitations=[
                   'Exact catalog URI is importer-declared; neither publisher identity nor capture time is authenticated.',
                   'Standalone native LTC reference syntax only; no OCR, reference aliases or diagram dimensions interpreted.',
                   'Full native text/words retained; a matching number and revision is not matching geometry or a validated land pattern.',
                   'No mapping to electrical pinout, package aliases, symbol pads, electrical variants or host assets.',
                   'Seen development evidence only; not an independent accuracy or manufacturing acceptance result.',
               ])
    eb.configuration_validator(SCHEMA).validate(value)
    require(len(eb.encode(value))<=64*1024*1024,'Mechanical report byte budget exceeded')
    return value


def build(root,catalog_id,code,drawing_source_id):
    root=d_path(root);kb.checked_id(catalog_id);kb.checked_id(drawing_source_id)
    with eb.verification_scope(root):return deepcopy(_build(root,catalog_id,code,drawing_source_id))


def derive(root,catalog_id,code,drawing_source_id):
    root=d_path(root);value=build(root,catalog_id,code,drawing_source_id)
    rid=eb.save_artifact(root,value,f'run://mechanical-drawing-v1/{eb.identity(value)}','pipeline-run',catalog_id)
    return dict(record_id=rid,state=value['state'],design_use='not-authorized')


def resolve(root,record_id):
    root=d_path(root);kb.checked_id(record_id)
    with eb.verification_scope(root):
        active_chain(root,record_id)
        r,path=eb.load_record(root,record_id);require(r['kind']=='pipeline-run','Mechanical pipeline-run required')
        v=kb.read_json_from_bytes(limited_bytes(path,64*1024*1024));eb.configuration_validator(SCHEMA).validate(v)
        require(r['derived_from']==v['catalog_record_id'],'Mechanical parent mismatch')
        expected=_build(root,v['catalog_record_id'],v['code'],v['drawing_source_record_id'])
        require(same_json(v,expected),'Mechanical report differs from full current replay')
        return expected


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',required=True,type=Path)
    sub=p.add_subparsers(dest='command',required=True)
    a=sub.add_parser('derive');a.add_argument('--catalog',required=True);a.add_argument('--code',required=True);a.add_argument('--source',required=True)
    a=sub.add_parser('resolve');a.add_argument('--record',required=True);a.add_argument('--out',required=True,type=Path)
    a=p.parse_args()
    from jsonschema import ValidationError
    try:
        root=d_path(a.root)
        if a.command=='derive':result=derive(root,a.catalog,a.code,a.source)
        else:
            out=lpc.checked_output(root,d_path(a.out));require(not out.is_relative_to(root),'Output must stay outside store')
            value=resolve(root,a.record);out.parent.mkdir(parents=True,exist_ok=True)
            with out.open('xb') as f:f.write(eb.encode(value))
            result=dict(state=value['state'],design_use='not-authorized')
        print(json.dumps(dict(ok=True,**result)));return 0
    except (ValueError,OSError,KeyError,TypeError,RuntimeError,ValidationError) as exc:
        print(json.dumps(dict(ok=False,error=str(exc)),ensure_ascii=True));return 1


if __name__=='__main__':raise SystemExit(main())
