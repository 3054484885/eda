"""Source-only inventory tests: no solver or model execution."""
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import spice_model_inventory as inventory


def model():
    return b'* explicit fixture\r\n.SUBCKT Parent IN OUT PARAMS: gain=1\r\nX1 IN OUT Child\r\n.ENDS Parent\r\n.SUBCKT Child A B\r\nR1 A B 1k\r\n.ENDS child\r\n'


class InventoryTests(unittest.TestCase):
    def test_order_identity_producer_and_determinism(self):
        report = inventory.build_inventory(model(), 'utf-8')
        self.assertEqual(report, inventory.build_inventory(model(), encoding='utf-8'))
        self.assertEqual(report['source']['sha256'], hashlib.sha256(model()).hexdigest())
        self.assertEqual(report['source']['physical_lines'], 7)
        self.assertEqual(report['subcircuits'][0]['name'], 'Parent')
        self.assertEqual([p['name'] for p in report['subcircuits'][0]['ports']], ['IN', 'OUT'])
        self.assertEqual(report['subcircuits'][0]['parameters_text'], 'gain=1')
        self.assertEqual(report['subcircuits'][0]['calls'][0]['resolution'], 'resolved')
        self.assertEqual(report['summary'], dict(inventory='complete', execution='not-run', compatibility='unknown', engineering='unverified'))
        self.assertEqual(report['producer']['source_sha256'], hashlib.sha256(Path(inventory.__file__).read_bytes()).hexdigest())

    def test_continuation_spans_preserve_exact_original_bytes(self):
        data = b'* source\r\n.SUBCKT X A\r\n* intervening comment\r\n+ B PARAMS: z=1\r\nR1 A B 1k\r\n.ENDS\r\n'
        result = inventory.build_inventory(data, 'utf-8')
        line = result['logical_lines'][0]
        self.assertEqual(line['text'], '.SUBCKT X A B PARAMS: z=1')
        self.assertEqual(line['physical_line_numbers'], [2, 4])
        self.assertEqual((line['line_start'], line['line_end']), (2, 4))
        self.assertEqual(line['source_sha256'], hashlib.sha256(b''.join(data.splitlines(keepends=True)[1:4])).hexdigest())
        self.assertEqual(result['subcircuits'][0]['declaration'], inventory.span(line))

    def test_encoding_is_explicit_strict_and_no_replacement(self):
        data = b'* copyright \x96 author\n.SUBCKT M A B\nR1 A B 1\n.ENDS M\n'
        with self.assertRaisesRegex(ValueError, 'decoding failed'):
            inventory.build_inventory(data, 'utf-8')
        self.assertEqual(inventory.build_inventory(data, 'cp1252')['source']['encoding'], 'cp1252')
        for encoding in ('latin-1', '', None, 'UTF8'):
            with self.assertRaisesRegex(ValueError, 'encoding required'):
                inventory.build_inventory(data, encoding)
        with self.assertRaisesRegex(ValueError, 'decoding failed'):
            inventory.build_inventory(b'* \x81', 'cp1252')

    def test_unreferenced_ports_are_not_nc_or_executable(self):
        data = b'.SUBCKT M IN ADJ OUT_0 OUT_1\nR1 IN OUT_0 1\nE1 ADJ 0 VALUE {V(OUT_0)}\n* OUT_1 mentioned in a comment\n.ENDS\n'
        report = inventory.build_inventory(data, 'utf-8')
        ports = report['subcircuits'][0]['ports']
        self.assertEqual([p['lexical_body_reference'] for p in ports], [True, True, True, False])
        self.assertEqual(ports[-1]['ordinal'], 4)
        self.assertEqual(report['diagnostics'][0]['code'], 'port-not-lexically-referenced')
        self.assertEqual(report['summary']['inventory'], 'requires-review')
        self.assertTrue(all(set(p) == {'ordinal', 'name', 'lexical_body_reference'} for p in ports))
        self.assertEqual(report['summary']['execution'], 'not-run')

    def test_casefold_duplicate_subcircuits_ports_and_devices_rejected(self):
        examples = [
            b'.SUBCKT M A B\nR1 A B 1\n.ENDS\n.SUBCKT m A B\n.ENDS\n',
            b'.SUBCKT M A a\n.ENDS\n',
            b'.SUBCKT M A B\nR1 A B 1\nr1 A B 2\n.ENDS\n']
        for value in examples:
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'Duplicate casefold'):
                inventory.build_inventory(value, 'utf-8')

    def test_malformed_structure_is_not_partial_success(self):
        examples = [b'.ENDS\n', b'+ continuation\n', b'.SUBCKT M A B\n',
                    b'.SUBCKT M A B\n.SUBCKT N A B\n.ENDS\n.ENDS\n',
                    b'.SUBCKT M A B\n.ENDS N\n', b'.SUBCKT M\n.ENDS\n',
                    b'.SUBCKT M A B z=1\n.ENDS\n', b'.SUBCKT M A B\n.ENDS M extra\n']
        for value in examples:
            with self.subTest(value=value), self.assertRaises(ValueError):
                inventory.build_inventory(value, 'utf-8')

    def test_external_control_and_encryption_never_execute(self):
        for statement in ('.include secret.lib', '.inc secret', '.lib corner.lib TT', '.control', '.endc',
                          '.shell command', '.exec command', '.protect', '.unprotect', '.hdl device', '.end'):
            data = model() + statement.encode() + b'\n'
            with self.subTest(statement=statement):
                report = inventory.build_inventory(data, 'utf-8')
                self.assertEqual(report['summary']['inventory'], 'rejected')
                self.assertEqual(report['summary']['execution'], 'not-run')
                self.assertTrue(any(d['code'] == 'forbidden-statement' for d in report['diagnostics']))
        for statement in (b'* $CDNENCSTART', b'* BEGIN ENCRYPTED'):
            self.assertEqual(inventory.build_inventory(statement + b'\n' + model(), 'utf-8')['summary']['inventory'], 'rejected')

    def test_unknown_directive_and_device_preserve_review(self):
        result = inventory.build_inventory(b'.SUBCKT M A B\nA1 A B plugin\n.unknown thing\n.ENDS\n', 'utf-8')
        self.assertEqual(result['summary']['inventory'], 'requires-review')
        self.assertEqual({d['code'] for d in result['diagnostics']}, {'unsupported-device-prefix', 'unsupported-directive'})
        self.assertEqual(result['logical_lines'][1]['text'], 'A1 A B plugin')

    def test_unknown_target_and_wrong_arity_are_different(self):
        unknown = inventory.build_inventory(b'.SUBCKT M A B\nX1 A B Missing\n.ENDS\n', 'utf-8')
        self.assertEqual(unknown['subcircuits'][0]['calls'][0]['resolution'], 'unknown')
        self.assertEqual(unknown['summary']['inventory'], 'requires-review')
        wrong = inventory.build_inventory(model().replace(b'X1 IN OUT Child', b'X1 IN Child'), 'utf-8')
        self.assertEqual(wrong['subcircuits'][0]['calls'][0]['resolution'], 'arity-mismatch')
        self.assertEqual(wrong['summary']['inventory'], 'rejected')

    def test_call_parameters_require_unambiguous_boundary(self):
        explicit = inventory.build_inventory(model().replace(b'X1 IN OUT Child', b'X1 IN OUT Child PARAMS: z={1 + 2}'), 'utf-8')
        self.assertEqual(explicit['subcircuits'][0]['calls'][0]['parameters_text'], 'z={1 + 2}')
        self.assertEqual(explicit['subcircuits'][0]['calls'][0]['resolution'], 'resolved')
        ambiguous = inventory.build_inventory(model().replace(b'X1 IN OUT Child', b'X1 IN OUT Child z=2'), 'utf-8')
        self.assertEqual(ambiguous['subcircuits'][0]['calls'][0]['resolution'], 'unsupported')
        self.assertIsNone(ambiguous['subcircuits'][0]['calls'][0]['subcircuit'])

    def test_recursive_graph_detected_without_recursion_overflow(self):
        recursive = inventory.build_inventory(b'.SUBCKT M A B\nX1 A B M\n.ENDS\n', 'utf-8')
        self.assertEqual(recursive['summary']['inventory'], 'rejected')
        self.assertTrue(any(d['code'] == 'recursive-subcircuit-call' for d in recursive['diagnostics']))
        two = b'.SUBCKT M A B\nX1 A B N\n.ENDS\n.SUBCKT N A B\nX1 A B M\n.ENDS\n'
        self.assertEqual(inventory.build_inventory(two, 'utf-8')['summary']['inventory'], 'rejected')
        data = b''.join(f'.SUBCKT S{i} A B\n'.encode() + (f'X1 A B S{i+1}\n'.encode() if i < 599 else b'R1 A B 1\n') + b'.ENDS\n' for i in range(600))
        self.assertEqual(inventory.build_inventory(data, 'utf-8')['summary']['inventory'], 'complete')

    def test_inline_comment_does_not_claim_port_reference(self):
        result = inventory.build_inventory(b'.SUBCKT M A B C\nR1 A B 1 ; C\n.ENDS\n', 'utf-8')
        self.assertFalse(result['subcircuits'][0]['ports'][-1]['lexical_body_reference'])
        self.assertTrue(any(d['code'] == 'inline-comment-dialect' for d in result['diagnostics']))

    def test_no_subcircuits_is_not_empty_success(self):
        result = inventory.build_inventory(b'* comment only\n', 'utf-8')
        self.assertEqual(result['summary']['inventory'], 'requires-review')
        self.assertEqual(result['subcircuits'], [])
        self.assertEqual(result['diagnostics'][0]['code'], 'no-subcircuits')

    def test_source_and_shape_budgets(self):
        for value in (b'', b'x' * (inventory.MAX_BYTES + 1), b'\0bad', b'* bad\x7f', b'* bare\rline'):
            with self.subTest(value=value[:20]), self.assertRaises(ValueError):
                inventory.build_inventory(value, 'utf-8')
        with self.assertRaisesRegex(ValueError, 'line too long'):
            inventory.build_inventory(b'*' + b'a' * inventory.MAX_LINE + b'\n', 'utf-8')
        with self.assertRaisesRegex(ValueError, 'line budget'):
            inventory.build_inventory(b'*\n' * (inventory.MAX_LINES + 1), 'utf-8')
        ports = ' '.join('P' + str(i) for i in range(257)).encode()
        with self.assertRaisesRegex(ValueError, 'port budget'):
            inventory.build_inventory(b'.SUBCKT M ' + ports + b'\n.ENDS\n', 'utf-8')

    def test_schema_rejects_silent_addition_and_state_upgrade(self):
        schema = json.loads(inventory.SCHEMA.read_text(encoding='utf-8'))
        result = inventory.build_inventory(model(), 'utf-8')
        for mutate in (lambda r: r.update(extra=True), lambda r: r['summary'].update(execution='completed'),
                       lambda r: r['subcircuits'][0]['ports'][0].update(ordinal=0)):
            bad = copy.deepcopy(result)
            mutate(bad)
            with self.assertRaises(ValidationError):
                Draft202012Validator(schema).validate(bad)

    def test_cli_new_output_and_explicit_encoding(self):
        runtime = ROOT / '.runtime/jlceda-r16-inventory'
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as folder:
            source, output = Path(folder) / 'source.lib', Path(folder) / 'inventory.json'
            source.write_bytes(model())
            args = [sys.executable, str(ROOT / 'scripts/spice_model_inventory.py'), '--source', str(source.resolve()),
                    '--encoding', 'utf-8', '--output', str(output.resolve())]
            first = subprocess.run(args, cwd=ROOT, capture_output=True)
            self.assertEqual(first.returncode, 0, first.stderr)
            self.assertEqual(json.loads(first.stdout)['summary']['execution'], 'not-run')
            frozen = output.read_bytes()
            again = subprocess.run(args, cwd=ROOT, capture_output=True)
            self.assertEqual(again.returncode, 1)
            self.assertEqual(output.read_bytes(), frozen)
            source.write_bytes(model() + b'.include missing.lib\n')
            args[-1] = str((Path(folder) / 'rejected.json').resolve())
            rejected = subprocess.run(args, cwd=ROOT, capture_output=True)
            self.assertEqual(rejected.returncode, 1)
            self.assertEqual(json.loads(rejected.stdout)['summary']['inventory'], 'rejected')


if __name__ == '__main__':
    unittest.main()
