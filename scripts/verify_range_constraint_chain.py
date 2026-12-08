"""Synthetic PDF -> R7 packet -> real C++ range -> immutable archive -> restore."""
import argparse
import copy
import json
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
import range_constraints as rc
from verify_jlceda_probe import require, same_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir', type=Path, required=True)
    parser.add_argument('--kernel', type=Path, required=True)
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    run = args.run_dir.resolve()
    require(run.is_relative_to(checkout/'.runtime') and not run.exists(), 'Fresh checkout .runtime path required')
    rc.d_path(run); kernel = rc.d_path(args.kernel)
    run.mkdir(parents=True)
    sys.path.insert(0, str(checkout/'tests'))
    from test_range_constraints import create_fixture
    fixture = create_fixture(run)
    root = fixture['root']; plan = fixture['range_plan']
    commands = []
    def invoke(script, store, *arguments, success=True):
        command = [sys.executable, '-O', str(checkout/'scripts'/script), '--root', str(store)]
        if script == 'range_constraints.py': command += ['--kernel', str(kernel)]
        command += list(map(str, arguments))
        p = subprocess.run(command, capture_output=True, text=True, encoding='utf-8', timeout=90)
        commands.append(dict(command=command, exit_code=p.returncode, expected_success=success,
                             stdout=p.stdout, stderr=p.stderr))
        (run/'commands.json').write_bytes(eb.encode(commands))
        require((p.returncode == 0) == success, 'Unexpected CLI result: '+p.stderr)
        return json.loads(p.stdout) if success else None
    invoke('evidence_base.py', root, 'index')
    units = eb.evaluation_snapshot(root)['units']
    path = run/'constraint-plan.json'; path.write_bytes(eb.encode(plan))
    value = invoke('range_constraints.py', root, 'build', '--plan', path)
    require(value['calculation']['response']['status'] == 'covered', 'Expected closed-interval coverage')
    rid = invoke('range_constraints.py', root, 'import', '--plan', path)['record_id']
    before = invoke('range_constraints.py', root, 'resolve', '--record', rid)
    require(same_json(before['evaluation'], value), 'Archived value mismatch')
    for name, change, status in [('outside', {'value':'3.600000000000000000000001','unit':'V'}, 'outside'),
                                  ('reversed', {'value':'1','unit':'V'}, 'invalid')]:
        changed = copy.deepcopy(plan); changed['requested']['upper'] = change
        p = run/(name+'.json'); p.write_bytes(eb.encode(changed))
        result = invoke('range_constraints.py', root, 'build', '--plan', p)
        require(result['calculation']['response']['status'] == status, name+' status mismatch')
    changed = copy.deepcopy(plan); changed['conditions'] = {'temperature':'85 degC'}
    p = run/'condition.json'; p.write_bytes(eb.encode(changed))
    require(invoke('range_constraints.py', root, 'build', '--plan', p)['calculation']['response']['status'] == 'indeterminate', 'Unknown promoted')
    changed = copy.deepcopy(plan); changed['bounds']['upper']['association_index'] = True
    p = run/'invalid-index.json'; p.write_bytes(eb.encode(changed))
    count = len(list((root/'records').glob('*.json')))
    invoke('range_constraints.py', root, 'import', '--plan', p, success=False)
    require(count == len(list((root/'records').glob('*.json'))), 'Invalid import mutated store')
    invoke('evidence_base.py', root, 'index')
    require(same_json(units, eb.evaluation_snapshot(root)['units']), 'Evaluation polluted retrieval')
    require(invoke('evidence_base.py', root, 'doctor')['ok'], 'Original doctor failed')
    invoke('evidence_base.py', root, 'backup', run/'backup.zip')
    restored = run/'restored'
    invoke('evidence_base.py', root, 'restore', run/'backup.zip', restored)
    invoke('evidence_base.py', restored, 'index')
    require(invoke('evidence_base.py', restored, 'doctor')['ok'], 'Restored doctor failed')
    after = invoke('range_constraints.py', restored, 'resolve', '--record', rid)
    require(same_json(before, after), 'Restored evaluation/provenance changed')
    summary = dict(schema_version=1, fixture='developer-authored-synthetic', model_invocations=0,
                   eda_design_invocations=0, kernel_sha256=value['calculation']['executable_sha256'],
                   commands=len(commands), expected_failures=sum(not c['expected_success'] for c in commands),
                   archive_restore_equal=True, retrieval_units_unchanged=True, doctors_passed=True,
                   limits=rc.LIMITS)
    (run/'summary.json').write_bytes(eb.encode(summary))
    print(json.dumps(summary, ensure_ascii=True))


if __name__ == '__main__': main()
