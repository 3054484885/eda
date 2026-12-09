"""Typed assertions preserve model mistakes and prevent quote coverage becoming approval."""
from copy import deepcopy
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import component_screen as cs
import evidence_base as eb
import wish_candidates as wc
from test_component_screen import create_fixture
from test_range_constraints import kernel_path


def quantity(parameter='output_voltage', relation='one-of', values=None, unit='V', conditions=None):
    return dict(kind='quantity', parameter=parameter, relation=relation,
                values=values or ['5', '12'], unit=unit, conditions=conditions or [])


def response(*pairs):
    return dict(schema_version=1, kind='wish-candidates',
        claims=[dict(id=f'c{i}', quote=q, assertion=a) for i, (q, a) in enumerate(pairs)], questions=[])


class WishCandidateTests(unittest.TestCase):
    def inspect(self, text, value):
        return wc.inspect_candidates(text, eb.encode(value), 'candidate-test', kernel_path())

    def test_alternatives_peak_dimensions_upper_bound_lock_and_negation_preserved(self):
        text = '输出5V或12V；峰值3A持续10ms；尺寸不超过30乘40毫米；成本上限20元；保持USB位置；不要并联'
        value = response(
            ('输出5V或12V', quantity()),
            ('峰值3A持续10ms', quantity('output_current', 'exact', ['3'], 'A',
                [dict(quote='峰值3A持续10ms', mode='peak', duration=dict(value='10', unit='ms'))])),
            ('尺寸不超过30乘40毫米', dict(kind='dimensions', relation='upper-bound', axes=[
                dict(name='unspecified', value='30', unit='mm'), dict(name='unspecified', value='40', unit='mm')])),
            ('成本上限20元', quantity('cost', 'upper-bound', ['20'], 'CNY')),
            ('保持USB位置', dict(kind='lock', entity_quote='USB', property='position')),
            ('不要并联', dict(kind='intent', polarity='forbid', description='并联')))
        before = deepcopy(value)
        result = self.inspect(text, value)
        self.assertEqual(result['response'], before)
        self.assertEqual(result['quote_coverage'], 'no-content-residuals')
        self.assertFalse(result['engineering_authorized'])
        self.assertTrue(all(o['semantic_state'] == 'not-evaluated' for o in result['observations']))
        self.assertTrue(all(not o['representation_issues'] for o in result['observations']))
        self.assertEqual(result['requirements']['items'][0]['origin']['text'], text)
        self.assertTrue(all(i['criterion']['kind'] == 'unimplemented' for i in result['requirements']['items']))

    def test_complete_quote_coverage_does_not_hide_wrong_role_or_omitted_semantics(self):
        text = '输出5V或12V，低噪声，峰值3A持续10ms'
        result = self.inspect(text, response((text, quantity('input_voltage', 'closed-range'))))
        self.assertEqual(result['quote_coverage'], 'no-content-residuals')
        self.assertEqual(result['observations'][0]['numeric_check']['response']['status'], 'indeterminate')
        self.assertEqual(result['observations'][0]['semantic_state'], 'not-evaluated')
        self.assertEqual(result['requirements']['items'][0]['criterion']['description'], text)

    def test_residuals_are_exact_unicode_spans_and_not_questions_only(self):
        text = '🔌输出5V；四层板，低噪声，成本上限20元'
        result = self.inspect(text, response(('输出5V', quantity(relation='exact', values=['5']))))
        self.assertEqual(result['quote_coverage'], 'has-residuals')
        self.assertEqual([r['quote'] for r in result['residuals']], ['🔌', '；四层板，低噪声，成本上限20元'])
        for r in result['residuals']:
            self.assertEqual(text[r['start']:r['end']], r['quote'])
        self.assertEqual(result['requirements']['product_intent'], text)

    def test_ambiguous_overlapping_and_invented_quotes_are_never_assigned_first(self):
        value = response(('aa', dict(kind='unresolved', reason='重复')),
                         ('编造', dict(kind='unresolved', reason='未知')))
        result = self.inspect('aaa', value)
        self.assertEqual([o['source_anchor'] for o in result['observations']], ['ambiguous', 'absent'])
        self.assertEqual(result['observations'][0]['spans'], [dict(start=0, end=2), dict(start=1, end=3)])
        self.assertEqual(len(result['requirements']['items']), 1)
        self.assertEqual(result['residuals'][0]['quote'], 'aaa')

    def test_wrong_units_arity_conditions_lock_and_axis_are_visible(self):
        value = response(('负载3A', quantity('output_current', 'exact', ['3', '5'], 'V',
                                [dict(quote='不存在', mode='peak', duration=None)])),
                         ('USB位置', dict(kind='lock', entity_quote='J1', property='position')),
                         ('30x40', dict(kind='dimensions', relation='exact', axes=[
                             dict(name='width', value='30', unit='mm'), dict(name='width', value='40', unit='mm')])) )
        result = self.inspect('负载3A；USB位置；30x40', value)
        self.assertEqual(result['observations'][0]['representation_issues'],
                         ['condition-quote-outside-claim', 'parameter-unit-mismatch', 'relation-arity-mismatch'])
        self.assertIn('lock-entity-outside-claim', result['observations'][1]['representation_issues'])
        self.assertIn('repeated-dimension-axis', result['observations'][2]['representation_issues'])

    def test_numeric_interval_uses_cpp_and_kernel_failure_is_not_hidden(self):
        value = response(('输出12~5V', quantity(relation='closed-range', values=['12', '5'])) )
        result = self.inspect('输出12~5V', value)
        self.assertIn('invalid-numeric-interval', result['observations'][0]['representation_issues'])
        with self.assertRaises(Exception):
            wc.inspect_candidates('输出12~5V', eb.encode(value), 'x', ROOT/'missing-kernel.exe')

    def test_empty_model_response_retains_whole_intent(self):
        text = '做一个低噪声电源'
        result = self.inspect(text, response())
        self.assertEqual(result['residuals'], [dict(start=0, end=len(text), quote=text)])
        self.assertEqual(len(result['requirements']['items']), 1)

    def test_alternative_uniqueness_is_lexical_not_numeric_equivalence(self):
        result = self.inspect('输出5V或5.0V', response(('输出5V或5.0V', quantity(values=['5', '5.0']))))
        self.assertEqual(result['observations'][0]['representation_issues'], [])
        self.assertIn('numeric equivalence', result['alternatives_scope'])
        self.assertEqual(result['observations'][0]['semantic_state'], 'not-evaluated')
        bad = self.inspect('输出5V或5V', response(('输出5V或5V', quantity(values=['5', '5']))))
        self.assertIn('alternatives-require-distinct-representations', bad['observations'][0]['representation_issues'])

    def test_strict_json_no_trailing_marker_duplicates_extra_keys_or_enum_drift(self):
        value = response(('输出5V', quantity(relation='exact', values=['5'])))
        for binary in [eb.encode(value) + b'[end of text]', b'{"schema_version":1,"schema_version":1}',
                       eb.encode(dict(value, engineering_authorized=True))]:
            with self.assertRaises(Exception): wc.parse_response(binary)
        bad = deepcopy(value); bad['claims'][0]['assertion']['parameter'] = 'drc'
        with self.assertRaises(Exception): self.inspect('输出5V', bad)
        bad = deepcopy(value); bad['schema_version'] = 1.0
        with self.assertRaises(Exception): self.inspect('输出5V', bad)
        bad = deepcopy(value); bad['claims'].append(deepcopy(bad['claims'][0]))
        with self.assertRaises(Exception): self.inspect('输出5V', bad)

    def test_budgets_and_unknown_values_are_not_zero(self):
        value = response(('成本未知', dict(kind='unresolved', reason='没有预算')))
        result = self.inspect('成本未知', value)
        self.assertEqual(result['response']['claims'][0]['assertion']['kind'], 'unresolved')
        for text in ['', ' ', 'x'*4097]:
            with self.assertRaises(Exception): self.inspect(text, value)
        bad = deepcopy(value); bad['claims'] *= 25
        with self.assertRaises(Exception): self.inspect('成本未知', bad)
        with self.assertRaises(Exception): wc.parse_response(b'x'*(wc.MAX_RESPONSE_BYTES+1))

    def test_existing_store_screen_stays_blocked_even_with_exact_full_quotes(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'.runtime') as tmp:
            folder = Path(tmp); fixture = create_fixture(folder)
            value = self.inspect('输出5V', response(('输出5V', quantity(relation='exact', values=['5']))))
            path = folder/'requirements.json'; path.write_bytes(eb.encode(value['requirements']))
            rid = cs.import_requirements(fixture['root'], path, kernel_path())['record_id']
            result = cs.screen_current(fixture['root'], rid, 'candidate-screen', kernel_path())['result']
            self.assertEqual(result['shortlist'], [])
            self.assertEqual(result['selection_decision'], 'not-made')
            self.assertTrue(all(c['decision_state'] == 'needs-evidence' for c in result['candidates']))

    def test_cli_preserves_bytes_rejects_invalid_before_creation_and_exclusive_output(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'.runtime') as tmp:
            folder = Path(tmp); source = folder/'wish.txt'; model = folder/'model.json'; output = folder/'out'
            source.write_bytes('输出5V\r\n'.encode('utf-8'))
            model.write_bytes(eb.encode(response(('输出5V', quantity(relation='exact', values=['5'])))))
            command = [sys.executable, str(ROOT/'scripts/wish_candidates.py'), '--wish-file', str(source),
                '--response-file', str(model), '--requirements-id', 'candidate-cli', '--kernel', str(kernel_path()),
                '--output-dir', str(output)]
            self.assertEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertEqual((output/'source.txt').read_bytes(), source.read_bytes())
            self.assertEqual((output/'response.json').read_bytes(), model.read_bytes())
            before = (output/'inspection.json').read_bytes()
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertEqual((output/'inspection.json').read_bytes(), before)
            command[-1] = str(folder/'invalid-output')
            model.write_bytes(model.read_bytes() + b'[end of text]')
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertFalse((folder/'invalid-output').exists())
            if os.name == 'nt':
                model.write_bytes(eb.encode(response(('输出5V', quantity(relation='exact', values=['5'])))))
                command[-1] = 'C:/__eda_r66_must_never_create__'
                rejected = subprocess.run(command, capture_output=True)
                self.assertNotEqual(rejected.returncode, 0)
                self.assertIn(b'D:', rejected.stderr)
                self.assertFalse(Path(command[-1]).exists())


if __name__ == '__main__':
    unittest.main()
