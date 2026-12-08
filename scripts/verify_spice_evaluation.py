"""Reconstruct R17 private raw experiments, evaluate frozen plans, archive/restore.

No solver calls and no model qualification. Keeps explicit failures and unknowns.
"""
from __future__ import annotations
import argparse
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
from enet_module_store import d_path
import spice_evaluation_store as store
import spice_runner as sr
from verify_jlceda_probe import require, same_json
from verify_spice_backend import authority


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-store', type=Path, required=True)
    parser.add_argument('--run-root', type=Path, required=True)
    parser.add_argument('--run-dir', type=Path, required=True)
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    source, runs, folder = map(d_path, (args.source_store, args.run_root, args.run_dir))
    require(folder.is_relative_to(checkout/'.runtime') and not folder.exists(), 'New private output required')
    folder.mkdir()
    archive = folder/'knowledge'
    commands = []
    def save(name, value):
        p = folder/name
        p.write_bytes(eb.encode(value))
        return p
    def digest(path):
        return sr.digest(path.read_bytes())
    implementation = ['scripts/spice_evaluation.py', 'scripts/spice_evaluation_store.py',
        'scripts/verify_spice_evaluation.py', 'scripts/spice_runner.py', 'scripts/spice_model_runner.py',
        'scripts/spice_model_compile.py', 'scripts/spice_model_evidence.py', 'scripts/spice_model_inventory.py',
        'knowledge/schemas/spice-numerical-evaluation-v1.schema.json',
        'knowledge/schemas/spice-model-run-bundle-v1.schema.json',
        'knowledge/schemas/spice-model-circuit-v1.schema.json',
        'knowledge/schemas/spice-model-evidence-plan-v1.schema.json',
        'knowledge/schemas/spice-model-inventory-v1.schema.json', 'knowledge/schemas/spice-simulation-v1.schema.json']
    frozen = {}
    for relative in implementation:
        original = checkout/relative
        snapshot = folder/('snapshot-'+original.name)
        snapshot.write_bytes(original.read_bytes())
        frozen[relative] = dict(sha256=digest(snapshot), snapshot=snapshot.name)
    save('frozen-implementation.json', frozen)
    def invoke(label, script, arguments, expected=0):
        argv = [sys.executable, '-O', str(checkout/'scripts'/script), *map(str, arguments)]
        done = subprocess.run(argv, cwd=checkout, capture_output=True, timeout=240)
        out, err = folder/(label+'.stdout.txt'), folder/(label+'.stderr.txt')
        out.write_bytes(done.stdout)
        err.write_bytes(done.stderr)
        commands.append(dict(label=label, arguments=argv, expected_exit=expected, exit_code=done.returncode,
                             stdout_sha256=digest(out), stderr_sha256=digest(err)))
        save('commands.json', commands)
        require(done.returncode == expected, 'Unexpected command result: '+label+': '+done.stderr.decode('utf-8','replace')[:600])
        return json.loads(done.stdout) if done.returncode == 0 else None
    invoke('source-backup','evidence_base.py',['--root',source,'backup',folder/'source.zip'])
    invoke('source-restore','evidence_base.py',['--root',source,'restore',folder/'source.zip',archive])
    plans = {}
    def metric(id, statistic='operating-point', window=None, bounds=None):
        return dict(id=id,node='output',statistic=statistic,window=window,
                    bounds=bounds if bounds is not None else dict(lower_v='4.95',upper_v='5.05'))
    for case in ('native','nominal','changed','startup','load-step'):
        report = runs/case/'report.json'
        require(report.is_file(), 'Missing original R17 report')
        metrics = [metric('output')]
        if case == 'startup':
            metrics = [metric('tail_final', 'sample-final', dict(start_s='0.006',end_s='0.008',max_gap_s='0.00001'))]
        if case == 'load-step':
            metrics = [metric('before_mean','sample-mean',dict(start_s='0.001',end_s='0.002',max_gap_s='0.00001')),
                       metric('after_mean','sample-mean',dict(start_s='0.006',end_s='0.007',max_gap_s='0.00001')),
                       metric('observed_span','sample-span',dict(start_s='0.0029',end_s='0.0031',max_gap_s='0.00001'),dict(lower_v='0',upper_v='0.05')),
                       metric('unknown_sampling','sample-max',dict(start_s='0.006',end_s='0.007',max_gap_s=None))]
        plans[case] = dict(schema_version=1,kind='spice-numerical-evaluation-plan',evaluation_id=case.replace('-','_'),
            scope='numerical-testbench-only',report_sha256=digest(report),
            threshold_basis=dict(kind='developer-testbench',reason='Frozen developer numerical comparison; not datasheet or hardware qualification'),metrics=metrics)
    # Freeze plans and expected states before evaluating. These were designed
    # against already observed R17 development data, never an independent holdout.
    expected = {'native':'unknown','nominal':'pass','changed':'fail','startup':'pass','load-step':'unknown'}
    save('expected-development-states.json',expected)
    plan_paths = {case:save(case+'-plan.json',plan) for case,plan in plans.items()}
    results = {}
    for case,path in plan_paths.items():
        archived = invoke(case+'-import','spice_evaluation_store.py',['--root',archive,'import','--run-dir',runs/case,'--plan',path])
        require(archived['evaluation']['summary']['state'] == expected[case], 'Unexpected metric state: '+case)
        require(archived['evaluation']['summary']['engineering']=='unverified' and
                archived['evaluation']['summary']['applicability']=='not-evaluated', 'Promoted metric state')
        result = invoke(case+'-resolve','spice_evaluation_store.py',['--root',archive,'resolve','--record',archived['evaluation_record_id']])
        require(same_json(result['result']['evaluation'],archived['evaluation']), 'Archived metric differs')
        results[case] = archived
    save('evaluations.json',results)
    before = authority(archive)
    wrong = deepcopy(plans['nominal'])
    wrong['report_sha256'] = '0'*64
    path = save('wrong-hash-plan.json',wrong)
    invoke('wrong-hash','spice_evaluation_store.py',['--root',archive,'import','--run-dir',runs/'nominal','--plan',path],expected=1)
    forged = folder/'forged-run'
    forged.mkdir()
    files = store.read_run(runs/'nominal')
    report = json.loads(files['report.json'])
    report['numerical_result']['node_voltages_v']['output']=[123.0]
    files['report.json']=eb.encode(report)
    for name,data in files.items():
        path=forged/name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(data)
    wrong=deepcopy(plans['nominal'])
    wrong['report_sha256']=digest(forged/'report.json')
    path=save('forged-plan.json',wrong)
    invoke('forged-report','spice_evaluation_store.py',['--root',archive,'import','--run-dir',forged,'--plan',path],expected=1)
    require(before==authority(archive),'Rejected input mutated authority')
    # Retain the exact evaluators/protocol used, without putting them in search.
    for relative,item in frozen.items():
        require(digest(checkout/relative)==item['sha256'], 'Implementation changed before archive')
        invoke('tool-'+Path(relative).name,'kb.py',['--root',archive,'ingest',folder/item['snapshot'],
            '--uri','run://numerical-r18/implementation/'+Path(relative).name,'--kind','pipeline-run',
            '--license','LicenseRef-Composite-See-Private-Sources'])
    invoke('index','evidence_base.py',['--root',archive,'index'])
    doctor=invoke('doctor','evidence_base.py',['--root',archive,'doctor'])
    original_snapshot=eb.evaluation_snapshot(source)
    archived_snapshot=eb.evaluation_snapshot(archive)
    require(same_json(original_snapshot['units'],archived_snapshot['units']),'Numerical evaluation polluted source search')
    invoke('backup','evidence_base.py',['--root',archive,'backup',folder/'backup.zip'])
    restored=folder/'restored'
    invoke('restore','evidence_base.py',['--root',archive,'restore',folder/'backup.zip',restored])
    invoke('restored-index','evidence_base.py',['--root',restored,'index'])
    restored_doctor=invoke('restored-doctor','evidence_base.py',['--root',restored,'doctor'])
    for case,result in results.items():
        rebuilt=invoke(case+'-restored-resolve','spice_evaluation_store.py',
            ['--root',restored,'resolve','--record',result['evaluation_record_id']])
        require(same_json(rebuilt['result']['evaluation'],result['evaluation']),'Restored metrics changed')
    require(doctor['ok'] and restored_doctor['ok'] and authority(archive)==authority(restored),'Recovery mismatch')
    require(same_json(archived_snapshot['units'],eb.evaluation_snapshot(restored)['units']),'Restored units changed')
    for relative,item in frozen.items():
        require(digest(checkout/relative)==digest(folder/item['snapshot'])==item['sha256'],'Implementation changed during protocol')
    result=dict(kind='spice-numerical-evaluation-verification',commands=len(commands),solver_calls=0,
        reused_r17_runs=5,rejected_inputs=2,expected_states=expected,
        records=len(eb.verified_records(archive)),authority_files=len(authority(archive)),
        doctor_ok=True,restored_doctor_ok=True,byte_equal_authority=True,metrics_equal_after_restore=True,
        searchable_units=len(archived_snapshot['units']),new_evaluation_search_units=0,
        frozen_implementation=frozen,scope='Developer numerical observations against already observed R17 data; no independent accuracy or device qualification')
    save('result.json',result)
    print(json.dumps(result,ensure_ascii=True))


if __name__=='__main__':
    main()
