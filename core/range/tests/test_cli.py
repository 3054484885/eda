"""Black-box CLI tests. Set EDA_RANGE_CLI to an explicitly built executable."""
from copy import deepcopy
from decimal import Decimal, localcontext
import json
import os
from pathlib import Path
import random
import subprocess
import unittest
from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[3]
EXE = Path(os.environ.get('EDA_RANGE_CLI', ROOT / '.runtime/range-k1-kernel/build/eda_range_cli.exe'))


def request():
    return {'schema_version': 1, 'request_id': 'exact-id-01',
            'requested': {'lower': {'value': '1', 'unit': 'V'}, 'upper': {'value': '5', 'unit': 'V'}},
            'available': {'lower': {'value': '1000', 'unit': 'mV'}, 'upper': {'value': '5000000', 'unit': 'uV'}}}


class CLITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.request_schema = Draft202012Validator(json.loads((ROOT / 'knowledge/schemas/range-request-v1.schema.json').read_text('utf-8')))
        cls.result_schema = Draft202012Validator(json.loads((ROOT / 'knowledge/schemas/range-result-v1.schema.json').read_text('utf-8')))

    def run_cli(self, payload):
        if not isinstance(payload, bytes):
            payload = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        process = subprocess.run([str(EXE)], input=payload, capture_output=True, timeout=10)
        self.assertEqual(process.stderr, b'')
        result = json.loads(process.stdout)
        self.result_schema.validate(result)
        self.assertEqual(process.returncode, 2 if result['status'] == 'invalid' else 0)
        return result

    def test_closed_boundaries_and_schema(self):
        self.request_schema.validate(request())
        r = self.run_cli(request())
        self.assertEqual(r['status'], 'covered')
        self.assertEqual(r['normalized'], dict(requested_lower='1', requested_upper='5', available_lower='1', available_upper='5', unit='V'))

    def test_known_violation_with_missing_opposite_bound(self):
        r = request()
        r['available']['upper'] = None
        r['requested']['lower']['value'] = '.999999999999999999999999999999999999'
        self.assertEqual(self.run_cli(r)['reason_codes'], ['below_available_lower'])
        r = request()
        r['available']['lower'] = None
        r['requested']['upper']['value'] = '5.000000000000000000000000000000000001'
        self.assertEqual(self.run_cli(r)['reason_codes'], ['above_available_upper'])

    def test_missing_and_reversed_priority(self):
        r = request()
        r['available'] = {'lower': None, 'upper': None}
        self.assertEqual(self.run_cli(r)['reason_codes'], ['missing_available_lower', 'missing_available_upper'])
        r['requested']['lower']['value'] = '6'
        self.assertEqual(self.run_cli(r)['reason_codes'], ['requested_interval_reversed'])

    def test_strict_syntax(self):
        for payload, code in [(b'{"x":1,"x":2}', 'duplicate_key'),
                              (b'{"x":1,"\\u0078":2}', 'duplicate_key'),
                              (b'[' * 33 + b'0' + b']' * 33, 'depth_limit'),
                              (b' ' * (4 * 1024 * 1024 + 1), 'input_too_large'),
                              (b'{} {}', 'malformed_json'),
                              (b'{"x":"\xff"}', 'malformed_json')]:
            with self.subTest(code=code):
                self.assertEqual(self.run_cli(payload)['reason_codes'], [code])
        for value in [1.0, True, '1', None]:
            r = request(); r['schema_version'] = value
            self.assertEqual(self.run_cli(r)['reason_codes'], ['invalid_request'])
        for field in ['requested', 'available']:
            r = request(); r[field]['extra'] = None
            self.assertEqual(self.run_cli(r)['status'], 'invalid')
        r = request(); r['available']['lower']['extra'] = 1
        self.assertEqual(self.run_cli(r)['status'], 'invalid')

    def test_numeric_budget_and_units(self):
        for value in ['1e129', '1e-129', '0' * 129, 'NaN', '1e', ' 1', '1\n', '1e' + '0' * 401]:
            r = request(); r['available']['lower']['value'] = value
            self.assertEqual(self.run_cli(r)['reason_codes'], ['invalid_decimal'])
        r = request(); r['available']['lower']['unit'] = 'A'
        self.assertEqual(self.run_cli(r)['reason_codes'], ['dimension_mismatch'])
        r['available']['lower']['unit'] = 'volt'
        self.assertEqual(self.run_cli(r)['reason_codes'], ['unsupported_unit'])

    def test_identity_preservation(self):
        for value in ['', ' \t\n', 'a' * 257, 123]:
            r = request(); r['request_id'] = value
            self.assertEqual(self.run_cli(r)['status'], 'invalid')
        r = request(); r['request_id'] = '\u7535\u6e90-id-0001'
        self.assertEqual(self.run_cli(r)['request_id'], r['request_id'])
        r['request_id'] = '\u7535' * 256
        self.assertEqual(self.run_cli(r)['request_id'], r['request_id'])

    def test_exact_decimal_against_independent_python_baseline(self):
        rng = random.Random(83417)
        factors = {'V': 0, 'mV': -3, 'uV': -6}
        with localcontext() as ctx:
            ctx.prec = 400
            for _ in range(160):
                values = [f'{rng.randint(-10**30, 10**30)}e{rng.randint(-128, 128)}' for _ in range(4)]
                units = [rng.choice(list(factors)) for _ in range(4)]
                exact = [Decimal(v) * Decimal(10) ** factors[u] for v, u in zip(values, units)]
                lower, upper = sorted(zip(exact[:2], values[:2], units[:2]))
                alower, aupper = sorted(zip(exact[2:], values[2:], units[2:]))
                r = request()
                r['requested'] = {'lower': dict(value=lower[1], unit=lower[2]), 'upper': dict(value=upper[1], unit=upper[2])}
                r['available'] = {'lower': dict(value=alower[1], unit=alower[2]), 'upper': dict(value=aupper[1], unit=aupper[2])}
                expected = 'covered' if lower[0] >= alower[0] and upper[0] <= aupper[0] else 'outside'
                self.assertEqual(self.run_cli(r)['status'], expected)


if __name__ == '__main__':
    unittest.main(verbosity=2)
