"""Run explicit ideal-circuit analytic comparisons and isolated JSON archive recovery.

Requires an explicitly installed local ngspice console executable. This is a
developer backend experiment, not a semiconductor, PCB or hardware qualification.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys

import evidence_base as eb
from spice_runner import d_path


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def authority(root):
    return {p.relative_to(root).as_posix(): digest(p)
            for folder in ('objects', 'records') for p in sorted((root / folder).rglob('*')) if p.is_file()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--solver', type=Path, required=True)
    parser.add_argument('--run-dir', type=Path, required=True)
    options = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    solver = d_path(options.solver)
    run = d_path(options.run_dir, exists=False)
    require(run.is_relative_to(checkout / '.runtime'), 'Experiment must be below checkout .runtime')
    require(not run.exists() and run.parent.is_dir(), 'Fresh experiment directory and existing parent required')
    run.mkdir()
    commands = []

    def save(name, value):
        path = run / name
        path.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + '\n', encoding='utf-8')
        return path

    implementation_sources = {'backend': checkout / 'scripts/spice_runner.py',
                              'schema': checkout / 'knowledge/schemas/spice-simulation-v1.schema.json',
                              'verification-protocol': Path(__file__).resolve()}
    frozen_implementation = {}
    for label, source in implementation_sources.items():
        snapshot = run / (label + '-snapshot.txt')
        snapshot.write_bytes(source.read_bytes())
        frozen_implementation[label] = {'source': str(source), 'snapshot': str(snapshot), 'sha256': digest(snapshot)}
    save('frozen-implementation.json', frozen_implementation)

    def invoke(label, script, arguments, expected=0):
        command = [sys.executable, '-O', str(checkout / 'scripts' / script), *map(str, arguments)]
        result = subprocess.run(command, cwd=checkout, capture_output=True, timeout=180)
        stdout, stderr = run / (label + '.stdout.txt'), run / (label + '.stderr.txt')
        stdout.write_bytes(result.stdout)
        stderr.write_bytes(result.stderr)
        commands.append({'label': label, 'arguments': command, 'exit_code': result.returncode,
                         'expected_exit': expected, 'stdout_sha256': digest(stdout), 'stderr_sha256': digest(stderr)})
        save('commands.json', commands)
        require(result.returncode == expected, 'Unexpected CLI result: ' + label + ': ' + result.stderr.decode('utf-8', 'replace')[:500])
        return json.loads(result.stdout) if expected == 0 else None

    divider = {'schema_version': 1, 'kind': 'spice-circuit-request', 'circuit_id': 'divider',
               'nodes': ['0', 'input', 'output'], 'components': [
                   {'id': 'supply', 'type': 'VDC', 'nodes': ['input', '0'], 'dc_v': '12'},
                   {'id': 'top', 'type': 'R', 'nodes': ['input', 'output'], 'value_si': '1000'},
                   {'id': 'bottom', 'type': 'R', 'nodes': ['output', '0'], 'value_si': '2000'}],
               'analysis': {'type': 'op'}}
    changed = copy.deepcopy(divider)
    changed['circuit_id'] = 'changed_divider'
    changed['components'][2]['value_si'] = '1000'
    rc = {'schema_version': 1, 'kind': 'spice-circuit-request', 'circuit_id': 'rc_ramp',
          'nodes': ['0', 'input', 'output'], 'components': [
              {'id': 'supply', 'type': 'VPULSE', 'nodes': ['input', '0'], 'pulse': {
                  'low_v': '0', 'high_v': '5', 'delay_s': '0.001', 'rise_s': '0.00001',
                  'fall_s': '0.00001', 'width_s': '0.02', 'period_s': '0.03'}},
              {'id': 'resistor', 'type': 'R', 'nodes': ['input', 'output'], 'value_si': '1000'},
              {'id': 'capacitor', 'type': 'C', 'nodes': ['output', '0'], 'value_si': '0.000001'}],
          'analysis': {'type': 'tran', 'step_s': '0.000005', 'stop_s': '0.008'}}
    reports = {}
    for label, request in [('divider', divider), ('changed-divider', changed), ('rc-ramp', rc)]:
        path = save(label + '-request.json', request)
        invoke(label, 'spice_runner.py', ['--request', path, '--solver', solver, '--run-dir', run / label])
        report = json.loads((run / label / 'report.json').read_text(encoding='utf-8'))
        require(report['summary'] == {'state': 'completed', 'numerical_solution': 'observed',
                                     'electrical_acceptance': 'not-run', 'host_verification': 'not-run', 'record': 'unverified'},
                'Numerical observation/engineering boundary lost')
        require(report['before'] == report['after'], 'Tool/input changed during simulation')
        for implementation_label in ('backend', 'schema'):
            require(report['before']['implementation'][implementation_label]['sha256'] == frozen_implementation[implementation_label]['sha256'],
                    'Simulation did not use frozen implementation: ' + implementation_label)
        require(report['request'] == request, 'Report request mismatch')
        for name, item in report['files'].items():
            require(digest(run / label / name) == item['sha256'], 'Output hash mismatch: ' + name)
        reports[label] = report

    observed = {label: reports[label]['numerical_result']['node_voltages_v']['output'][0]
                for label in ('divider', 'changed-divider')}
    require(abs(observed['divider'] - 8) <= 1e-8, 'Divider differs from 12*2000/(1000+2000)')
    require(abs(observed['changed-divider'] - 6) <= 1e-8, 'Changed divider differs from 12*1000/(1000+1000)')
    require(abs(observed['changed-divider'] - 8) > 0.001, 'Changed value did not fail frozen 8V nominal check')
    trace = reports['rc-ramp']['numerical_result']
    times, volts = trace['time_s'], trace['node_voltages_v']['output']
    require(len(times) == len(volts) and len(times) > 100, 'RC waveform coverage missing')
    tau, rise, delay = 0.001, 0.00001, 0.001
    errors = [abs(v - 5 * (1 - tau / rise * (-math.expm1(-rise / tau)) * math.exp(-(t - delay - rise) / tau)))
              for t, v in zip(times, volts) if t >= delay + rise]
    require(len(errors) > 100 and max(errors) <= 0.005, 'RC differs from finite-ramp analytic solution')
    require(max(abs(v) for t, v in zip(times, volts) if t < delay) <= 1e-10, 'Unexpected RC pre-stimulus response')
    analytic = {'kind': 'developer-analytic-solver-comparison', 'scope': 'Ideal nominal divider and finite-ramp RC only',
                'divider_output_v': observed, 'divider_absolute_tolerance_v': 1e-8,
                'frozen_8v_check': {'target_v': 8, 'absolute_tolerance_v': 0.001,
                                    'original_passed': True, 'changed_passed': False},
                'rc_points': len(times), 'rc_post_ramp_compared_points': len(errors),
                'rc_max_absolute_error_v': max(errors), 'rc_absolute_tolerance_v': 0.005,
                'rc_formula': 'V*(1-tau/tr*(1-exp(-tr/tau))*exp(-(t-td-tr)/tau)), t>=td+tr',
                'thresholds_fixed_in_script_before_execution': True, 'engineering_acceptance': 'not-run'}
    save('analytic-comparison.json', analytic)

    for label, mode in [('unknown', 'unknown'), ('injection', 'injection')]:
        invalid = copy.deepcopy(divider)
        if mode == 'unknown':
            invalid['components'][1]['value_si'] = None
        else:
            invalid['components'][1]['value_si'] = '1000\n.include private-file'
        path = save(label + '-request.json', invalid)
        invoke(label, 'spice_runner.py', ['--request', path, '--solver', solver, '--run-dir', run / label], expected=1)
        require(not (run / label).exists(), 'Rejected input created a simulation run')
    preserve = digest(run / 'divider' / 'report.json')
    invoke('existing-output', 'spice_runner.py', ['--request', run / 'divider-request.json',
                                                '--solver', solver, '--run-dir', run / 'divider'], expected=1)
    require(digest(run / 'divider' / 'report.json') == preserve, 'Existing run overwritten')

    store = run / 'knowledge'
    record_ids = []
    for label in reports:
        request_record = invoke(label + '-archive-request', 'kb.py', ['--root', store, 'ingest',
            run / (label + '-request.json'), '--uri', 'run://spice-r15/' + label + '/request', '--kind', 'pipeline-run'])['record_id']
        record_ids.append(request_record)
        for name in ('report.json', 'circuit.cir', 'waveform.raw', 'solver.log', 'stdout.bin', 'stderr.bin', 'empty-scripts/spinit'):
            response = invoke(label + '-archive-' + name.replace('.', '-').replace('/', '-'), 'kb.py', ['--root', store, 'ingest',
                run / label / name, '--uri', 'run://spice-r15/' + label + '/' + name,
                '--kind', 'pipeline-run', '--derived-from', request_record])
            record_ids.append(response['record_id'])
    record_ids.append(invoke('archive-analytic', 'kb.py', ['--root', store, 'ingest', run / 'analytic-comparison.json',
        '--uri', 'run://spice-r15/analytic-comparison', '--kind', 'evaluation-report'])['record_id'])
    for label, item in frozen_implementation.items():
        snapshot = Path(item['snapshot'])
        require(digest(Path(item['source'])) == digest(snapshot) == item['sha256'], 'Implementation changed: ' + label)
        record_ids.append(invoke('archive-' + label, 'kb.py', ['--root', store, 'ingest', snapshot,
            '--uri', 'run://spice-r15/' + label, '--kind', 'pipeline-run'])['record_id'])
    invoke('index', 'evidence_base.py', ['--root', store, 'index'])
    original_doctor = invoke('doctor', 'evidence_base.py', ['--root', store, 'doctor'])
    require(original_doctor['ok'], 'Original doctor failed')
    require(eb.evaluation_snapshot(store)['units'] == [], 'Simulation diagnostics entered retrieval')
    invoke('backup', 'evidence_base.py', ['--root', store, 'backup', run / 'backup.zip'])
    restored = run / 'restored'
    invoke('restore', 'evidence_base.py', ['--root', store, 'restore', run / 'backup.zip', restored])
    invoke('restore-index', 'evidence_base.py', ['--root', restored, 'index'])
    restored_doctor = invoke('restore-doctor', 'evidence_base.py', ['--root', restored, 'doctor'])
    require(restored_doctor['ok'] and eb.evaluation_snapshot(restored)['units'] == [], 'Restored doctor/units incorrect')
    require(authority(store) == authority(restored), 'Restored authority differs')
    for record_id in record_ids:
        record, path = eb.load_record(restored, record_id)
        require(record['status'] == 'unverified', 'Archive upgraded review status')
        require(record['sha256'] == digest(path), 'Restored record content mismatch')
    for label, item in frozen_implementation.items():
        require(digest(Path(item['source'])) == item['sha256'], 'Implementation changed before completion: ' + label)
    result = {'solver_calls': 3, 'analytic': analytic, 'rejected_requests': 2, 'existing_output_rejected': True,
              'cli_commands': len(commands), 'archive_records': len(record_ids), 'authority_byte_equal': True,
              'doctor_ok': True, 'restored_doctor_ok': True, 'searchable_units': 0, 'main_corpus_modified': False,
              'records': record_ids, 'limits': 'Developer ideal-circuit backend experiment; no chip, EDA, PCB or hardware acceptance.'}
    save('summary.json', result)
    print(json.dumps({key: value for key, value in result.items() if key not in ('analytic', 'records')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
