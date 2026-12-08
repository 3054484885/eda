"""Fixed-source developer experiments for the source-bound model backend.

Uses a private R16 binding. No automatic source download, EDA editing or
engineering model qualification; archive diagnostics through the JSON store.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import statistics
import subprocess
import sys

import evidence_base as eb
import spice_model_evidence as me
from enet_module_store import d_path
from verify_jlceda_probe import require, same_json
from verify_spice_backend import authority

MODEL_SHA = '9b56d7c68b75d3c0fd1e0b55f5ddc448f89f82984f026ff31acdf89bde4bd7e1'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, type=Path)
    parser.add_argument('--packet', required=True)
    parser.add_argument('--solver', required=True, type=Path)
    parser.add_argument('--run-dir', required=True, type=Path)
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    source_store, solver, run = d_path(args.root), d_path(args.solver), d_path(args.run_dir)
    require(run.is_relative_to(checkout/'.runtime') and not run.exists(), 'Fresh private run required')
    packet = me.resolve_packet(source_store, args.packet)['packet']
    require(packet['inventory']['source']['sha256'] == MODEL_SHA and packet['selected_subcircuit'] == 'LM317_TRANS',
            'Fixed source case changed')
    run.mkdir()
    commands = []

    def save(name, value):
        file = run/name
        file.write_bytes(eb.encode(value))
        return file

    files = ['scripts/spice_model_runner.py', 'scripts/spice_model_compile.py', 'scripts/spice_runner.py',
             'scripts/spice_model_inventory.py', 'scripts/spice_model_evidence.py',
             'scripts/verify_spice_model_backend.py', 'knowledge/schemas/spice-model-circuit-v1.schema.json',
             'knowledge/schemas/spice-model-inventory-v1.schema.json',
             'knowledge/schemas/spice-model-evidence-plan-v1.schema.json',
             'knowledge/schemas/spice-simulation-v1.schema.json']
    frozen = {}
    for relative in files:
        path = checkout/relative
        snapshot = run/('snapshot-'+path.name)
        snapshot.write_bytes(path.read_bytes())
        frozen[relative] = dict(sha256=sha(snapshot), snapshot=snapshot.name)
    save('frozen-implementation.json', frozen)

    def invoke(label, script, arguments, expected=None):
        argv = [sys.executable, '-O', str(checkout/'scripts'/script), *map(str, arguments)]
        result = subprocess.run(argv, cwd=checkout, capture_output=True, timeout=240)
        out, err = run/(label+'.stdout.txt'), run/(label+'.stderr.txt')
        out.write_bytes(result.stdout)
        err.write_bytes(result.stderr)
        commands.append(dict(label=label, arguments=argv, exit_code=result.returncode, expected_exit=expected,
                             stdout_sha256=sha(out), stderr_sha256=sha(err)))
        save('commands.json', commands)
        require(expected is None or result.returncode == expected,
                'Unexpected CLI result: '+label+': '+result.stderr.decode('utf-8', 'replace')[:800])
        return result

    base = dict(schema_version=1, kind='spice-model-circuit-request', circuit_id='nominal',
        execution_scope='numerical-experiment', nodes=['0','input','adjust','output','fourth'],
        components=[dict(id='supply', type='VDC', nodes=['input','0'], dc_v='12'),
                    dict(id='set_top', type='R', nodes=['output','adjust'], value_si='240'),
                    dict(id='set_bottom', type='R', nodes=['adjust','0'], value_si='720'),
                    dict(id='load', type='R', nodes=['output','0'], value_si='1000'),
                    dict(id='input_cap', type='C', nodes=['input','0'], value_si='0.0000001'),
                    dict(id='output_cap', type='C', nodes=['output','0'], value_si='0.000001'),
                    dict(id='explicit_fourth_test_termination', type='VDC', nodes=['fourth','0'], dc_v='0')],
        analysis=dict(type='op'),
        model=dict(packet_record_id=args.packet, source_sha256=MODEL_SHA, subcircuit='LM317_TRANS', compatibility='psa',
                   ports=[dict(model_port=name,node=node) for name,node in
                          [('IN','input'),('ADJ','adjust'),('OUT_0','output'),('OUT_1','fourth')]],
                   acknowledged_issue_codes=sorted({i['code'] for i in packet['issues']})))
    native = deepcopy(base)
    native['circuit_id'] = 'native'
    native['model']['compatibility'] = 'native'
    changed = deepcopy(base)
    changed['circuit_id'] = 'changed'
    changed['components'][2]['value_si'] = '1200'
    startup = deepcopy(base)
    startup['circuit_id'] = 'startup'
    startup['analysis'] = dict(type='tran', step_s='0.000005', stop_s='0.008')
    startup['components'][0] = dict(id='supply', type='VPULSE', nodes=['input','0'], pulse=dict(
        low_v='0', high_v='12', delay_s='0.001', rise_s='0.0001', fall_s='0.0001', width_s='0.02', period_s='0.03'))
    load = deepcopy(base)
    load['circuit_id'] = 'load_step'
    load['nodes'].append('load_stimulus')
    load['analysis'] = dict(type='tran', step_s='0.000005', stop_s='0.008')
    load['components'][3]['nodes'] = ['output','load_stimulus']
    load['components'].append(dict(id='load_change', type='VPULSE', nodes=['load_stimulus','0'], pulse=dict(
        low_v='0', high_v='-5', delay_s='0.003', rise_s='0.00001', fall_s='0.00001', width_s='0.02', period_s='0.03')))
    reports = {}
    for label, request in [('native',native), ('nominal',base), ('changed',changed), ('startup',startup), ('load-step',load)]:
        path = save(label+'-request.json', request)
        invoke(label, 'spice_model_runner.py', ['--root',source_store,'--request',path,'--solver',solver,
                                               '--run-dir',run/label], expected=1 if label=='native' else
               0 if label in ('nominal','changed','load-step') else None)
        report = json.loads((run/label/'report.json').read_text('utf-8'))
        require(report['summary']['electrical_acceptance']=='not-run' and report['summary']['record']=='unverified',
                'Engineering status promoted')
        require(report['before']==report['after'], 'Execution identity changed')
        for name,item in report['files'].items():
            if item.get('sha256'):
                require(sha(run/label/name)==item['sha256'], 'Artifact identity mismatch')
        identity_keys = {'backend':'scripts/spice_runner.py', 'model_runner':'scripts/spice_model_runner.py',
                         'model_compiler':'scripts/spice_model_compile.py',
                         'model_evidence':'scripts/spice_model_evidence.py',
                         'model_inventory':'scripts/spice_model_inventory.py',
                         'schema':'knowledge/schemas/spice-model-circuit-v1.schema.json',
                         'ideal_schema':'knowledge/schemas/spice-simulation-v1.schema.json',
                         'model_inventory_schema':'knowledge/schemas/spice-model-inventory-v1.schema.json',
                         'model_plan_schema':'knowledge/schemas/spice-model-evidence-plan-v1.schema.json'}
        for key,relative in identity_keys.items():
            require(report['before']['implementation'][key]['sha256']==frozen[relative]['sha256'],
                    'Not the frozen implementation: '+key)
        reports[label] = report

    require(reports['native']['summary']['state']=='incomplete', 'Native dialect failure not retained')
    nominal, altered = (reports[key]['numerical_result']['node_voltages_v']['output'][0] for key in ('nominal','changed'))
    # These are frozen nominal testbench discrimination targets, not device guarantees.
    require(abs(nominal-5)<0.05 and abs(altered-7.5)<0.05 and abs(altered-5)>0.05,
            'Nominal/changed testbench failed frozen discrimination')
    trace = reports['load-step']['numerical_result']
    times = trace['time_s']
    volts = trace['node_voltages_v']
    require(len(times)>100 and max(abs(v-12) for v in volts['input'])<1e-8, 'Load-step supply coverage')
    prior = [(v-s)/1000 for t,v,s in zip(times,volts['output'],volts['load_stimulus']) if 0.001<t<0.002]
    later = [(v-s)/1000 for t,v,s in zip(times,volts['output'],volts['load_stimulus']) if 0.006<t<0.007]
    require(prior and later and statistics.mean(later)-statistics.mean(prior)>0.004, 'Intended external load change not observed')
    startup_result = reports['startup']['numerical_result']
    startup_observation = dict(state=reports['startup']['summary']['state'], diagnostics=reports['startup']['diagnostics'],
                               engineering_acceptance='not-run')
    if reports['startup']['summary']['state']=='completed':
        require(startup_result is not None and len(startup_result['time_s'])>100, 'Startup samples missing')
        startup_observation.update(points=startup_result['points'],
                                   last_output_v=startup_result['node_voltages_v']['output'][-1],
                                   max_output_v=max(startup_result['node_voltages_v']['output']))
    comparisons=dict(nominal_v=nominal, changed_v=altered, nominal_testbench_target_v=5,
                     absolute_discrimination_tolerance_v=0.05, changed_fails_original_target=True,
                     load_step_points=trace['points'], before_mean_load_a=statistics.mean(prior),
                     after_mean_load_a=statistics.mean(later), startup=startup_observation,
                     thresholds_frozen_before_execution=True, engineering_acceptance='not-run')
    save('comparisons.json',comparisons)
    for label, field in [('wrong-hash','source_sha256'),('missing-ack','acknowledged_issue_codes')]:
        bad=deepcopy(base)
        bad['model'][field]='0'*64 if field=='source_sha256' else []
        path=save(label+'-request.json',bad)
        invoke(label,'spice_model_runner.py',['--root',source_store,'--request',path,'--solver',solver,
                                            '--run-dir',run/label],expected=1)
        require(not (run/label).exists(),'Rejected request created solver run')

    archive=run/'knowledge'
    def ingest(label,path,kind='pipeline-run',parent=None):
        arguments=['--root',archive,'ingest',path,'--uri','run://model-r17/'+label,'--kind',kind,
                   '--license','LicenseRef-Composite-See-Private-Sources']
        if parent:
            arguments.extend(['--derived-from',parent])
        return json.loads(invoke('archive-'+label.replace('/','-'),'kb.py',arguments,expected=0).stdout)['record_id']

    # Copy authority through existing backup/restore, retaining all binding ancestors.
    invoke('source-backup','evidence_base.py',['--root',source_store,'backup',run/'binding-backup.zip'],expected=0)
    invoke('source-restore','evidence_base.py',['--root',source_store,'restore',run/'binding-backup.zip',archive],expected=0)
    for label in reports:
        rid=ingest(label+'/request',run/(label+'-request.json'),parent=args.packet)
        for path in sorted((run/label).rglob('*')):
            if path.is_file():
                ingest(label+'/'+path.relative_to(run/label).as_posix(),path,parent=rid)
    for relative,item in frozen.items():
        require(sha(checkout/relative)==item['sha256'],'Implementation changed: '+relative)
        ingest('implementation/'+Path(relative).name,run/item['snapshot'])
    ingest('comparisons',run/'comparisons.json',kind='evaluation-report')
    invoke('index','evidence_base.py',['--root',archive,'index'],expected=0)
    doctor=json.loads(invoke('doctor','evidence_base.py',['--root',archive,'doctor'],expected=0).stdout)
    original_snapshot=eb.evaluation_snapshot(source_store)
    new_snapshot=eb.evaluation_snapshot(archive)
    require(same_json(original_snapshot['units'],new_snapshot['units']),'Simulation polluted searchable source units')
    invoke('backup','evidence_base.py',['--root',archive,'backup',run/'backup.zip'],expected=0)
    restored=run/'restored'
    invoke('restore','evidence_base.py',['--root',archive,'restore',run/'backup.zip',restored],expected=0)
    invoke('restored-index','evidence_base.py',['--root',restored,'index'],expected=0)
    restored_doctor=json.loads(invoke('restored-doctor','evidence_base.py',['--root',restored,'doctor'],expected=0).stdout)
    restored_binding=me.resolve_packet(restored,args.packet)
    require(doctor['ok'] and restored_doctor['ok'] and authority(archive)==authority(restored),'Archive recovery failed')
    require(same_json(restored_binding,me.resolve_packet(source_store,args.packet)), 'Restored model binding differs')
    for relative,item in frozen.items():
        require(sha(checkout/relative)==sha(run/item['snapshot'])==item['sha256'],
                'Implementation changed before experiment completion: '+relative)
    result=dict(kind='source-bound-model-backend-verification', model_sha256=MODEL_SHA,
                commands=len(commands), solver_calls=5, rejected_before_run=2,
                records=len(eb.verified_records(archive)), authority_files=len(authority(archive)),
                original_doctor_ok=doctor['ok'], restored_doctor_ok=restored_doctor['ok'],
                byte_equal_authority=True, binding_equal_after_restore=True, searchable_units=len(new_snapshot['units']),
                new_diagnostic_units=0, comparisons=comparisons, frozen_implementation=frozen,
                scope='Fixed original model and explicit testbench observations; no physical model or EDA/hardware qualification')
    save('result.json',result)
    print(json.dumps(result,ensure_ascii=True))


if __name__=='__main__':
    main()
