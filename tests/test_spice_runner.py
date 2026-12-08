"""Finite ideal-circuit solver boundary tests; no hardware acceptance claims."""
import copy
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from jsonschema import ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import spice_runner as sr

RUNTIME = ROOT / '.runtime/jlceda-r15-worker'
SOLVER = ROOT / '.runtime/tools/ngspice47/Spice64/bin/ngspice_con.exe'


def divider():
    return {'schema_version': 1, 'kind': 'spice-circuit-request', 'circuit_id': 'divider',
            'nodes': ['0', 'VIN', 'OUT'], 'components': [
                {'id': 'supply', 'type': 'VDC', 'nodes': ['VIN', '0'], 'dc_v': '12'},
                {'id': 'upper', 'type': 'R', 'nodes': ['VIN', 'OUT'], 'value_si': '1000'},
                {'id': 'lower', 'type': 'R', 'nodes': ['OUT', '0'], 'value_si': '2000'}],
            'analysis': {'type': 'op'}}


def rc():
    value = divider()
    value['components'][0] = {'id': 'pulse', 'type': 'VPULSE', 'nodes': ['VIN', '0'], 'pulse': {
        'low_v': '0', 'high_v': '5', 'delay_s': '0.001', 'rise_s': '0.00001',
        'fall_s': '0.00001', 'width_s': '0.02', 'period_s': '0.03'}}
    value['components'][2] = {'id': 'cap', 'type': 'C', 'nodes': ['OUT', '0'], 'value_si': '0.000001'}
    value['analysis'] = {'type': 'tran', 'step_s': '0.000005', 'stop_s': '0.008'}
    return value


def op_raw():
    return (b'Title: bounded ideal r c v circuit v1\nDate: fixture\nCommand: fixture\n'
            b'Plotname: Operating Point\nFlags: real\nNo. Variables: 2\nNo. Points: 1\n'
            b'Variables:\n0 v(n1) voltage\n1 v(n2) voltage\nValues:\n0 12\n8\n')


class SpiceRunnerTests(unittest.TestCase):
    def setUp(self):
        RUNTIME.mkdir(parents=True, exist_ok=True)
        self.parent = RUNTIME.resolve()
        self.folder = Path(tempfile.mkdtemp(prefix='test-spice-', dir=self.parent)).resolve()
        self.addCleanup(self.cleanup)
        self.source = self.folder / 'request.json'
        self.solver = self.folder / 'bin/ngspice.exe'
        self.solver.parent.mkdir()
        self.solver.write_bytes(b'caller-trusted-test-fixture-not-executable')
        self.source.write_text(json.dumps(divider()), encoding='utf-8')
        self.output = self.folder / 'run'

    def cleanup(self):
        if not self.folder.exists():
            return
        actual = self.folder.resolve(strict=True)
        self.assertEqual(actual.parent, self.parent)
        self.assertTrue(actual.name.startswith('test-spice-'))
        if os.name == 'nt':
            self.assertEqual(actual.drive.lower(), 'd:')
        shutil.rmtree(actual)

    def fake(self, args, cwd, environment, timeout):
        self.assertEqual(args, [str(self.solver), '-n', '-b', '-r', 'waveform.raw', '-o', 'solver.log', 'circuit.cir'])
        self.assertEqual(timeout, 15000)
        self.assertEqual(environment['SPICE_ASCIIRAWFILE'], '1')
        self.assertEqual(environment['SPICE_SCRIPTS'], str(cwd / 'empty-scripts'))
        self.assertNotIn('HOME', environment)
        self.assertNotIn('OMP_NUM_THREADS', environment)
        self.assertNotIn('PATH', environment)
        (cwd / 'waveform.raw').write_bytes(op_raw())
        (cwd / 'solver.log').write_bytes(b'No. of Data Rows : 1\n')
        return {'transport': 'completed', 'exit_code': 0, 'error': None, 'duration_ms': 1,
                'stdout_bytes': b'solver output\n', 'stderr_bytes': b''}

    def simulate(self, runner=None, **options):
        return sr.simulate(self.source, self.solver, self.output, only_d=False, runner=runner or self.fake, **options)

    def test_schema_and_deterministic_mapping(self):
        first, mapping, schema_sha = sr.generate_netlist(divider())
        self.assertEqual(sr.generate_netlist(divider())[0], first)
        self.assertEqual(mapping['nodes'], {'0': '0', 'VIN': 'n1', 'OUT': 'n2'})
        self.assertIn(b'V1 n1 0 DC 12\nR2 n1 n2 1000\nR3 n2 0 2000', first)
        self.assertEqual(len(schema_sha), 64)
        self.assertIn(b'.tran 0.000005 0.008 0 0.000005', sr.generate_netlist(rc())[0])

    def test_unknown_preserved_in_input_but_prevents_execution(self):
        value = divider()
        value['components'][0]['dc_v'] = None
        with self.assertRaisesRegex(ValueError, 'Unknown'):
            sr.generate_netlist(value)
        self.assertIsNone(value['components'][0]['dc_v'])

    def test_input_injection_and_schema_extra_keys(self):
        mutations = [lambda v: v.update(include='evil.lib'),
                     lambda v: v['components'][0].update(model='.include evil'),
                     lambda v: v['components'][0].update(dc_v='1\n.control\nshell bad'),
                     lambda v: v['components'][0].update(dc_v='1\n'),
                     lambda v: v['components'][0].update(id='supply\n'),
                     lambda v: v['nodes'].append('x) .include evil'),
                     lambda v: v['analysis'].update(type='ac'),
                     lambda v: v['components'][1].update(type='B')]
        for change in mutations:
            value = divider()
            change(value)
            with self.subTest(value=value), self.assertRaises(ValidationError):
                sr.generate_netlist(value)

    def test_strict_json_rejects_duplicate_nonfinite_and_nonutf8(self):
        for data in [b'{"x":1,"x":2}', b'{"ok":1,"\\u006fk":2}', b'{"x":NaN}',
                     b'{"x":Infinity}', b'{"x":1e999}', b'{"x":9007199254740993}', b'{} {}', b'\xff', b'x' * (sr.MAX_INPUT + 1)]:
            with self.subTest(data=data[:50]), self.assertRaises((ValueError, UnicodeError)):
                sr.strict_json(data)

    def test_case_identity_terminal_and_topology_failures(self):
        mutations = [lambda v: v['nodes'].append('vin'),
                     lambda v: v['nodes'].remove('0'),
                     lambda v: v['components'][1].update(id='SUPPLY'),
                     lambda v: v['components'][1].update(nodes=['VIN', 'missing']),
                     lambda v: v['components'][1].update(nodes=['OUT', 'OUT']),
                     lambda v: v['components'][2].update(type='C'),
                     lambda v: v['components'][1].update(type='C')]
        # Capacitor replacing just one divider resistor remains DC-connected through the other.
        for change in mutations[:5]:
            value = divider();change(value)
            with self.assertRaises(ValueError):
                sr.generate_netlist(value)
        value = divider()
        value['components'][1]['type'] = 'C'
        value['components'][2]['type'] = 'C'
        with self.assertRaisesRegex(ValueError, 'DC R/V path'):
            sr.generate_netlist(value)
        value = divider()
        value['components'].append({'id': 'parallel', 'type': 'VDC', 'nodes': ['VIN', '0'], 'dc_v': '12'})
        with self.assertRaisesRegex(ValueError, 'voltage-source loop'):
            sr.generate_netlist(value)

    def test_magnitude_sign_transient_and_pulse_budgets(self):
        for literal in ['0', '-1', '1e-100', '1e100']:
            value = divider();value['components'][1]['value_si'] = literal
            with self.assertRaises(ValueError):
                sr.generate_netlist(value)
        value = rc();value['analysis']['step_s'] = '1e-12'
        with self.assertRaisesRegex(ValueError, 'budget'):
            sr.generate_netlist(value)
        value = rc();value['components'][0]['pulse']['period_s'] = '0.001'
        with self.assertRaisesRegex(ValueError, 'exceeds period'):
            sr.generate_netlist(value)

    def test_real_ascii_operating_point_and_raw_failure_cases(self):
        value = divider();mapping = sr.generate_netlist(value)[1]
        result = sr.parse_raw(op_raw(), value, mapping)
        self.assertEqual(result['node_voltages_v'], {'VIN': [12.0], 'OUT': [8.0]})
        for data in [op_raw().replace(b'Flags: real', b'Flags: complex'),
                     op_raw().replace(b'Operating Point', b'Transient Analysis'),
                     op_raw().replace(b'v(n2)', b'v(n1)'),
                     op_raw().replace(b'1 v(n2)', b'3 v(n2)'),
                     op_raw().replace(b'0 12', b'1 12'),
                     op_raw().replace(b'\n8\n', b'\nNaN\n'),
                     op_raw().replace(b'\n8\n', b'\n1e999\n'),
                     op_raw().replace(b'No. Points: 1', b'No. Points: 2'),
                     op_raw().replace(b'No. Points: 1', b'No. Points: 100000').replace(b'No. Variables: 2', b'No. Variables: 128'),
                     op_raw() + b'0 1\n2\n', op_raw()[:-3], op_raw() + op_raw()]:
            with self.subTest(data=data[-60:]), self.assertRaises(ValueError):
                sr.parse_raw(data, value, mapping)

    def test_transient_time_order_and_terminal_coverage(self):
        value = rc();mapping = sr.generate_netlist(value)[1]
        data = (b'Title: fixture\nPlotname: Transient Analysis\nFlags: real\nNo. Variables: 3\nNo. Points: 2\n'
                b'Variables:\n0 time time\n1 v(n1) voltage\n2 v(n2) voltage\nValues:\n0 0\n0\n0\n1 .008\n5\n4.99\n')
        self.assertEqual(sr.parse_raw(data, value, mapping)['time_s'], [0, 0.008])
        for mutated in [data.replace(b'1 .008', b'1 0'), data.replace(b'1 .008', b'1 .007')]:
            with self.assertRaisesRegex(ValueError, 'coverage/order'):
                sr.parse_raw(mutated, value, mapping)
        tiny = copy.deepcopy(value)
        tiny['analysis'] = {'type': 'tran', 'step_s': '1e-18', 'stop_s': '2e-18'}
        for endpoint in [b'1e-18', b'3e-18']:
            with self.assertRaisesRegex(ValueError, 'coverage/order'):
                sr.parse_raw(data.replace(b'1 .008', b'1 ' + endpoint), tiny, mapping)

    def test_report_retains_input_tool_output_and_no_electrical_acceptance(self):
        # patch.dict clears/repopulates the native Windows environment on exit;
        # empty inherited GIT_CONFIG_VALUE_* entries then disappear for children.
        # Replace only the Python mapping read by the provider, never native env.
        parent_environment = os.environ
        polluted = dict(parent_environment, SPICE_ASCIIRAWFILE='0', SPICE_SCRIPTS='C:/bad',
                        NGSPICE_INPUT_DIR='C:/bad', OMP_NUM_THREADS='99', HOME='C:/bad')
        with patch.object(sr.os, 'environ', polluted):
            report = self.simulate()
        self.assertIs(os.environ, parent_environment)
        self.assertEqual(report['summary']['state'], 'completed')
        self.assertEqual(report['summary']['electrical_acceptance'], 'not-run')
        self.assertEqual(report['summary']['record'], 'unverified')
        self.assertEqual(report['before'], report['after'])
        self.assertEqual(report['before']['implementation']['schema']['sha256'], report['request_schema_sha256'])
        self.assertTrue(report['before']['implementation']['jsonschema']['version'])
        self.assertEqual(report['process']['stdout_sha256'], sr.digest(b'solver output\n'))
        self.assertEqual(json.loads((self.output / 'report.json').read_text(encoding='utf8')), report)
        with self.assertRaisesRegex(ValueError, 'must be new'):
            self.simulate()

    def test_source_solver_generated_and_startup_changes_fail_closed(self):
        for target in ['source', 'solver', 'netlist', 'startup']:
            with self.subTest(target=target):
                self.output = self.folder / ('run-' + target)
                def mutate(args, cwd, env, timeout):
                    raw = self.fake(args, cwd, env, timeout)
                    path = {'source': self.source, 'solver': self.solver,
                            'netlist': cwd / 'circuit.cir', 'startup': cwd / 'empty-scripts/spinit'}[target]
                    path.write_bytes(path.read_bytes() + b'\n')
                    return raw
                report = self.simulate(mutate)
                self.assertEqual(report['summary']['state'], 'incomplete')
                self.assertEqual(report['summary']['numerical_solution'], 'unknown')

    def test_transport_stderr_and_diagnostic_logs_are_not_solver_acceptance(self):
        for index, kind in enumerate(['timeout', 'output-limit', 'exit', 'stderr', 'singular', 'warning', 'missing-raw']):
            self.output = self.folder / ('failure-' + str(index))
            def runner(args, cwd, env, timeout):
                raw = self.fake(args, cwd, env, timeout)
                if kind in ('timeout', 'output-limit'):
                    raw.update(transport=kind, exit_code=-1, error=kind)
                elif kind == 'exit':
                    raw['exit_code'] = 1
                elif kind == 'stderr':
                    raw['stderr_bytes'] = b'diagnostic'
                elif kind == 'missing-raw':
                    (cwd / 'waveform.raw').unlink()
                else:
                    (cwd / 'solver.log').write_text('singular matrix' if kind == 'singular' else 'Warning: review')
                return raw
            report = self.simulate(runner)
            self.assertEqual(report['summary']['state'], 'incomplete')
            self.assertTrue(report['diagnostics'])

    def test_schema_mutation_after_generation_invalidates_report(self):
        schema = self.folder / 'schema.json'
        schema.write_bytes(sr.SCHEMA.read_bytes())
        def mutate(args, cwd, env, timeout):
            raw = self.fake(args, cwd, env, timeout)
            schema.write_bytes(schema.read_bytes() + b'\n')
            return raw
        with patch.object(sr, 'SCHEMA', schema):
            report = self.simulate(mutate)
        self.assertEqual(report['summary']['state'], 'incomplete')
        self.assertIn('Postcheck', report['diagnostics'][-1])

    def test_real_process_deadline_and_stream_budget(self):
        self.output.mkdir()
        env = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR') if key in os.environ}
        env.update(TEMP=str(self.output), TMP=str(self.output), PYTHONDONTWRITEBYTECODE='1')
        timeout = sr.run_process([sys.executable, '-c', 'import time;time.sleep(5)'], self.output, env, 100)
        self.assertEqual(timeout['transport'], 'timeout')
        flood = sr.run_process([sys.executable, '-c', 'import sys;sys.stdout.buffer.write(b"x"*2000000)'], self.output, env, 5000)
        self.assertEqual(flood['transport'], 'output-limit')
        self.assertLessEqual(len(flood['stdout_bytes']), sr.MAX_OUTPUT)
        with patch.object(sr, 'MAX_FILE', 4096):
            file_flood = sr.run_process([sys.executable, '-c', 'from pathlib import Path;Path("large.raw").write_bytes(b"x"*32768)'],
                                       self.output, env, 5000)
        self.assertEqual(file_flood['transport'], 'output-limit')

    def test_final_report_budget_is_incomplete_and_discards_json_waveform(self):
        with patch.object(sr, 'MAX_RUN_BYTES', 1000):
            report = self.simulate()
        self.assertEqual(report['summary']['state'], 'incomplete')
        self.assertIsNone(report['numerical_result'])
        self.assertIn('Final report/run byte budget', report['diagnostics'][-1])

    def test_unexpected_solver_files_are_not_complete(self):
        def extra(args, cwd, env, timeout):
            raw = self.fake(args, cwd, env, timeout)
            (cwd / 'unexpected').mkdir()
            return raw
        report = self.simulate(extra)
        self.assertEqual(report['summary']['state'], 'incomplete')
        self.assertIn('Unexpected run directory', report['diagnostics'][0])

    def test_paths_cli_json_errors_and_output_protection(self):
        for path in ['C:/data', 'D:relative', '../relative', 'D:/a:stream']:
            with self.assertRaises(ValueError):
                sr.d_path(path)
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/spice_runner.py'), '--request', 'C:/bad',
                                 '--solver', str(self.solver), '--run-dir', str(self.output)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn('error', json.loads(result.stderr))

    @unittest.skipUnless(SOLVER.is_file(), 'Real ngspice47 tool unavailable')
    def test_real_solver_divider_and_rc_against_independent_analytic_values(self):
        report = sr.simulate(self.source, SOLVER, self.output, only_d=os.name == 'nt')
        self.assertEqual(report['summary']['state'], 'completed', report['diagnostics'])
        self.assertAlmostEqual(report['numerical_result']['node_voltages_v']['OUT'][0], 8, places=9)
        self.source.write_text(json.dumps(rc()), encoding='utf8')
        output = self.folder / 'rc-run'
        report = sr.simulate(self.source, SOLVER, output, only_d=os.name == 'nt')
        self.assertEqual(report['summary']['state'], 'completed', report['diagnostics'])
        waveform = report['numerical_result']
        errors = []
        tau, rise, delay = 0.001, 0.00001, 0.001
        for t, voltage in zip(waveform['time_s'], waveform['node_voltages_v']['OUT']):
            if t >= delay + rise:
                expected = 5 * (1 - tau / rise * (1 - math.exp(-rise / tau)) * math.exp(-(t-delay-rise) / tau))
                errors.append(abs(voltage - expected))
        self.assertGreater(len(errors), 100)
        self.assertLess(max(errors), 0.005)


if __name__ == '__main__':
    unittest.main()
