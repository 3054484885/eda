"""Optimized CLI rail budget, rejected mutations, original-evidence replay and restore."""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
import kb
import power_connections as pc
from enet_module_store import d_path
from requirement_changes import exact
from verify_jlceda_probe import require


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir',type=Path,required=True)
    parser.add_argument('--kernel',type=Path,required=True)
    args=parser.parse_args()
    checkout=Path(__file__).resolve().parents[1];run=d_path(args.run_dir);kernel=d_path(args.kernel)
    require(run.is_relative_to(checkout/'.runtime/jlceda-r12-qa') and not run.exists(),'Fresh R12 QA directory required')
    require(kernel.is_file(),'Actual rail executable required')
    run.mkdir(parents=True)
    sys.path.insert(0,str(checkout/'tests'))
    from test_power_rails import create_fixture, coverage
    from test_power_connections import add_port, authority
    fixture=create_fixture(run);root=fixture['root'];commands=[]

    def save(name,value):
        path=run/name;path.write_bytes(eb.encode(value));return path

    def invoke(script,store,*arguments,success=True):
        command=[sys.executable,'-O',str(checkout/'scripts'/script),'--root',str(store)]
        if script=='power_rails.py': command+=['--kernel',str(kernel)]
        command+=list(map(str,arguments))
        process=subprocess.run(command,capture_output=True,text=True,encoding='utf-8',timeout=180)
        commands.append(dict(command=command,exit_code=process.returncode,expected_success=success,
                             stdout=process.stdout,stderr=process.stderr))
        save('commands.json',commands)
        require((process.returncode==0)==success,'Unexpected CLI result: '+process.stderr)
        return json.loads(process.stdout) if success else None

    def profile(name,**options):
        value=add_port(run/name,root,'sink',voltage=('3','3.6'),**options)
        value['profile_id']=pc.import_profile(root,value['plan_path'])['record_id']
        return value

    heavy=profile('heavy',current='0.8')
    unknown=profile('unknown',unknown_current=True)
    last=profile('last',current='0.1')
    # Freeze source corpus before rails; fixture creation uses ingestion APIs and
    # is explicitly excluded from the following optimized CLI command count.
    invoke('evidence_base.py',root,'index')
    units=eb.evaluation_snapshot(root)['units']
    plan=copy.deepcopy(fixture['plan'])
    built=invoke('power_rails.py',root,'rail-build','--plan',fixture['plan_path'])
    require(built['calculation']['response']['status']=='compatible-under-declared-model','Expected compatible 0.8A rail')
    require(built['calculation']['response']['normalized']['total_demand']=='0.8','Repeated profile was not counted twice')
    rid=invoke('power_rails.py',root,'rail-import','--plan',fixture['plan_path'])['record_id']
    before=invoke('power_rails.py',root,'rail-resolve','--record',rid)
    require(exact(built,before['rail']),'Archived rail changed')
    over=copy.deepcopy(plan);over['rail_id']='over-budget'
    for sink in over['sinks']: sink['profile_record_id']=heavy['profile_id']
    result=invoke('power_rails.py',root,'rail-build','--plan',save('over.json',over))['calculation']['response']
    require(result['status']=='incompatible' and result['normalized']['total_demand']=='1.6','Total budget violation lost')
    incomplete=copy.deepcopy(plan);incomplete['sinks'][1]['profile_record_id']=unknown['profile_id']
    result=invoke('power_rails.py',root,'rail-build','--plan',save('unknown.json',incomplete))['calculation']['response']
    require(result['status']=='indeterminate' and result['normalized']['total_demand'] is None,'Unknown demand treated as zero')
    require(result['normalized']['known_demand_subtotal']=='0.4','Known subtotal wrong')
    for mode in ('duplicate','source-alias','unsupported','empty','too-many'):
        invalid=copy.deepcopy(plan)
        if mode=='duplicate': invalid['sinks'][1]['instance_id']=invalid['sinks'][0]['instance_id']
        elif mode=='source-alias': invalid['sinks'][0]['instance_id']=invalid['source']['instance_id']
        elif mode=='unsupported': invalid['sinks'][0]['coverage']['internal_generation']='present'
        elif mode=='empty': invalid['sinks']=[]
        else: invalid['sinks']=[dict(plan['sinks'][0],instance_id='load-'+str(i)) for i in range(257)]
        snapshot=authority(root)
        invoke('power_rails.py',root,'rail-import','--plan',save(mode+'.json',invalid),success=False)
        require(snapshot==authority(root),'Rejected rail mutated authority')
    invoke('evidence_base.py',root,'index')
    require(exact(units,eb.evaluation_snapshot(root)['units']),'Rail artifacts polluted retrieval')
    require(invoke('evidence_base.py',root,'doctor')['ok'],'Original doctor failed')
    invoke('evidence_base.py',root,'backup',run/'backup.zip')
    restored=run/'restored'
    invoke('evidence_base.py',root,'restore',run/'backup.zip',restored)
    invoke('evidence_base.py',restored,'index')
    require(invoke('evidence_base.py',restored,'doctor')['ok'],'Restored doctor failed')
    require(authority(root)==authority(restored),'Restored authority differs')
    require(exact(before,invoke('power_rails.py',restored,'rail-resolve','--record',rid)),'Restored rail differs')
    require(exact(units,eb.evaluation_snapshot(restored)['units']),'Restored units differ')
    # Append a unique last sink to prove it is included in the explicit closure.
    last_plan=copy.deepcopy(plan);last_plan['rail_id']='last-dependency'
    last_plan['sinks'].append(dict(instance_id='last-load',profile_record_id=last['profile_id'],coverage=coverage()))
    last_rid=invoke('power_rails.py',root,'rail-import','--plan',save('last-plan.json',last_plan))['record_id']
    last_before=invoke('power_rails.py',root,'rail-resolve','--record',last_rid)
    for side,record_id,target in [('last',last['source_id'],last_rid),('source',fixture['source']['source_id'],rid)]:
        record,original=eb.load_record(root,record_id)
        revised=run/('revised-'+side+'.pdf');revised.write_bytes(original.read_bytes()+b'\n% synthetic revision\n')
        kb.add(root,revised,record['source_uri'],kind=record['kind'],license=record['license'],
               metadata=record['metadata'],supersedes=[record_id])
        snapshot=authority(root)
        invoke('power_rails.py',root,'rail-resolve','--record',target,success=False)
        history=invoke('power_rails.py',root,'rail-resolve','--record',target,'--historical')
        expected=last_before if side=='last' else before
        require(exact(expected['rail'],history['rail']),'Historical recomputation differs')
        require(not history['provenance']['active'],'Stale historical rail reported active')
        require(snapshot==authority(root),'Resolve changed authority')
    summary=dict(schema_version=1,fixture='developer-authored-synthetic',commands=len(commands),
        command_count_scope='logged optimized CLI subprocesses; fixture ingestion and two source revision API calls excluded',
        expected_failures=sum(not command['expected_success'] for command in commands),unexpected_failures=0,
        kernel_sha256=hashlib.sha256(kernel.read_bytes()).hexdigest(),model_invocations=0,eda_design_invocations=0,
        repeated_profile_total='0.8',known_over_budget_total='1.6',unknown_not_zero=True,
        archive_restore_equal=True,retrieval_units_unchanged=True,doctors_passed=True,
        rejection_zero_authority_writes=True,source_and_last_sink_stale_rejected=True,
        historical_recomputation_equal=True,
        limits=['Developer-authored single-component declared DC star models, not physical ownership/completeness proof, AI accuracy, EDA writes or simulation acceptance.'])
    save('summary.json',summary);print(json.dumps(summary,ensure_ascii=True))


if __name__=='__main__': main()
