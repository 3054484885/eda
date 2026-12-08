"""Actual optimized synthetic CLI association/restore chain, without model or EDA invocation."""
import argparse
import copy
import json
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
from enet_module_store import d_path
from verify_jlceda_probe import ROOT, require, strict_loads, same_json


def run_chain(run_dir):
    run=d_path(run_dir)
    require(run.is_relative_to((ROOT/'.runtime').resolve()) and not run.exists(),'Fresh checkout .runtime required')
    run.mkdir(parents=True)
    # Shared explicit developer-authored fixture: actual PDF parsing, not model output or blind labels.
    sys.path.insert(0,str(ROOT/'tests'))
    from test_module_evidence import create_fixture
    fixture=create_fixture(run)
    root=fixture['root']
    commands=[]
    def invoke(script,store,*args,success=True):
        command=[sys.executable,'-O',str(ROOT/'scripts'/script),'--root',str(store),*map(str,args)]
        result=subprocess.run(command,cwd=ROOT,capture_output=True,text=True,encoding='utf-8',timeout=60)
        commands.append(dict(script=script,arguments=list(map(str,args)),returncode=result.returncode,
                             stdout=result.stdout,stderr=result.stderr,expected_success=success))
        (run/'commands.json').write_bytes(eb.encode(commands))
        require((result.returncode==0)==success,'Unexpected CLI outcome: '+script)
        return strict_loads(result.stdout) if success else None
    invoke('evidence_base.py',root,'index')
    units_before=eb.evaluation_snapshot(root)['units']
    packet=invoke('module_evidence.py',root,'build','--plan',fixture['plan_path'])
    require(packet['associations'][0]['association_state']=='exact-identities','Exact comparison failed')
    unit=packet['associations'][0]['field_unit']
    require(unit['field']['value']==5 and unit['field']['unit']=='V' and unit['field']['category']=='recommended','Field values/categories changed')
    require(unit['field']['conditions']=={'temperature':'25 degC'} and len(unit['supports'])==2,'Support/condition lost')
    require(unit['supports'][0]['page']==1 and '5 V' in unit['supports'][0]['quote'],'Original quote lost')
    require(unit['review_authentication']=='unverified' and packet['assessment']=='candidate-unreviewed','Review state upgraded')
    require(packet['coverage']['unlinked_component_ids']==['unlinked'],'Incomplete coverage hidden')
    ids=invoke('module_evidence.py',root,'import','--plan',fixture['plan_path'])
    before=invoke('module_evidence.py',root,'resolve','--record',ids['packet_record_id'])
    require(same_json(packet,before['packet']),'Archived packet changed')
    count=len(list((root/'records').glob('*.json')))
    for changes in ({'field_index':999},{'pin_id':'1'},{'component_id':'missing'}):
        invalid=copy.deepcopy(fixture['plan']);invalid['links'][0].update(changes)
        path=run/('invalid-'+str(len(commands))+'.json');path.write_bytes(eb.encode(invalid))
        invoke('module_evidence.py',root,'import','--plan',path,success=False)
    require(len(list((root/'records').glob('*.json')))==count,'Invalid plan wrote records')
    conflict=copy.deepcopy(fixture['plan']);conflict['links'][0]['identity_properties']['package']='MPN'
    path=run/'conflict.json';path.write_bytes(eb.encode(conflict))
    require(invoke('module_evidence.py',root,'build','--plan',path)['associations'][0]['association_state']=='identity-conflict','Conflict hidden')
    unknown=copy.deepcopy(fixture['plan']);unknown['links'][0]['identity_properties']['package']=None
    path=run/'unknown.json';path.write_bytes(eb.encode(unknown))
    require(invoke('module_evidence.py',root,'build','--plan',path)['associations'][0]['association_state']=='identity-unresolved','Unknown coerced')
    invoke('evidence_base.py',root,'index')
    require(same_json(units_before,eb.evaluation_snapshot(root)['units']),'Association artifacts duplicated searchable evidence')
    require(invoke('evidence_base.py',root,'doctor')['ok'],'Original doctor failed')
    invoke('evidence_base.py',root,'backup',run/'backup.zip')
    restored=run/'restored'
    invoke('evidence_base.py',root,'restore',run/'backup.zip',restored)
    invoke('evidence_base.py',restored,'index')
    require(invoke('evidence_base.py',restored,'doctor')['ok'],'Restored doctor failed')
    after=invoke('module_evidence.py',restored,'resolve','--record',ids['packet_record_id'])
    require(same_json(before,after),'Restored evidence/lineage changed')
    require(same_json(units_before,eb.evaluation_snapshot(restored)['units']),'Restored searchable corpus changed')
    summary=dict(scope='Synthetic explicit module/datasheet associations; not recognition accuracy or engineering acceptance',
                 commands=len(commands),expected_failures=sum(not c['expected_success'] for c in commands),
                 packet_record_id=ids['packet_record_id'],association_states_checked=['exact-identities','identity-conflict','identity-unresolved'],
                 restored_packet_and_provenance_identical=True,searchable_units_unchanged=True,both_doctors_ok=True,
                 source_support_count=len(unit['supports']),unlinked_components=['unlinked'],model_invocation='not-run',host_invocation='not-run')
    (run/'summary.json').write_bytes(eb.encode(summary))
    return summary


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir',required=True,type=Path)
    args=parser.parse_args()
    print(json.dumps(run_chain(args.run_dir),ensure_ascii=True))
