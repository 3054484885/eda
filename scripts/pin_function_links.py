"""Exact-name evidence links between replayed same-source pinout and paragraphs."""
from copy import deepcopy
import argparse
import json
from pathlib import Path

import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes
import library_pin_correspondence as lpc
import native_pinout as pinout
import pin_function_paragraphs as paragraphs
from package_pins import active_chain
from verify_jlceda_probe import require, same_json

ROOT=Path(__file__).resolve().parents[1]
SCHEMA=ROOT/'knowledge/schemas/pin-function-links-v1.schema.json'
MAX_BYTES=64*1024*1024


def _build(root,pinout_id,paragraph_id):
    pins=pinout.resolve(root,pinout_id)
    functions=paragraphs.resolve(root,paragraph_id)
    require(pins['source_record_id']==functions['source_record_id'] and
            pins['source_sha256']==functions['source_sha256'],'Same source revision required')
    rows=[]
    used=set()
    for index,pin in enumerate(pins['geometry']['rows']):
        matches=[i for i,b in enumerate(functions['blocks']) if pin['name'] is not None and b['name']==pin['name']]
        if pin['state']!='geometry-candidate':state='pin-withheld';matches=[]
        elif not matches:state='description-missing'
        elif len(matches)!=1 or functions['blocks'][matches[0]]['state']!='name-candidate':state='description-ambiguous'
        else:state='exact-name-candidate'
        if state=='exact-name-candidate':used.update(matches)
        rows.append(dict(pin_row=index,number=pin['number'],name=pin['name'],state=state,
                         paragraph_blocks=matches,applicability='not-evaluated'))
    # Unmatched functional candidates remain visible; absence is not a contradiction.
    unmatched=[i for i,b in enumerate(functions['blocks']) if b['name'] is not None and i not in used]
    deps={}
    for start in (pinout_id,paragraph_id):
        current=start
        while current is not None:
            record,_=eb.load_record(root,current)
            deps[current]={k:record[k] for k in ('record_id','sha256','kind','license')}
            current=record.get('derived_from')
    value=dict(schema_version=1,adapter='pin-function-links-v1',pinout_record_id=pinout_id,
               paragraph_record_id=paragraph_id,source_record_id=pins['source_record_id'],
               source_sha256=pins['source_sha256'],dependencies=[deps[k] for k in sorted(deps)],
               pinout=pins,paragraphs=functions,links=rows,unmatched_paragraph_blocks=unmatched,
               counts=dict(rows=len(rows),linked=sum(r['state']=='exact-name-candidate' for r in rows),
                           withheld=sum(r['state']!='exact-name-candidate' for r in rows)),
               implementation_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
               identity='same-source-only',applicability='not-evaluated',completeness='not-proven',design_use='not-authorized',
               limitations=[
                   'Exact name association only; not semantic function interpretation or package/variant applicability.',
                   'Same source revision is required; diagram scope remains caller-declared, not exact order-code identity.',
                   'Raw qualifiers, negation and NC remain uninterpreted; no name aliases or automatic connectivity.',
                   'Multiple physical numbers may link to the same function paragraph; no merging pins.',
                   'All unpaired pad, crop, paragraph and unmatched evidence remains in complete parent reports.',
                   'No independent labels, electrical verification, EDA design or completeness proof.',
               ])
    eb.configuration_validator(SCHEMA).validate(value)
    require(len(eb.encode(value))<=MAX_BYTES,'Link report byte budget exceeded')
    return deepcopy(value)


def build(root,pinout_id,paragraph_id):
    root=d_path(root)
    kb.checked_id(pinout_id);kb.checked_id(paragraph_id)
    with eb.verification_scope(root):return _build(root,pinout_id,paragraph_id)


def derive(root,pinout_id,paragraph_id):
    root=d_path(root)
    value=build(root,pinout_id,paragraph_id)
    rid=eb.save_artifact(root,value,f'run://pin-function-links-v1/{eb.identity(value)}','pipeline-run',pinout_id)
    return dict(record_id=rid,counts=value['counts'],design_use='not-authorized')


def resolve(root,record_id):
    root=d_path(root);kb.checked_id(record_id)
    with eb.verification_scope(root):
        active_chain(root,record_id)
        record,path=eb.load_record(root,record_id)
        require(record['kind']=='pipeline-run','Expected link pipeline-run')
        value=kb.read_json_from_bytes(limited_bytes(path,MAX_BYTES))
        eb.configuration_validator(SCHEMA).validate(value)
        require(record['derived_from']==value['pinout_record_id'],'Link parent mismatch')
        expected=_build(root,value['pinout_record_id'],value['paragraph_record_id'])
        require(same_json(value,expected),'Links differ from full current replay')
        return expected


def query(root,record_id,number):
    require(isinstance(number,str) and number.isascii() and number.isdecimal(),'Exact ASCII pin number required')
    report=resolve(root,record_id)
    return dict(record_id=record_id,report=report,matches=[r for r in report['links'] if r['number']==number],design_use='not-authorized')


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',required=True,type=Path)
    sub=p.add_subparsers(dest='command',required=True)
    a=sub.add_parser('derive');a.add_argument('--pinout',required=True);a.add_argument('--paragraphs',required=True)
    for name in ('resolve','query'):
        a=sub.add_parser(name);a.add_argument('--record',required=True);a.add_argument('--out',required=True,type=Path)
        if name=='query':a.add_argument('--number',required=True)
    a=p.parse_args()
    from jsonschema import ValidationError
    try:
        root=d_path(a.root)
        if a.command=='derive':result=derive(root,a.pinout,a.paragraphs)
        else:
            out=lpc.checked_output(root,d_path(a.out))
            require(not out.is_relative_to(root),'Output must stay outside explicit store')
            result=query(root,a.record,a.number) if a.command=='query' else resolve(root,a.record)
            out.parent.mkdir(parents=True,exist_ok=True)
            with out.open('xb') as stream:stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True,**result) if a.command=='derive' else dict(ok=True,design_use='not-authorized')))
        return 0
    except (ValueError,OSError,KeyError,TypeError,RuntimeError,RecursionError,ValidationError) as exc:
        print(json.dumps(dict(ok=False,error=str(exc)),ensure_ascii=True));return 1


if __name__=='__main__':raise SystemExit(main())
