"""Fixed-column IPC declarations and fail-closed parsing tests."""
import hashlib
from pathlib import Path
import sys
import unittest


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from ipc356_source import MAX_IPC_BYTES, MAX_IPC_LINES, parse_ipc356


def point(operation='327', net='Net_01', reference='U01', pin='01', x='+000017', y='-000209'):
    return (f'{operation}{net:<14}   {reference:<6}-{pin:<4}       A01X{x}Y{y}').encode('ascii')


def ipc(*rows, units=b'P  UNITS CUST 0', eol=b'\n'):
    return eol.join((units, *rows, b'999', b''))


class Ipc356Tests(unittest.TestCase):
    def test_fixed_point_operations_keep_original_identifiers_and_coordinates(self):
        declared = parse_ipc356(ipc(
            point('317'), point('327', net='N/C', pin='007', x='     15', y='-    42'),
            point('367', net='N/C', reference='', pin='', x='-999999', y='+000000'),
            units=b'P UNITS  CUST   1', eol=b'\r\n',
        ))
        self.assertEqual(declared['units'], 1)
        self.assertEqual(declared['records'], [
            {'line': 2, 'operation': '317', 'net': 'Net_01', 'reference': 'U01', 'pin': '01', 'x': 17, 'y': -209},
            {'line': 3, 'operation': '327', 'net': 'N/C', 'reference': 'U01', 'pin': '007', 'x': 15, 'y': -42},
            {'line': 4, 'operation': '367', 'net': 'N/C', 'reference': '', 'pin': '', 'x': -999999, 'y': 0},
        ])
        self.assertEqual(declared['coverage'], {
            'state': 'observed-supported-records', 'location_records': 3, 'unsupported_records': 0,
            'terminator_line': 5, 'has_non_primary_images': False, 'has_multiple_images': False,
        })

    def test_hash_excludes_comment_and_line_endings_but_keeps_all_other_rows(self):
        rows = [b'P  CODE  UTF-8', 'P  TITLE  板'.encode(), b'P  UNITS CUST 0',
                b'P  NNAMEM0000 LongerNetName', point(net='M0000'), b'378 opaque', b'078 vervolg', b'999  ']
        normalized = b'\n'.join(rows) + b'\n'
        with_comments = b'\r\n'.join(('C  注释不在正文中'.encode(), *rows[:4], b'', b' ', *rows[4:],
                                     b'C  Another comment', b''))
        first, second = (parse_ipc356(raw) for raw in (normalized, with_comments))
        self.assertEqual(first['units'], 0)
        self.assertEqual(first['body_sha256'], hashlib.sha256(normalized).hexdigest())
        self.assertEqual(first['body_sha256'], second['body_sha256'])
        self.assertNotEqual(first['records'][0]['line'], second['records'][0]['line'])
        self.assertEqual(first['records'][0]['net'], 'M0000')
        self.assertTrue(first['has_net_aliases'])
        self.assertEqual(first['unsupported_records'], [{'line': 6, 'operation': '378'}, {'line': 7, 'operation': '078'}])
        self.assertEqual(first['coverage']['state'], 'partial')
        for changed in (
            normalized.replace(b'LongerNetName', b'DifferentLongName'),
            normalized.replace(b'378 opaque\n078 vervolg', b'078 vervolg\n378 opaque'),
            normalized.replace(b'378 opaque', b'378 different'),
            normalized.replace(b'P  UNITS CUST 0', b'P UNITS CUST 0'),
        ):
            self.assertNotEqual(first['body_sha256'], parse_ipc356(changed)['body_sha256'])
        self.assertFalse(parse_ipc356(ipc(point(net='M0000')))['has_net_aliases'])

    def test_non_primary_image_and_unsupported_opcodes_are_not_full_coverage(self):
        declared = parse_ipc356(ipc(b'P IMAGE PRIMARY', point(), b'P IMAGE PANEL', b'307', b'027', b'089'))
        self.assertEqual(declared['coverage']['state'], 'partial')
        self.assertTrue(declared['coverage']['has_non_primary_images'])
        self.assertEqual(declared['coverage']['location_records'], 1)
        self.assertEqual(declared['unsupported_records'], [
            {'line': 5, 'operation': '307'}, {'line': 6, 'operation': '027'}, {'line': 7, 'operation': '089'},
        ])

    def test_rejects_malformed_units_and_termination(self):
        for raw, reason in (
            (point() + b'\n999\n', 'missing units'),
            (ipc(units=b'P UNITS CUST'), 'unsupported or repeated units'),
            (ipc(units=b'P UNITS CUST 2'), 'unsupported or repeated units'),
            (ipc(units=b'P UNITS SI'), 'unsupported or repeated units'),
            (ipc(units=b'P UNITS CUST 0 CUST 1'), 'unsupported or repeated units'),
            (ipc(b'P UNITS CUST 0'), 'unsupported or repeated units'),
            (ipc(b'P FORM VARIABLE'), 'unsupported record form'),
            (ipc().removesuffix(b'999\n'), 'missing terminator'),
            (ipc().replace(b'999', b'9991'), 'invalid terminator'),
            (ipc() + point() + b'\n', 'data follows terminator'),
            (ipc() + b'P UNITS CUST 1\n', 'data follows terminator'),
            (ipc() + b'999\n', 'data follows terminator'),
            (ipc().replace(b'\n', b'\r'), 'invalid line ending'),
        ):
            with self.subTest(reason=reason, raw=raw), self.assertRaisesRegex(ValueError, reason):
                parse_ipc356(raw)

    def test_rejects_non_ascii_shift_and_bad_fixed_coordinates(self):
        valid = point()
        for raw, reason in (
            (valid[:56], 'truncated test point at line 2'),
            (b' ' + valid, 'invalid operation columns at line 2'),
            (valid.replace(b'A01X', b'A01Z'), 'invalid coordinate at line 2'),
            (valid.replace(b'X+000017', b'X*000017'), 'invalid coordinate at line 2'),
            (valid.replace(b'X+000017', b'X+00 017'), 'invalid coordinate at line 2'),
            (valid.replace(b'Y-000209', b'Y       '), 'invalid coordinate at line 2'),
            (valid.replace(b'Net_01', '网名'.encode()), 'invalid operation columns at line 2'),
            (valid.replace(b'U01   -01', b'U01    01'), 'invalid fixed columns at line 2'),
            (valid + b' ' * 24, 'invalid record width or characters at line 2'),
            (valid.replace(b'U01', b'U\t1'), 'invalid record width or characters at line 2'),
        ):
            with self.subTest(reason=reason, raw=raw), self.assertRaisesRegex(ValueError, reason):
                parse_ipc356(ipc(raw))

    def test_input_and_line_budgets(self):
        for raw in (b'', b' ' * (MAX_IPC_BYTES + 1)):
            with self.subTest(size=len(raw)), self.assertRaisesRegex(ValueError, 'byte budget'):
                parse_ipc356(raw)
        at_limit = b'\n' * (MAX_IPC_LINES - 2) + ipc()
        self.assertEqual(parse_ipc356(at_limit)['coverage']['terminator_line'], MAX_IPC_LINES)
        with self.assertRaisesRegex(ValueError, 'line budget'):
            parse_ipc356(b'\n' + at_limit)


if __name__ == '__main__':
    unittest.main()
