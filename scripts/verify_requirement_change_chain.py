"""Synthetic requirement revisions through real optimized CLIs and archive restore."""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import component_screen as cs
import evidence_base as eb
import requirement_changes as changes
from verify_jlceda_probe import require


def authority(store):
    return {str(p.relative_to(store)): hashlib.sha256(p.read_bytes()).hexdigest()
            for directory in ('objects', 'records')
            for p in sorted((store/directory).rglob('*')) if p.is_file()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir', type=Path, required=True)
    parser.add_argument('--range-kernel', type=Path, required=True)
    parser.add_argument('--change-kernel', type=Path, required=True)
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    run = cs.d_path(args.run_dir)
    require(run.is_relative_to(checkout/'.runtime/jlceda-r10-chain') and not run.exists(),
            'Fresh checkout .runtime/jlceda-r10-chain path required')
    range_kernel = cs.d_path(args.range_kernel)
    change_kernel = cs.d_path(args.change_kernel)
    require(range_kernel.is_file() and change_kernel.is_file(), 'Both real kernels required')
    run.mkdir(parents=True)
    sys.path.insert(0, str(checkout/'tests'))
    from test_component_screen import create_fixture, add_packet
    fixture = create_fixture(run)
    root = fixture['root']
    commands = []

    def save(name, value):
        path = run/name
        path.write_bytes(eb.encode(value))
        return path

    def invoke(script, store, *arguments, success=True):
        command = [sys.executable, '-O', str(checkout/'scripts'/script), '--root', str(store)]
        if script == 'requirement_changes.py':
            command += ['--range-kernel', str(range_kernel), '--change-kernel', str(change_kernel)]
        command += list(map(str, arguments))
        process = subprocess.run(command, capture_output=True, text=True, encoding='utf-8', timeout=180)
        commands.append(dict(command=command, exit_code=process.returncode, expected_success=success,
                             stdout=process.stdout, stderr=process.stderr))
        save('commands.json', commands)
        require((process.returncode == 0) == success, 'Unexpected CLI result: '+process.stderr)
        return json.loads(process.stdout) if success else None

    def revision(change_id, proposed_path, previous=None, locks=()):
        arguments = ['import-current', '--project-id', 'qa-power', '--change-id', change_id,
                     '--requirements', fixture['requirements_id'], '--proposed', proposed_path]
        if previous:
            arguments += ['--previous', previous]
        for lock in locks:
            arguments += ['--lock', lock]
        return invoke('requirement_changes.py', root, *arguments)

    def resolve(record, store=root, historical=False, success=True):
        arguments = ['resolve', '--record', record]
        if historical:
            arguments += ['--historical']
        return invoke('requirement_changes.py', store, *arguments, success=success)

    invoke('evidence_base.py', root, 'index')
    initial_units = eb.evaluation_snapshot(root)['units']
    genesis = revision('genesis', fixture['spec_path'])['record_id']
    genesis_value = resolve(genesis)
    require(genesis_value['result']['revision'] == 1, 'Genesis revision mismatch')
    require(len(genesis_value['result']['shortlist']) == 1, 'Genesis expected one range-covered candidate')
    proposed = copy.deepcopy(fixture['spec'])
    proposed['product_intent'] = 'A power module must cover 1.2 to 2.4 V at temperature: 25 degC.'
    proposed['items'][0]['origin']['text'] = '1.2 to 2.4 V'
    proposed['items'][0]['criterion']['requested']['upper']['value'] = '2.4'
    proposed_path = save('allowed-requirements.json', proposed)
    allowed = revision('allowed', proposed_path, genesis)['record_id']
    allowed_value = resolve(allowed)
    require(allowed_value['result']['calculation']['response']['status'] == 'changes-allowed',
            'Allowed revision not accepted')
    require(len(allowed_value['result']['shortlist']) == 2, 'Changed interval did not rescreen candidates')
    locked = revision('lock-vin', proposed_path, allowed, ['vin'])['record_id']
    locked_value = resolve(locked)
    require(locked_value['result']['added_lock_ids'] == ['vin'], 'New lock not recorded')
    conflict_plan = copy.deepcopy(locked_value['result']['plan'])
    conflict_plan.update(change_id='conflict', previous_checkpoint_record_id=locked)
    conflict_plan['proposed_requirements'] = copy.deepcopy(fixture['spec'])
    conflict_path = save('conflict-plan.json', conflict_plan)
    before_conflict = authority(root)
    conflict = invoke('requirement_changes.py', root, 'build', '--plan', conflict_path)['result']
    require(conflict['calculation']['response']['status'] == 'lock-conflict', 'Locked change accepted')
    require(conflict['screening_state'] == 'not-run-lock-conflict' and not conflict['candidates'],
            'Conflict unexpectedly screened candidates')
    invoke('requirement_changes.py', root, 'import-frozen', '--plan', conflict_path, success=False)
    require(authority(root) == before_conflict, 'Conflict changed authoritative files')
    inherited = revision('inherit-lock', proposed_path, locked, ['vin'])['record_id']
    inherited_value = resolve(inherited)
    require(inherited_value['result']['inherited_lock_ids'] == ['vin'] and
            not inherited_value['result']['added_lock_ids'], 'Lock inheritance missing')
    before_remove = authority(root)
    removal = copy.deepcopy(inherited_value['result']['plan'])
    removal.update(change_id='remove-lock', previous_checkpoint_record_id=inherited, locked_requirement_ids=[])
    invoke('requirement_changes.py', root, 'import-frozen', '--plan', save('remove-lock-plan.json', removal),
           success=False)
    require(authority(root) == before_remove, 'Lock removal rejection changed authority')
    resolve(genesis, success=False)
    historical_before = resolve(genesis, historical=True)
    invoke('evidence_base.py', root, 'index')
    require(changes.exact(initial_units, eb.evaluation_snapshot(root)['units']), 'Checkpoints polluted retrieval')

    third = add_packet(run/'later', root, 'TEST-LATER', '5', 'later')
    before_retry = authority(root)
    retry = revision('genesis', fixture['spec_path'])
    require(retry['idempotent'] and retry['record_id'] == genesis and not retry['active'],
            'Historical retry did not preserve original checkpoint')
    historical_after = resolve(genesis, historical=True)
    require(changes.exact(historical_before, historical_after), 'Historical retry changed frozen result')
    require(third['packet_id'] not in historical_after['result']['plan']['packet_record_ids'],
            'Historical frozen pool rediscovered new packet')
    require(authority(root) == before_retry, 'Historical retry added authoritative files')
    save('authority-after-rejected-and-retried.json', before_retry)
    invoke('evidence_base.py', root, 'index')
    final_units = eb.evaluation_snapshot(root)['units']
    require(len(final_units) > len(initial_units), 'New source did not create retrieval units')
    require(invoke('evidence_base.py', root, 'doctor')['ok'], 'Original doctor failed')
    current_before = resolve(inherited)
    invoke('evidence_base.py', root, 'backup', run/'backup.zip')
    restored = run/'restored'
    invoke('evidence_base.py', root, 'restore', run/'backup.zip', restored)
    invoke('evidence_base.py', restored, 'index')
    require(invoke('evidence_base.py', restored, 'doctor')['ok'], 'Restored doctor failed')
    require(authority(root) == authority(restored), 'Restored authority changed')
    require(changes.exact(current_before, resolve(inherited, restored)), 'Restored head recomputation differs')
    require(changes.exact(historical_after, resolve(genesis, restored, historical=True)),
            'Restored historical frozen recomputation differs')
    require(changes.exact(final_units, eb.evaluation_snapshot(restored)['units']), 'Restore changed retrieval units')
    summary = dict(schema_version=1, fixture='developer-authored-synthetic',
        command_count_scope='logged optimized Python CLI subprocesses; fixture internal calls excluded',
        commands=len(commands), expected_failures=sum(not c['expected_success'] for c in commands),
        unexpected_failures=0, model_invocations=0, eda_design_invocations=0,
        range_kernel_sha256=hashlib.sha256(range_kernel.read_bytes()).hexdigest(),
        change_kernel_sha256=hashlib.sha256(change_kernel.read_bytes()).hexdigest(),
        revisions=4, genesis_shortlist=1, revised_shortlist=2,
        lock_conflict_zero_authority_writes=True, lock_removal_zero_authority_writes=True,
        lock_growth_and_inheritance=True, historical_retry_preserves_frozen_pool=True,
        checkpoint_retrieval_units_unchanged=True, restore_units_equal=True,
        archive_restore_equal=True, doctors_passed=True, limits=changes.LIMITS)
    save('summary.json', summary)
    print(json.dumps(summary, ensure_ascii=True))


if __name__ == '__main__':
    main()
