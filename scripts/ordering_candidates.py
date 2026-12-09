"""Explicit-header ordering table candidates; exact codes, no suffix inference."""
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
import structure_chunks as sc
from package_pins import active_chain
from verify_jlceda_probe import require, same_json

ROOT=Path(__file__).resolve().parents[1]
SCHEMA=ROOT/'knowledge/schemas/ordering-candidates-v1.schema.json'
MAX_BYTES=32*1024*1024


def _propose(root,structure_id,request):
    eb.configuration_validator(SCHEMA).validate({'request':request})
    active_chain(root,structure_id)
    sr,sp=eb.load_record(root,structure_id);limited_bytes(sp,MAX_BYTES)
    doc,source=eb.load_structure(root,structure_id)
    rows=[];tables=[]
    for page in doc['pages']:
        for table in page['tables']:
            # Exact complete header match; no guessing columns from code suffixes.
            header=table.get('header')
            if not isinstance(header,dict) or header.get('names')!=request['headers']:continue
            tables.append(dict(page=page['page'],table=deepcopy(table)))
            body=table['rows']
            require(not table['header'].get('external') and body and body[0]==request['headers'],
                    'Internal header row must match selected headers')
            for row_index,cells in enumerate(body[1:],1):
                require(len(cells)==len(request['headers']),'Ordering row width mismatch')
                package=cells[request['package_column']]
                for column in request['code_columns']:
                    code=cells[column]
                    supported=isinstance(code,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9#._+/-]{0,127}',code) is not None
                    package_known=isinstance(package,str) and bool(package.strip()) and package==package.strip()
                    rows.append(dict(page=page['page'],block_id=table['id'],row=row_index,column=column,
                                     raw_cells=deepcopy(cells),code=code,package_description=package,
                                     state='ordering-candidate' if supported and package_known else 'unresolved',
                                     evidence=dict(structure_record_id=structure_id,page=page['page'],
                                                   block_id=table['id'],quote=sc.block_text(table))))
    counts=Counter(r['code'] for r in rows if r['state']=='ordering-candidate')
    for row in rows:
        if row['state']=='ordering-candidate' and counts[row['code']]>1:row['state']='duplicate-code'
    value=dict(schema_version=1,adapter='ordering-candidates-v1',request=deepcopy(request),
               structure_record_id=structure_id,structure_sha256=sr['sha256'],
               source_record_id=source['record_id'],source_sha256=source['sha256'],
               tables=tables,rows=rows,counts=dict(tables=len(tables),rows=len(rows),candidates=sum(r['state']=='ordering-candidate' for r in rows)),
               implementation_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
               applicability='not-evaluated',completeness='not-proven',design_use='not-authorized',
               limitations=[
                   'Caller selects exact complete headers and code/package columns; no automatic table semantics.',
                   'Exact codes only; suffixes, ranges, footnotes, aliases, base device and package codes not inferred.',
                   'Raw package description is not pinout scope, footprint identity or ordering applicability proof.',
                   'All matching table rows retained; duplicates withheld without merging or conflict resolution.',
                   'Unmatched tables and continuation headers may contain additional codes; no completeness claim.',
                   'No model, independent labels, current availability, price or design authorization.',
               ])
    eb.configuration_validator(SCHEMA).validate(value)
    require(len(eb.encode(value))<=MAX_BYTES,'Ordering report byte budget exceeded')
    return value


def propose(root,structure_id,request):
    root=d_path(root);kb.checked_id(structure_id)
    eb.configuration_validator(SCHEMA).validate({'request':request})
    require(len(set(request['code_columns']))==len(request['code_columns']),'Unique code columns required')
    require(request['package_column'] not in request['code_columns'],'Code and package columns must differ')
    require(all(0<=i<len(request['headers']) for i in request['code_columns']+[request['package_column']]),'Column outside header')
    with eb.verification_scope(root):return deepcopy(_propose(root,structure_id,request))


def derive(root,structure_id,request_path):
    root=d_path(root);request=kb.read_json_from_bytes(limited_bytes(d_path(request_path),65536))
    value=propose(root,structure_id,request)
    rid=eb.save_artifact(root,value,f'run://ordering-candidates-v1/{eb.identity(value)}','pipeline-run',structure_id)
    return dict(record_id=rid,counts=value['counts'],design_use='not-authorized')


def resolve(root,record_id):
    root=d_path(root);kb.checked_id(record_id)
    with eb.verification_scope(root):
        active_chain(root,record_id)
        record,path=eb.load_record(root,record_id)
        require(record['kind']=='pipeline-run','Expected ordering pipeline-run')
        value=kb.read_json_from_bytes(limited_bytes(path,MAX_BYTES))
        eb.configuration_validator(SCHEMA).validate(value)
        require('rows' in value,'Full ordering report required')
        require(record['derived_from']==value['structure_record_id'],'Ordering parent mismatch')
        expected=propose(root,value['structure_record_id'],value['request'])
        require(same_json(value,expected),'Ordering differs from full current replay')
        return expected


def query(root,record_id,code):
    require(isinstance(code,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9#._+/-]{0,127}',code),'Exact nonblank code required')
    value=resolve(root,record_id)
    return dict(record_id=record_id,report=value,matches=[r for r in value['rows'] if r['code']==code],
                applicability='not-evaluated',design_use='not-authorized')


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',required=True,type=Path)
    sub=p.add_subparsers(dest='command',required=True)
    a=sub.add_parser('derive');a.add_argument('--structure',required=True);a.add_argument('--request',required=True,type=Path)
    for name in ('resolve','query'):
        a=sub.add_parser(name);a.add_argument('--record',required=True);a.add_argument('--out',required=True,type=Path)
        if name=='query':a.add_argument('--code',required=True)
    a=p.parse_args()
    from jsonschema import ValidationError
    try:
        root=d_path(a.root)
        if a.command=='derive':result=derive(root,a.structure,a.request)
        else:
            out=lpc.checked_output(root,d_path(a.out));require(not out.is_relative_to(root),'Output must stay outside explicit store')
            result=query(root,a.record,a.code) if a.command=='query' else resolve(root,a.record)
            out.parent.mkdir(parents=True,exist_ok=True)
            with out.open('xb') as stream:stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True,**result) if a.command=='derive' else dict(ok=True,design_use='not-authorized')))
        return 0
    except (ValueError,OSError,KeyError,TypeError,RuntimeError,RecursionError,ValidationError) as exc:
        print(json.dumps(dict(ok=False,error=str(exc)),ensure_ascii=True));return 1


if __name__=='__main__':raise SystemExit(main())
