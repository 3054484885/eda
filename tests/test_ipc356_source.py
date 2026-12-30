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


BOARD_EDGE_HEAD = b'389BOARD_EDGE         X100Y100 '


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

    def test_board_edge_observation_reconstructs_modal_points_without_changing_ipc_coverage(self):
        expected_digest = hashlib.sha256(b'0,0\n30,0\n30,50\n0,50\n0,0\n').hexdigest()
        for rows, bbox in (
            ((BOARD_EDGE_HEAD + b'X-10Y-20 X20  Y30', b'089 X-10  Y-20'),
             dict(min_x=-10, max_x=20, min_y=-20, max_y=30)),
            ((BOARD_EDGE_HEAD + b'X40Y50 X70Y50 X70Y100 X40Y100 X40Y50',),
             dict(min_x=40, max_x=70, min_y=50, max_y=100)),
        ):
            with self.subTest(records=len(rows)):
                declared = parse_ipc356(ipc(point(), *rows, eol=b'\r\n'))
                self.assertEqual(declared['coverage'], {
                    'state': 'partial', 'location_records': 1, 'unsupported_records': len(rows),
                    'terminator_line': 3 + len(rows), 'has_non_primary_images': False, 'has_multiple_images': False,
                    'board_edge_units': 'tenth-mil',
                    'board_edge_observations': [{
                        'first_line': 3, 'last_line': 2 + len(rows), 'vertices': 4, 'bounds': bbox,
                        'relative_vertices_sha256': expected_digest,
                    }],
                })
                self.assertEqual(declared['unsupported_records'], [
                    {'line': 3 + i, 'operation': row[:3].decode('ascii')} for i, row in enumerate(rows)
                ])
                self.assertEqual(declared['records'], parse_ipc356(ipc(point()))['records'])

    def test_board_edge_observation_identifies_metric_units(self):
        row = BOARD_EDGE_HEAD + b'X0Y0 X30Y0 Y50 X0 Y0'
        report = parse_ipc356(ipc(row, units=b'P UNITS CUST 1'))
        self.assertEqual(report['coverage']['board_edge_units'], 'micrometre')
        self.assertEqual(report['coverage']['board_edge_observations'][0]['vertices'], 4)

    def test_board_edge_invalid_or_unscoped_sequences_remain_uninterpreted(self):
        start = BOARD_EDGE_HEAD + b'X0Y0 X30Y0 X30Y50'
        close = b'089 X0  Y0'
        for name, rows in (
            ('orphan continuation', (close,)),
            ('comment interrupts a continuation', (start, b'C separator', close)),
            ('blank line interrupts a continuation', (start, b'', close)),
            ('outline stays open', (start, b'089 X0 Y1')),
            ('malformed coordinate', (start, b'089 Z0 Y0')),
            ('first boundary vertex requires both axes', (BOARD_EDGE_HEAD + b'X0 X30Y0 X30Y50', close)),
            ('negative aperture', (start.replace(b'X100Y100', b'X-1Y100'), close)),
            ('closed with only two vertices', (BOARD_EDGE_HEAD + b'X0Y0 X30Y0 X0Y0',)),
            ('closed collinear contour', (BOARD_EDGE_HEAD + b'X0Y0 X30Y0 X60Y0 X0Y0',)),
            ('closed symmetric crossing with zero signed area',
             (BOARD_EDGE_HEAD + b'X0Y0 X30Y50 X0Y50 X30Y0 X0Y0',)),
            ('non-primary image', (b'P IMAGE PANEL', start, close)),
            ('late primary image', (start, close, b'P IMAGE PRIMARY')),
            ('image stepping', (start, close, b'309')),
            ('declared different version', (b'P VER IPC-D-356B', start, close)),
            ('missing explicit version value', (b'P VER', start, close)),
            ('multiple images', (b'P IMAGE PRIMARY', start, close, b'P IMAGE PRIMARY')),
        ):
            with self.subTest(name=name):
                declared = parse_ipc356(ipc(point(), *rows))
                self.assertNotIn('board_edge_observations', declared['coverage'])
                self.assertEqual(declared['coverage']['state'], 'partial')
                self.assertEqual(declared['coverage']['location_records'], 1)

    def test_board_edge_observation_detail_is_bounded_without_losing_total(self):
        edges = [BOARD_EDGE_HEAD + f'X{x}Y0 X{x+10}Y0 X{x+10}Y10 X{x}Y10 X{x}Y0'.encode('ascii')
                 for x in range(0, 260, 20)]
        for total in (12, 13):
            with self.subTest(total=total):
                declared = parse_ipc356(ipc(point(), *edges[:total]))
                coverage = declared['coverage']
                self.assertEqual((coverage['state'], coverage['location_records'], coverage['unsupported_records']),
                                 ('partial', 1, total))
                self.assertEqual(declared['unsupported_records'], [
                    {'line': line, 'operation': '389'} for line in range(3, 3 + total)
                ])
                self.assertEqual([(edge['first_line'], edge['last_line'], edge['bounds']['min_x'])
                                  for edge in coverage['board_edge_observations']],
                                 [(i + 3, i + 3, 20 * i) for i in range(12)])
                if total == 12:
                    self.assertNotIn('board_edge_observation_count', coverage)
                else:
                    self.assertEqual(coverage['board_edge_observation_count'], 13)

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
