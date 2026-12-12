import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from scripts.circuit_connectivity import compile_connectivity
from scripts.visual_evidence import build_visual_messages
from tests.test_model_circuit_candidates import output
from tests.test_visual_evidence import pdf_bytes


def fixture():
    content = output()
    circuit = content['circuits'][0]
    circuit['components'][0]['pins'] = circuit['components'][0]['pins'][:1]
    second = copy.deepcopy(circuit['components'][0])
    second['id'] = 'symbol2'
    circuit['components'].append(second)
    circuit['nets'][0]['members'].append({'component_id': 'symbol2', 'pin_id': 'terminalA'})
    _, manifest = build_visual_messages(pdf_bytes(), [1], task='synthetic fixture')
    bindings = {'circuit_id': 'circuit1', 'evidence': 'synthetic mapping, no host evidence',
        'components': [
            {'source_component_id': source, 'id': target, 'ref': ref,
             'deviceUuid': '2' * 32, 'libraryUuid': '1' * 32,
             'evidence': 'synthetic device binding', 'pins': [
                 {'source_pin_id': 'terminalA', 'number': '1', 'name': 'P', 'evidence': 'synthetic pin mapping'}]}
            for source, target, ref in [('symbol1', 'target-a', 'U1'), ('symbol2', 'target-b', 'U2')]],
        'nets': [{'source_net_id': 'net1', 'id': 'target-net', 'name': 'VCC', 'evidence': 'explicit synthetic target label'}]}
    return content, manifest, bindings, {'projectId': 'synthetic-project', 'documentId': 'synthetic-page'}


class CircuitConnectivityTests(unittest.TestCase):
    def test_explicit_targets_preserve_candidate_graph_and_never_claim_host_write(self):
        args = fixture()
        before = copy.deepcopy(args)
        result = compile_connectivity(*args)
        self.assertEqual(args, before)
        self.assertEqual(result['connectivity']['schemaVersion'], '1.4')
        self.assertEqual(len(result['connectivity']['connections']), 2)
        self.assertEqual(result['generation']['state'], 'offline-candidate')
        self.assertIn('target-bindings-caller-declared-not-host-verified', result['generation']['blockers'])
        args[2]['components'].clear()
        self.assertEqual(len(result['provenance']['bindings']['components']), 2)

    def test_unknown_and_missing_pins_are_not_implied_nc(self):
        for change in ('unknown', 'missing', 'extra', 'duplicate'):
            args = fixture()
            if change == 'unknown':
                args[0]['circuits'][0]['components'][0]['pins'][0]['connection_state'] = 'unknown'
                args[0]['circuits'][0]['nets'][0]['members'] = args[0]['circuits'][0]['nets'][0]['members'][1:]
            elif change == 'missing':
                args[2]['components'][0]['pins'].clear()
            else:
                pin = copy.deepcopy(args[2]['components'][0]['pins'][0])
                if change == 'extra':
                    pin['source_pin_id'] = 'absent'
                args[2]['components'][0]['pins'].append(pin)
            with self.subTest(change=change), self.assertRaises(ValueError):
                compile_connectivity(*args)

    def test_observed_pin_numbers_names_and_net_labels_cannot_silently_change(self):
        for field in ('number', 'name', 'net'):
            args = fixture()
            if field == 'net':
                args[0]['circuits'][0]['nets'][0]['name'] = 'OTHER'
            else:
                args[0]['circuits'][0]['components'][0]['pins'][0][field] = 'OTHER'
            with self.subTest(field=field), self.assertRaises(ValueError):
                compile_connectivity(*args)

    def test_target_identity_and_coverage_errors_fail(self):
        for change in ('bad_uuid', 'duplicate_ref', 'duplicate_id', 'missing_component',
                       'unknown_component', 'unknown_net', 'missing_net', 'bad_context', 'extra_key'):
            args = fixture()
            if change == 'bad_uuid': args[2]['components'][0]['deviceUuid'] = 'not-a-uuid'
            elif change == 'duplicate_ref': args[2]['components'][1]['ref'] = 'U1'
            elif change == 'duplicate_id': args[2]['components'][1]['id'] = 'target-a'
            elif change == 'missing_component': args[2]['components'].pop()
            elif change == 'unknown_component': args[2]['components'][1]['source_component_id'] = 'missing'
            elif change == 'unknown_net': args[2]['nets'][0]['source_net_id'] = 'missing'
            elif change == 'missing_net': args[2]['nets'].clear()
            elif change == 'bad_context': args[3]['documentId'] = ''
            else: args[2]['components'][0]['library_verified'] = True
            with self.subTest(change=change), self.assertRaises(ValueError): compile_connectivity(*args)

    def test_explicit_open_states_and_distinct_network_names(self):
        for state, expected in [('nc', {'noConnected': True}), ('unconnected', {'connectionState': 'unconnected'})]:
            args = fixture()
            args[0]['circuits'][0]['components'][0]['pins'][0]['connection_state'] = state
            args[0]['circuits'][0]['nets'][0]['members'].pop(0)
            pin = compile_connectivity(*args)['connectivity']['components'][0]['pins'][0]
            for key, value in expected.items(): self.assertEqual(pin[key], value)
        args = fixture()
        first = args[0]['circuits'][0]['nets'][0]
        second = copy.deepcopy(first)
        second['id'] = 'net2'
        second['members'] = [first['members'].pop()]
        args[0]['circuits'][0]['nets'].append(second)
        args[2]['nets'].append({**args[2]['nets'][0], 'source_net_id': 'net2', 'id': 'target-net2'})
        with self.assertRaisesRegex(ValueError, 'merge'): compile_connectivity(*args)

    @unittest.skipUnless(Path('D:/easyeda-agent/bin/easyeda.exe').is_file(), 'Pinned local EasyEDA executable unavailable')
    def test_actual_cli_accepts_compiled_visual_graph_with_synthetic_target_geometry(self):
        binary = Path('D:/easyeda-agent/bin/easyeda.exe')
        self.assertEqual(hashlib.sha256(binary.read_bytes()).hexdigest(),
                         'c46fc5475a307eacdeb5d48bc64bf3d489fe1f08b4c7aa1fee3be0967c762492')
        compiled = compile_connectivity(*fixture())
        connectivity = compiled['connectivity']
        connectivity['modules'] = [{'id': 'selected', 'name': 'synthetic visual graph',
                                    'coreComponents': ['target-a'], 'peripheralComponents': ['target-b']}]
        request = {'schemaVersion': 1, 'connectivity': connectivity,
            'sheet': {'minX': -1000, 'minY': -1000, 'maxX': 1000, 'maxY': 1000}, 'keepouts': [],
            'measurements': [{'designator': ref, 'x': x, 'y': 100, 'rotation': 0, 'mirror': False,
                'bbox': {'minX': x-20, 'minY': 80, 'maxX': x+20, 'maxY': 120},
                'pins': [{'number': '1', 'name': 'P', 'net': 'VCC', 'x': px, 'y': 100}]}
                for ref,x,px in [('U1',100,130),('U2',300,270)]],
            'layoutModules': [{'id': 'selected', 'title': 'SYNTHETIC', 'coreComponentId': 'target-a',
                               'netPolicies': {'target-net': 'direct'}}]}
        root = Path(__file__).resolve().parents[1]
        directory = Path(tempfile.mkdtemp(prefix='circuit-compose-', dir=root/'.runtime'))
        try:
            (directory/'input.json').write_text(json.dumps(request), encoding='utf-8')
            env = {**os.environ, 'EASYEDA_NO_AUTOSTART': '1', 'EASYEDA_AUDIT_DIR': str(directory/'audit'),
                   'EASYEDA_WORKFLOW_DIR': str(directory/'workflow')}
            for command in (['sch','lib-layout','--from','input.json','--out','compose.json'],
                            ['sch','compose','--from','compose.json','--out','plan.json']):
                result = subprocess.run([str(binary),*command],cwd=directory,env=env,capture_output=True,timeout=40)
                self.assertEqual(result.returncode,0,result.stderr.decode(errors='replace'))
            plan = json.loads((directory/'plan.json').read_text(encoding='utf-8-sig'))
            self.assertEqual(plan['connectivity']['connections'],connectivity['connections'])
            self.assertEqual(plan['connectivity']['projectId'],'synthetic-project')
            self.assertEqual(plan['connectivity']['documentId'],'synthetic-page')
            self.assertEqual(len(plan['layout']['placements']),2)
            self.assertEqual(len(plan['layout']['frames']),1)
            self.assertGreater(len(plan['layout']['wires']),0)
            if os.environ.get('EDA_KEEP_CIRCUIT_COMPOSE') == '1':
                receipt = {'state': 'offline-synthetic-only', 'host_write': 'not-run',
                    'placements': len(plan['layout']['placements']), 'wires': len(plan['layout']['wires']),
                    'files': {name: hashlib.sha256((directory/name).read_bytes()).hexdigest()
                              for name in ('input.json','compose.json','plan.json')}}
                (directory/'receipt.json').write_text(json.dumps(receipt,indent=2),encoding='utf-8')
                print('Retained evidence:',directory)
        finally:
            if os.environ.get('EDA_KEEP_CIRCUIT_COMPOSE') != '1': shutil.rmtree(directory)


if __name__ == '__main__': unittest.main()
