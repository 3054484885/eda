"""Associate peripheral evidence with literal native placement by exact Unique ID."""
from __future__ import annotations
import argparse
from copy import deepcopy
import os
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

import evidence_base as eb
import enet_module_store as em
import kb
import library_page_store as common
import module_peripheral_candidates as peripheral
from verify_jlceda_probe import require

CLI = common.ROOT/'adapters/jlceda/build/native-component-placement-cli.js'
PROVIDERS = ('native-component-placement-cli.js','native-component-placement.js',
             'native-schematic-inventory-v2.js','native-static-archive-v3.js',
             'native-static-archive-v2.js','native-records.js','probe.js')


def implementation():
    node = shutil.which('node');require(node is not None,'Node runtime required')
    node = Path(node).resolve()
    files = {name:CLI.parent/name for name in PROVIDERS}
    files.update(provider=Path(__file__),peripheral=Path(peripheral.__file__),
                 unicode=common.ROOT/'knowledge/config/jlceda-native-uppercase-v17.json')
    hashes = {name:kb.file_digest(path) for name,path in files.items()}
    hashes['node-executable'] = kb.file_digest(node)
    return node,hashes


def build(root, plan, *, require_active=True):
    root=em.d_path(root)
    require(type(require_active) is bool,'Active/history policy must be boolean')
    require(type(plan) is dict and set(plan)=={'schema_version','kind','peripheral_plan','source_record_id','page_uuid'},
            'Exact placement context plan keys required')
    require(type(plan['schema_version']) is int and plan['schema_version']==1 and
            plan['kind']=='module-placement-context','Explicit placement context v1 required')
    page=plan['page_uuid']
    require(type(page) is str and page.strip() and len(page.encode('utf-8'))<=2048,'Exact bounded page identity required')
    require(len(eb.encode(plan))<=peripheral.MAX_PLAN,'Plan byte budget exceeded')
    with eb.verification_scope(root):
        common.dependencies(root,[plan['source_record_id']],require_active)
        discovery=peripheral.build(root,plan['peripheral_plan'],require_active=require_active)
        record,path=eb.load_record(root,plan['source_record_id'])
        require(record['kind']=='pipeline-run','Native source must be non-searchable pipeline-run')
        source=em.limited_bytes(path,common.MAX_SOURCE);source.decode('utf-8')
        node,hashes=implementation()
        with tempfile.TemporaryDirectory(dir=common.temporary_root()) as temp:
            input_path=Path(temp)/'source.epru';input_path.write_bytes(source)
            completed=subprocess.run([str(node),str(CLI),'--input',str(input_path),'--page-uuid',page],
                cwd=common.ROOT,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                timeout=45,shell=False,env={k:v for k,v in os.environ.items() if k.upper() not in {'NODE_OPTIONS','NODE_PATH'}},
                creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        require(completed.returncode==0 and not completed.stderr.strip(),'Fixed placement observer failed')
        observed=common.parse_json(completed.stdout,common.MAX_REPORT)
        require(observed.get('kind')=='jlceda-native-component-placement' and
                type(observed.get('schema_version')) is int and observed['schema_version']==1 and
                observed.get('source_sha256')==record['sha256'] and observed.get('selection')=={'page_uuid':page},
                'Placement observer source/profile mismatch')
        require(implementation()[1]==hashes,'Placement implementation changed during observation')
        wanted=set(discovery['seed_component_ids'])
        wanted.update(r['component']['id'] for p in discovery['pairs'] for r in p['candidates'])
        rows=[]
        for cid in sorted(wanted):
            matches=[]
            for component in observed['components']:
                attrs=[a for a in component['attributes'] if a['key']=='Unique ID']
                if len(attrs)==1 and attrs[0]['value_state']=='present' and attrs[0]['value']==cid:
                    matches.append(deepcopy(component))
            rows.append(dict(enet_component_id=cid,state='unique-id-candidate' if len(matches)==1 else
                'missing' if not matches else 'ambiguous',matches=matches,ownership='not-established'))
        result=dict(schema_version=1,kind='module-placement-context-result',plan=deepcopy(plan),
            discovery=discovery,native_source={k:deepcopy(record.get(k)) for k in common.DESCRIPTOR_KEYS},
            native_observation=observed,associations=rows,implementation=hashes,
            summary=dict(requested=len(rows),unique=sum(r['state']=='unique-id-candidate' for r in rows),
                         missing=sum(r['state']=='missing' for r in rows),ambiguous=sum(r['state']=='ambiguous' for r in rows)),
            association_scope='Exact caller-supplied cross-source Unique ID only; not project synchronization proof',
            geometry_interpretation='not-established',functional_ownership='not-established',design_use='not-authorized')
        require(len(eb.encode(result))<=common.MAX_PACKET,'Placement context output budget exceeded')
        return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',required=True,type=Path)
    parser.add_argument('--plan',required=True,type=Path)
    parser.add_argument('--output',required=True,type=Path)
    parser.add_argument('--historical',action='store_true')
    args=parser.parse_args()
    try:
        root,output=em.d_path(args.root),em.d_path(args.output)
        require(not output.exists(),'Output already exists')
        require(not output.is_relative_to(root),'Output must be outside authority store')
        plan=common.parse_json(em.limited_bytes(em.d_path(args.plan),peripheral.MAX_PLAN),peripheral.MAX_PLAN)
        result=build(root,plan,require_active=not args.historical)
        with output.open('xb') as stream:stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True,summary=result['summary'],design_use=result['design_use'])))
    except (ValueError,OSError,KeyError,TypeError,RecursionError,subprocess.SubprocessError) as exc:
        print(json.dumps(dict(ok=False,error=type(exc).__name__,message=str(exc)[:512])))
        raise SystemExit(1) from None


if __name__=='__main__':main()
