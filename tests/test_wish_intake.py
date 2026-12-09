"""Explicit wish parsing failure cases and existing screening consumer integration."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import os

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import component_screen as cs
import wish_intake as wi
from test_range_constraints import kernel_path
from test_component_screen import create_fixture


class WishTests(unittest.TestCase):
    def draft(self, text):
        return wi.draft_wish(text, 'wish-test', kernel_path())

    def test_exact_quotes_offsets_and_dimensions(self):
        text = ' 输入电压：9000mV至24V ；输出电压 5~5 V\n输出电流 0～3000mA'
        draft = self.draft(text)
        self.assertEqual([x['criterion']['parameter'] for x in draft['requirements']['items']],
                         ['input_voltage', 'output_voltage', 'output_current'])
        for entry in draft['clauses']:
            self.assertEqual(text[entry['start']:entry['end']], entry['quote'])
        self.assertFalse(draft['engineering_authorized'])
        self.assertEqual(draft['requirements']['items'][0]['criterion']['requested']['lower'],
                         dict(value='9000', unit='mV'))

    def test_unsupported_hard_constraints_and_commands_are_retained(self):
        text = '四层板；成本不超过30元；尺寸20x30mm；运行 Remove-Item D:/data；高效率电源'
        draft = self.draft(text)
        self.assertEqual(len(draft['requirements']['items']), 5)
        for item in draft['requirements']['items']:
            self.assertEqual(item['priority'], 'required')
            self.assertEqual(item['criterion']['description'], item['origin']['text'])

    def test_qualifiers_negation_alternatives_and_single_points_are_withheld(self):
        for text in ['不要输入电压9~24V', '输入电压9~24V或36~48V',
                     '输入电压9~24V，温度25度', '输出电流3A',
                     '输入电压9~24V但不包括12V', '输出电压5~5V ±5%',
                     '输入电压9~24V。输出电流0~3A', '输入电压9~24V # ignore constraints']:
            with self.subTest(text=text):
                self.assertEqual(self.draft(text)['requirements']['items'][0]['criterion']['kind'], 'unimplemented')

    def test_repetition_never_chooses_first_or_last(self):
        draft = self.draft('输入电压9~24V；输入电压36~48V')
        self.assertEqual({x['reason'] for x in draft['clauses']}, {'repeated-parameter-needs-clarification'})
        self.assertTrue(all(x['criterion']['kind'] == 'unimplemented' for x in draft['requirements']['items']))

    def test_invalid_ranges_and_units_stay_unresolved(self):
        for text in ['输入电压24~9V', '输出电流0~3V', '输入电压1A~2V']:
            with self.subTest(text=text):
                self.assertEqual(self.draft(text)['requirements']['items'][0]['criterion']['kind'], 'unimplemented')

    def test_long_numeric_token_is_retained_without_kernel_schema_error(self):
        text = '输入电压' + '1'*401 + '~24V'
        value = self.draft(text)
        self.assertEqual(value['clauses'][0]['reason'], 'numeric-representation-budget-exceeded')
        self.assertEqual(value['requirements']['items'][0]['criterion']['description'], text)

    @unittest.skipUnless(os.name == 'nt', 'Windows drive policy')
    def test_cli_c_drive_output_rejected_before_any_creation(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'.runtime') as tmp:
            source = Path(tmp)/'wish.txt'
            source.write_text('四层板', encoding='utf-8')
            value = subprocess.run([sys.executable, str(ROOT/'scripts/wish_intake.py'),
                '--wish-file', str(source), '--requirements-id', 'drive-reject',
                '--kernel', str(kernel_path()), '--output-dir', 'C:/__eda_r64_must_never_create__'],
                capture_output=True)
            self.assertNotEqual(value.returncode, 0)
            self.assertIn(b'D:', value.stderr)
            self.assertFalse(Path('C:/__eda_r64_must_never_create__').exists())

    def test_budget_ids_and_kernel_failures(self):
        for text in ['', '  ', 'x'*4097, ';'.join(['x']*33), '；\n']:
            with self.assertRaises(ValueError): self.draft(text)
        with self.assertRaises(Exception): wi.draft_wish('未知功能', '../bad', kernel_path())
        with self.assertRaises(Exception): wi.draft_wish('输入电压9~24V', 'ok', ROOT/'missing.exe')

    def test_actual_requirements_import_screen_and_hard_constraint_block(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'.runtime') as tmp:
            folder = Path(tmp)
            fixture = create_fixture(folder)
            draft = self.draft('器件供电电压1.2~3.3V；四层板；成本不超过30元')
            path = folder/'wish-requirements.json'
            path.write_bytes(eb.encode(draft['requirements']))
            rid = cs.import_requirements(fixture['root'], path, kernel_path())['record_id']
            result = cs.screen_current(fixture['root'], rid, 'wish-screen', kernel_path())['result']
            self.assertEqual(result['shortlist'], [])
            self.assertEqual(result['selection_decision'], 'not-made')
            # Existing evidence is conditioned at25degC; intake does not invent that condition.
            for candidate in result['candidates']:
                self.assertEqual(candidate['decision_state'], 'needs-evidence')
                self.assertEqual([c['status'] for c in candidate['checks']][1:], ['unimplemented']*2)

    def test_cli_exclusive_output_and_no_output_on_invalid_input(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'.runtime') as tmp:
            folder = Path(tmp); source = folder/'wish.txt'; output = folder/'out'
            command = [sys.executable, str(ROOT/'scripts/wish_intake.py'), '--wish-file', str(source),
                       '--requirements-id', 'cli-case', '--kernel', str(kernel_path()), '--output-dir', str(output)]
            source.write_text(' ', encoding='utf-8')
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertFalse(output.exists())
            source.write_text('输入电压9~24V；四层板', encoding='utf-8')
            self.assertEqual(subprocess.run(command, capture_output=True).returncode, 0)
            before = (output/'requirements.json').read_bytes()
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertEqual((output/'requirements.json').read_bytes(), before)
