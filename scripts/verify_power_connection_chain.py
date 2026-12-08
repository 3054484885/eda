"""Real optimized CLI synthetic power-interface check and recovery evidence."""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
from enet_module_store import d_path
from requirement_changes import exact
from verify_jlceda_probe import require


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir',type=Path,required=True)
    parser.add_argument('--kernel',type=Path,required=True)
    args=parser.parse_args()
    checkout=Path(__file__).resolve().parents[1]
    run=d_path(args.run_dir);kernel=d_path(args.kernel)
    require(run.is_relative_to(checkout/'.runtime/jlceda-r11-qa') and not run.exists(), 'Fresh R11 QA directory required')
    require(kernel.is_file(),'Actual power executable required')
    run.mkdir(parents=True)
    sys.path.insert(0,str(checkout/'tests'))
    from test_power_connections import create_fixture, authority
    fixture=create_fixture(run);root=fixture['root'];commands=[]

    def save(name,value):
        path=run/name;path.write_bytes(eb.encode(value));return path

    def invoke(script,store,*arguments,success=True):
        command=[sys.executable,'-O',str(checkout/'scripts'/script),'--root',str(store)]
        if script=='power_connections.py': command+=['--kernel',str(kernel)]
        command+=list(map(str,arguments))
        p=subprocess.run(command,capture_output=True,text=True,encoding='utf-8',timeout=120)
        commands.append(dict(command=command,exit_code=p.returncode,expected_success=success,stdout=p.stdout,stderr=p.stderr))
        save('commands.json',commands)
        require((p.returncode==0)==success,'Unexpected CLI result: '+p.stderr)
        return json.loads(p.stdout) if success else None

    invoke('evidence_base.py',root,'index')
    units=eb.evaluation_snapshot(root)['units'];profiles={}
    for side in ('source','sink'):
        built=invoke('power_connections.py',root,'profile-build','--plan',fixture[side]['plan_path'])
        ids=invoke('power_connections.py',root,'profile-import','--plan',fixture[side]['plan_path'])
        profiles[side]=ids['record_id']
        resolved=invoke('power_connections.py',root,'profile-resolve','--record',profiles[side])
        require(exact(built,resolved['profile']),'Profile roundtrip changed')
    plan=dict(schema_version=1,kind='power-connection-plan',connection_id='qa-pair',
        source=dict(instance_id='supply-1',profile_record_id=profiles['source']),
        sink=dict(instance_id='load-1',profile_record_id=profiles['sink']),reference_connection='direct-common-reference',
        scenario=dict(state='caller-declared-applicable',rationale='Synthetic common reference only'))
    path=save('connection-plan.json',plan)
    built=invoke('power_connections.py',root,'connection-build','--plan',path)
    require(built['calculation']['response']['status']=='compatible-under-declared-model','Expected compatible synthetic pair')
    rid=invoke('power_connections.py',root,'connection-import','--plan',path)['record_id']
    before=invoke('power_connections.py',root,'connection-resolve','--record',rid)
    require(exact(built,before['connection']),'Connection roundtrip changed')
    for mode in ('alias','wrong-field'):
        bad=copy.deepcopy(fixture['source']['plan'])
        if mode=='alias': bad['positive']['pin_id']='VOUT'
        else: bad['voltage']['lower']['expected_field']='input_voltage_minimum'
        snapshot=authority(root)
        invoke('power_connections.py',root,'profile-import','--plan',save(mode+'.json',bad),success=False)
        require(snapshot==authority(root),'Rejected profile mutated authority')
    bad=copy.deepcopy(plan);bad['sink']['instance_id']='supply-1'
    snapshot=authority(root)
    invoke('power_connections.py',root,'connection-import','--plan',save('same-instance.json',bad),success=False)
    require(snapshot==authority(root),'Rejected instance identity mutated authority')
    invoke('evidence_base.py',root,'index')
    require(exact(units,eb.evaluation_snapshot(root)['units']),'Power artifacts polluted retrieval')
    require(invoke('evidence_base.py',root,'doctor')['ok'],'Original doctor failed')
    invoke('evidence_base.py',root,'backup',run/'backup.zip')
    restored=run/'restored'
    invoke('evidence_base.py',root,'restore',run/'backup.zip',restored)
    invoke('evidence_base.py',restored,'index')
    require(invoke('evidence_base.py',restored,'doctor')['ok'],'Restored doctor failed')
    require(authority(root)==authority(restored),'Restored authority differs')
    after=invoke('power_connections.py',restored,'connection-resolve','--record',rid)
    require(exact(before,after),'Restored pair differs')
    require(exact(units,eb.evaluation_snapshot(restored)['units']),'Restored units differ')
    # Revision of a source document must invalidate current access; explicit history
    # may still replay the original evidence and executable without upgrading it.
    import kb
    record,original=eb.load_record(root,fixture['source']['source_id'])
    revised=run/'revised.pdf';revised.write_bytes(original.read_bytes()+b'\n% synthetic revision\n')
    kb.add(root,revised,record['source_uri'],kind='datasheet',license=record['license'],
           metadata=record['metadata'],supersedes=[record['record_id']])
    snapshot=authority(root)
    invoke('power_connections.py',root,'connection-resolve','--record',rid,success=False)
    history=invoke('power_connections.py',root,'connection-resolve','--record',rid,'--historical')
    require(exact(before['connection'],history['connection']),'Historical pair recomputation changed')
    require(not history['provenance']['active'],'Stale historical pair reported active')
    require(snapshot==authority(root),'Resolve changed authority')
    summary=dict(schema_version=1,fixture='developer-authored-synthetic',commands=len(commands),
        command_count_scope='logged optimized CLI subprocesses; fixture and source revision API calls excluded',
        expected_failures=sum(not c['expected_success'] for c in commands),unexpected_failures=0,
        kernel_sha256=hashlib.sha256(kernel.read_bytes()).hexdigest(),model_invocations=0,eda_design_invocations=0,
        result=built['calculation']['response']['status'],archive_restore_equal=True,
        retrieval_units_unchanged=True,doctors_passed=True,rejection_zero_authority_writes=True,
        stale_dependency_rejected=True,historical_recomputation_equal=True,
        limits=['Synthetic declared operating points only; not AI extraction accuracy, physical module reuse, EDA writes, simulation or hardware acceptance.'])
    save('summary.json',summary);print(json.dumps(summary,ensure_ascii=True))


if __name__=='__main__': main()
