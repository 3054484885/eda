"""Synthetic local candidates -> declared requirements -> real kernel -> archive/restore."""
import argparse
import copy
import json
from pathlib import Path
import subprocess
import sys

import component_screen as cs
import evidence_base as eb
from verify_jlceda_probe import require, same_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir', type=Path, required=True)
    parser.add_argument('--kernel', type=Path, required=True)
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    run = cs.d_path(args.run_dir)
    require(run.is_relative_to(checkout/'.runtime') and not run.exists(), 'Fresh checkout .runtime path required')
    kernel = cs.d_path(args.kernel)
    run.mkdir(parents=True)
    sys.path.insert(0, str(checkout/'tests'))
    from test_component_screen import create_fixture
    fixture = create_fixture(run)
    root = fixture['root']
    commands = []

    def invoke(script, store, *arguments, success=True):
        command = [sys.executable, '-O', str(checkout/'scripts'/script), '--root', str(store)]
        if script == 'component_screen.py':
            command += ['--kernel', str(kernel)]
        command += list(map(str, arguments))
        p = subprocess.run(command, capture_output=True, text=True, encoding='utf-8', timeout=90)
        commands.append(dict(command=command, exit_code=p.returncode, expected_success=success,
                             stdout=p.stdout, stderr=p.stderr))
        (run/'commands.json').write_bytes(eb.encode(commands))
        require((p.returncode == 0) == success, 'Unexpected CLI result: '+p.stderr)
        return json.loads(p.stdout) if success else None

    invoke('evidence_base.py', root, 'index')
    units = eb.evaluation_snapshot(root)['units']
    rid = invoke('component_screen.py', root, 'import-requirements', '--file', fixture['spec_path'])['record_id']
    discovery = invoke('component_screen.py', root, 'discover')
    require(len(discovery['packet_record_ids']) == 2, 'Local discovery lost a candidate')
    current = invoke('component_screen.py', root, 'build', '--requirements', rid, '--screen-id', 'cli-screen')
    result = current['result']
    by_id = {c['packet_record_id']: c['decision_state'] for c in result['candidates']}
    require(by_id[fixture['good']['packet_id']] == 'range-covered', 'Covered candidate missing')
    require(by_id[fixture['bad']['packet_id']] == 'ruled-out-by-range', 'Outside candidate was not ruled out')
    require(len(result['shortlist']) == 1 and result['selection_decision'] == 'not-made', 'Selection boundary changed')
    screen_id = invoke('component_screen.py', root, 'import', '--requirements', rid, '--screen-id', 'cli-screen')['record_id']
    before = invoke('component_screen.py', root, 'resolve', '--record', screen_id)
    require(same_json(before['result'], result), 'Archived screening changed')

    for name in ('cost', 'missing'):
        spec = copy.deepcopy(fixture['spec'])
        spec['requirements_id'] = name
        if name == 'cost':
            spec['items'].append(dict(id='cost', priority='required', origin=dict(kind='system-assumption', text='Cost pending'),
                criterion=dict(kind='unimplemented', domain='cost', description='No procurement snapshot')))
        else:
            spec['items'][0]['criterion']['parameter'] = 'output_voltage'
        path = run/(name+'.json'); path.write_bytes(eb.encode(spec))
        extra = invoke('component_screen.py', root, 'import-requirements', '--file', path)['record_id']
        screened = invoke('component_screen.py', root, 'build', '--requirements', extra, '--screen-id', name)['result']
        require(not screened['shortlist'], 'Unsupported or missing evidence promoted')

    invalid = copy.deepcopy(fixture['spec'])
    invalid['items'][0]['criterion']['requested']['upper'] = dict(value='1', unit='V')
    path = run/'invalid.json'; path.write_bytes(eb.encode(invalid))
    count = len(list((root/'records').glob('*.json')))
    invoke('component_screen.py', root, 'import-requirements', '--file', path, success=False)
    require(count == len(list((root/'records').glob('*.json'))), 'Invalid requirement mutated authority')
    invoke('evidence_base.py', root, 'index')
    require(same_json(units, eb.evaluation_snapshot(root)['units']), 'Screening polluted retrieval')
    require(invoke('evidence_base.py', root, 'doctor')['ok'], 'Original doctor failed')
    invoke('evidence_base.py', root, 'backup', run/'backup.zip')
    restored = run/'restored'
    invoke('evidence_base.py', root, 'restore', run/'backup.zip', restored)
    invoke('evidence_base.py', restored, 'index')
    require(invoke('evidence_base.py', restored, 'doctor')['ok'], 'Restored doctor failed')
    after = invoke('component_screen.py', restored, 'resolve', '--record', screen_id)
    require(same_json(before, after), 'Restored frozen screening/provenance changed')
    summary = dict(schema_version=1, fixture='developer-authored-synthetic', model_invocations=0,
        eda_design_invocations=0, commands=len(commands), expected_failures=sum(not c['expected_success'] for c in commands),
        kernel_sha256=result['input_validation'][0]['calculation']['executable_sha256'],
        archive_restore_equal=True, retrieval_units_unchanged=True, doctors_passed=True,
        discovered_candidates=len(result['candidates']), provisional_shortlist=len(result['shortlist']),
        selection_decision=result['selection_decision'], pool_completeness=result['pool_completeness'], limits=cs.LIMITS)
    (run/'summary.json').write_bytes(eb.encode(summary))
    print(json.dumps(summary, ensure_ascii=True))


if __name__ == '__main__':
    main()
