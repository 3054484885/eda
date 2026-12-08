"""Source-bound solver orchestration; numerical results never approve a model."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import kb
import spice_model_evidence as me
import spice_model_runner as mr
import spice_runner as sr
from test_spice_model_evidence import create_model_fixture


def prepare(folder):
    fixture = create_model_fixture(folder)
    model = folder/'numerical.lib'
    model.write_bytes(b'.SUBCKT DIV VIN OUT\nR1 VIN OUT 1000\nR2 OUT 0 2000\n.ENDS DIV\n')
    mid = kb.add(fixture['root'], model, 'synthetic://r17/model', kind='pipeline-run')
    plan = dict(fixture['model_plan'], model_record_id=mid, subcircuit='DIV', model_claims=[],
                ports=[dict(model_port='VIN', datasheet_field=None, reason='Explicit testbench'),
                       dict(model_port='OUT', datasheet_field=None, reason='Explicit testbench')])
    p = folder/'plan.json'
    p.write_bytes(eb.encode(plan))
    archive = me.import_packet(fixture['root'], p)
    packet = me.resolve_packet(fixture['root'], archive['packet_record_id'])['packet']
    request = dict(schema_version=1, kind='spice-model-circuit-request', circuit_id='testbench',
        execution_scope='numerical-experiment', nodes=['0', 'VIN', 'OUT'],
        components=[dict(id='supply', type='VDC', nodes=['VIN', '0'], dc_v='12')], analysis={'type':'op'},
        model=dict(packet_record_id=archive['packet_record_id'], source_sha256=sr.digest(model.read_bytes()),
                   subcircuit='DIV', compatibility='psa',
                   ports=[dict(model_port='VIN', node='VIN'), dict(model_port='OUT', node='OUT')],
                   acknowledged_issue_codes=sorted({i['code'] for i in packet['issues']})))
    return fixture, model, request


class ModelRunnerTests(unittest.TestCase):
    def setUp(self):
        (ROOT/'.runtime').mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.fixture, self.model, self.request = prepare(self.folder)
        self.path = self.folder/'request.json'
        self.path.write_bytes(eb.encode(self.request))
        self.solver = self.folder/'bin/solver.exe'
        self.solver.parent.mkdir()
        self.solver.write_bytes(b'Trusted synthetic solver fixture')
        self.calls = 0

    def fake(self, args, directory, environment, timeout):
        self.calls += 1
        self.assertEqual(environment['SPICE_SCRIPTS'], str(directory/'empty-scripts'))
        self.assertIn(b'set ngbehavior=ps', (directory/'empty-scripts/spinit').read_bytes())
        self.assertNotIn(b'.include', (directory/'circuit.cir').read_bytes().lower())
        (directory/'waveform.raw').write_bytes(b'Title: synthetic\nDate: fixed\nCommand: fixture\n'
            b'Plotname: Operating Point\nFlags: real\nNo. Variables: 2\nNo. Points: 1\n'
            b'Variables:\n0 v(n1) voltage\n1 v(n2) voltage\nValues:\n0 12\n8\n')
        (directory/'solver.log').write_bytes(b'No. of Data Rows : 1\n')
        return dict(transport='completed', exit_code=0, error=None, duration_ms=1, stdout_bytes=b'', stderr_bytes=b'')

    def run_model(self, runner=None, output='run'):
        return mr.simulate_model(self.fixture['root'], self.path, self.solver, self.folder/output,
                                 only_d=False, runner=runner or self.fake)

    def test_compiled_model_uses_shared_engine_and_preserves_unresolved_evidence(self):
        report = self.run_model()
        self.assertEqual(report['kind'], 'spice-model-simulation-report')
        self.assertEqual(report['numerical_result']['node_voltages_v']['OUT'], [8.0])
        self.assertEqual(report['summary']['state'], 'completed')
        self.assertEqual(report['summary']['electrical_acceptance'], 'not-run')
        self.assertEqual(report['before'], report['after'])
        self.assertEqual(report['before']['implementation']['binding']['summary']['engineering'], 'unverified')
        self.assertEqual(self.calls, 1)

    def test_unknown_or_changed_evidence_refuses_before_creating_run_or_starting_solver(self):
        for change in ('unknown', 'hash', 'missing-ack'):
            request = copy.deepcopy(self.request)
            if change == 'unknown':
                request['components'][0]['dc_v'] = None
            elif change == 'hash':
                request['model']['source_sha256'] = '0'*64
            else:
                request['model']['acknowledged_issue_codes'] = []
            self.path.write_bytes(eb.encode(request))
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.run_model(output=change)
            self.assertFalse((self.folder/change).exists())
        self.assertEqual(self.calls, 0)

    def test_superseded_model_refuses_before_execution(self):
        self.model.write_bytes(self.model.read_bytes()+b'* revision\n')
        kb.add(self.fixture['root'], self.model, 'synthetic://r17/model', kind='pipeline-run')
        with self.assertRaisesRegex(ValueError, 'superseded'):
            self.run_model()
        self.assertEqual(self.calls, 0)

    def test_dependency_update_during_solver_is_incomplete_even_with_numerical_output(self):
        def mutate(*args):
            result = self.fake(*args)
            self.model.write_bytes(self.model.read_bytes()+b'* update\n')
            kb.add(self.fixture['root'], self.model, 'synthetic://r17/model', kind='pipeline-run')
            return result
        report = self.run_model(mutate)
        self.assertEqual(report['summary']['state'], 'incomplete')
        self.assertEqual(report['summary']['numerical_solution'], 'unknown')
        self.assertTrue(any('Postcheck' in item for item in report['diagnostics']))
        self.assertEqual(report['summary']['record'], 'unverified')

    def test_bad_raw_zero_exit_is_not_completion(self):
        def malformed(*args):
            result = self.fake(*args)
            (args[1]/'waveform.raw').write_bytes(b'incomplete')
            return result
        self.assertEqual(self.run_model(malformed)['summary']['state'], 'incomplete')

    def test_existing_run_and_invalid_schema_cannot_start_solver(self):
        (self.folder/'run').mkdir()
        with self.assertRaisesRegex(ValueError, 'new'):
            self.run_model()
        self.path.write_bytes(b'{"schema_version":1,"schema_version":1}')
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            self.run_model(output='another')
        self.assertEqual(self.calls, 0)


if __name__ == '__main__':
    unittest.main()
