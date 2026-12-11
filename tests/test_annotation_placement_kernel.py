"""Actual C++ first-fit computation against canonical JSON contract and integer oracle.

Build explicitly with core/annotation-placement/build.ps1; no executable substitutes.
"""
import json
import random
import subprocess
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / '.runtime/r132-kernel/build/eda_annotation_placement_cli.exe'
CONTRACT = json.loads((ROOT / 'contracts/annotation-placement-v1.schema.json').read_text('utf-8'))
VALIDATOR = Draft202012Validator(CONTRACT)


def request(obstacles=None, labels=None):
    return dict(schema_version=1, kind='annotation-placement-request', unit='0.01inch',
                y_axis='up', obstacles=obstacles or [], labels=labels or [])


def label(name, *boxes):
    return dict(id=name, candidates=[dict(id=f'c{i}', box=box) for i, box in enumerate(boxes)])


def overlaps(a, b):
    return not (a[2] < b[0] or b[2] < a[0] or a[3] < b[1] or b[3] < a[1])


def oracle(payload):
    occupied = deepcopy(payload['obstacles'])
    result = []
    for item in payload['labels']:
        found = next((c for c in item['candidates'] if not any(overlaps(c['box'], b) for b in occupied)), None)
        result.append(dict(id=item['id'], candidate_id=found['id'] if found else None))
        if found:
            occupied.append(found['box'])
    return result


class AnnotationPlacementKernelTests(unittest.TestCase):
    def run_cli(self, payload):
        raw = payload if isinstance(payload, bytes) else json.dumps(payload).encode('utf-8')
        process = subprocess.run([str(EXE)], input=raw, capture_output=True, timeout=15)
        self.assertEqual(process.stderr, b'')
        return process.returncode, json.loads(process.stdout)

    def success(self, payload):
        VALIDATOR.validate(payload)
        code, result = self.run_cli(payload)
        self.assertEqual(code, 0)
        VALIDATOR.validate(result)
        self.assertEqual(result['placements'], oracle(payload))
        self.assertEqual(result['state'], 'partial' if any(p['candidate_id'] is None for p in result['placements']) else 'placed')
        return result

    def test_empty_valid_request(self):
        self.assertEqual(self.success(request())['placements'], [])

    def test_typescript_project_cli_consumes_real_kernel_and_canonical_contract(self):
        cli = ROOT / 'adapters/jlceda/build/schematic-project-cli.js'
        with tempfile.TemporaryDirectory(prefix='r132-integration-') as directory:
            self.assertEqual(Path(directory).drive.upper(), 'D:')
            process = subprocess.run(['node', str(cli), '--input', str(ROOT / 'examples/jlceda/schematic-source-v1.json'),
                                      '--output-dir', str(Path(directory) / 'GeneratedSchematic'), '--annotation-kernel', str(EXE)],
                                     capture_output=True, text=True, encoding='utf-8', timeout=30, cwd=ROOT)
            self.assertEqual(process.returncode, 0, process.stderr)
            report = json.loads(process.stdout)
            layout = report['annotation_layout']
            VALIDATOR.validate(layout['request'])
            VALIDATOR.validate({k: layout[k] for k in ['schema_version', 'kind', 'state', 'placements']})
            self.assertEqual(layout['placements'], oracle(layout['request']))
            original = json.loads((ROOT / 'examples/jlceda/schematic-source-v1.json').read_text('utf-8'))
            self.assertEqual(layout['resolved_plan']['nets'], original['nets'])
            self.assertEqual(len(layout['request']['labels']), len(original['components']))
            for component in layout['resolved_plan']['components']:
                offsets = component['annotations']
                self.assertEqual(offsets['designator'][0], offsets['value'][0])
                self.assertEqual(offsets['designator'][1] - offsets['value'][1], 26)
            self.assertEqual(report['native_pin_net_comparison']['state'], 'matching-candidate')
            self.assertTrue((Path(directory) / 'GeneratedSchematic/GeneratedSchematic.eprj3').is_file())

    def test_schema_rejects_newline_identity(self):
        self.assertFalse(VALIDATOR.is_valid(request(labels=[label('a\n', [0, 0, 1, 1])])))

    def test_static_obstacle_first_free_and_closed_touch(self):
        result = self.success(request([[0, 0, 10, 10]], [label('value', [5, 5, 8, 8], [10, 10, 20, 20], [11, 0, 20, 10])]))
        self.assertEqual(result['placements'][0]['candidate_id'], 'c2')

    def test_selected_labels_occupy_space_and_unresolved_is_explicit(self):
        result = self.success(request(labels=[label('a', [0, 0, 10, 10]), label('b', [5, 5, 15, 15]), label('c', [-10, -10, -1, -1])]))
        self.assertEqual([p['candidate_id'] for p in result['placements']], ['c0', None, 'c0'])

    def test_input_order_is_semantic_not_global_optimization(self):
        # A could take c1 to fit B; contract intentionally selects A.c0 without backtracking.
        a, b = label('a', [0, 0, 10, 10], [20, 0, 30, 10]), label('b', [0, 0, 10, 10])
        self.assertEqual(self.success(request(labels=[a, b]))['state'], 'partial')
        self.assertEqual(self.success(request(labels=[b, a]))['state'], 'placed')

    def test_degenerate_and_extreme_boxes(self):
        self.success(request([[-1000000, -1000000, -1000000, -1000000]], [label('a', [-1000000, -1000000, -1000000, -1000000], [1000000, 1000000, 1000000, 1000000])]))

    def test_random_integer_oracle(self):
        rng = random.Random(132)
        def box():
            x, y = rng.randrange(-100, 101), rng.randrange(-100, 101)
            return [x, y, x + rng.randrange(0, 25), y + rng.randrange(0, 25)]
        self.success(request([box() for _ in range(80)], [label(f'L{i}', *[box() for _ in range(16)]) for i in range(100)]))

    def test_identity_and_candidate_uniqueness(self):
        cases = [request(labels=[label('same', [0, 0, 1, 1])] * 2),
                 request(labels=[dict(id='a', candidates=[dict(id='same', box=[0, 0, 1, 1])] * 2)])]
        for name in ['', 'bad name', '管脚', 'a\x00b', 'a\n', 'a' * 129]:
            cases.append(request(labels=[label(name, [0, 0, 1, 1])]))
        for payload in cases:
            with self.subTest(payload=payload):
                self.assertEqual(self.run_cli(payload), (2, {'error': 'invalid_request'}))

    def test_strict_shapes_and_numbers_even_unused_candidates(self):
        cases = []
        for key, value in [('schema_version', True), ('schema_version', 1.0), ('extra', 1), ('unit', 'mm'), ('y_axis', 'down'), ('obstacles', None)]:
            payload = request(); payload[key] = value; cases.append(payload)
        for bounds in [[0, 0, 1], [2, 0, 1, 1], [0, 2, 1, 1], [False, 0, 1, 1], [0.0, 0, 1, 1], [-1000001, 0, 1, 1], [0, 0, 18446744073709551615, 1]]:
            cases.append(request(labels=[label('a', [0, 0, 1, 1], bounds)]))
        payload = request(labels=[label('a', [0, 0, 1, 1])]); payload['labels'][0]['extra'] = 1; cases.append(payload)
        payload = request(labels=[label('a', [0, 0, 1, 1])]); payload['labels'][0]['candidates'][0]['extra'] = 1; cases.append(payload)
        cases += [request(labels=[label('a')])]
        for payload in cases:
            with self.subTest(payload=payload):
                self.assertEqual(self.run_cli(payload), (2, {'error': 'invalid_request'}))

    def test_raw_duplicate_keys_utf8_depth_trailing_and_size(self):
        payload = json.dumps(request(labels=[label('a', [0, 0, 1, 1])])).encode()
        cases = [b'', b'\xff', payload + b'{}', payload.replace(b'"id": "a"', b'"id":"a","id":"b"'),
                 b'[' * 25 + b'0' + b']' * 25, b' ' * (4 * 1024 * 1024 + 1)]
        for raw in cases:
            with self.subTest(prefix=raw[:80]):
                self.assertEqual(self.run_cli(raw), (2, {'error': 'invalid_request'}))

    def test_collection_budgets(self):
        self.success(request([[0, 0, 0, 0]] * 8192, [label('a', *[[2, 2, 2, 2]] * 64)]))
        self.success(request(labels=[label(f'L{i}', [i * 2, 0, i * 2, 0]) for i in range(512)]))
        cases = [request([[0, 0, 0, 0]] * 8193), request(labels=[label(f'L{i}', [0, 0, 0, 0]) for i in range(513)]), request(labels=[label('a', *[[0, 0, 0, 0]] * 65)])]
        for payload in cases:
            self.assertEqual(self.run_cli(payload), (2, {'error': 'invalid_request'}))


if __name__ == '__main__':
    unittest.main()
