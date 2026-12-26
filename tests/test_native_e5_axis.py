"""Exact native page comparison. No host or private fixture required."""
import json
import unittest

from scripts.audit_jlceda_archive_body import _documents
from scripts.native_e5_axis import compare_page


def row(kind, identity, payload, ticket=2):
    shell = {'type': kind, 'ticket': ticket}
    if identity is not None:
        shell['id'] = identity
    body = '' if payload is None else json.dumps(payload)
    return (json.dumps(shell) + '||' + body + '|\n').encode()


def doc(kind, uid, client='source'):
    return (row('DOCHEAD', None, dict(docType=kind, uuid=uid, client=client), 0)
            + row('META', 'META', dict(title=uid), 1))


def compare(before, after):
    source_locations, locations = {}, {}
    source = _documents(doc('SCH_PAGE', 'p') + before, locations=source_locations)
    archive = _documents(doc('SCH_PAGE', 'p', 'reader') + after, locations=locations)
    index = {uid: (kind, blocks[0]) for (kind, uid), blocks in archive.items()}
    return compare_page(source, source_locations, index, locations, 'p')


class NativeAxisTest(unittest.TestCase):
    def test_distinguish_unchanged_marker_only_reordered_and_deleted(self):
        unchanged = row('TEXT', 't', dict(x=3, y=6))
        deleted = row('LINE', 'd', None)

        def attrs(axis):
            return row('ATTR', 'n', dict(y=None, **axis)) + row('ATTR', 'z', dict(y=0, **axis))

        report = compare(unchanged + deleted + attrs(dict(yAxisDirection='up')), deleted + unchanged + attrs({}))
        page, = report['documents']
        self.assertEqual([page[k] for k in ('body_rows', 'unchanged_rows', 'tombstones', 'reordered_rows',
                                           'marked_rows', 'marker_only_rows', 'zero_ordinates', 'null_ordinates',
                                           'flips')], [5, 2, 1, 2, 2, 2, 1, 1, 0])
        self.assertTrue(page['client_changed'])
        self.assertEqual(report['geometry'], [])
        with self.assertRaises(ValueError):
            compare(deleted, row('LINE', 'd', {}))

    def test_embedded_symbol_pin_source_and_archive_locations(self):
        symbol = doc('SYMBOL', 's')

        def pin(y, **axis):
            return row('PIN', 'a', dict(x=3, y=y, partId='part', **axis))

        before = symbol + pin(-5, yAxisDirection='up')
        report = compare(before, b'\n' + symbol + pin(5))
        self.assertEqual(report['documents'][1]['pin_flips'], 1)
        point, = report['geometry']
        self.assertEqual((point['uuid'], point['source_line'], point['archive_line']), ('s', 5, 6))
        self.assertEqual(point['data'], {'x': 3, 'y': 5})
        for bad in (b'', symbol + pin(-5), symbol + pin(5, yAxisDirection='up')):
            with self.assertRaises(ValueError):
                compare(before, bad)

    def test_nested_poly_requires_exact_ordinate_at_same_index(self):

        def poly(a, b, **axis):
            return row('POLY', 'a', dict(points=[dict(x=2, y=a), dict(x=2, y=b)], **axis))

        before = poly(3, 4, yAxisDirection='up')
        page, = compare(before, poly(-3, -4))['documents']
        self.assertEqual((page['flips'], page['nested_flips']), (2, 2))
        for bad in (poly(-4, -3), poly(-3, 4), poly(-3, -4).replace(b'-4', b'-4.00000000000000001')):
            with self.assertRaises(ValueError):
                compare(before, bad)

    def test_non_axis_fields_and_missing_marker(self):
        line = dict(startX=1, endX=2, startY=7, endY=7, lineGroup='w')
        before = row('LINE', 'a', dict(**line, yAxisDirection='up'))
        after = dict(line, startY=-7, endY=-7)
        for change in (dict(startX=2), dict(lineGroup='v'), dict(startY=7), dict(endY=False)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                compare(before, row('LINE', 'a', after | change))
        with self.assertRaises(ValueError):
            compare(row('LINE', 'a', line), row('LINE', 'a', after))
        with self.assertRaises(ValueError):
            compare(row('COMPONENT', 'a', dict(y=7, rotation=0, yAxisDirection='up')),
                    row('COMPONENT', 'a', dict(y=-7, rotation=90)))

    def test_ambiguous_records_and_shell_changes(self):
        r = row('TEXT', 'a', dict(y=4))
        for bad in (r + r, b'', row('TEXT', None, dict(y=4)), row('TEXT', 'a', dict(y=4), ticket=3)):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                compare(r, bad)

    def test_unsupported_numbers_retain_exact_text_and_zero_spelling_cannot_hide(self):
        raw = row('PIN', 'a', dict(x=10000001, y=0.5)).replace(b'0.5', b'0.50000000000000001')
        point, = compare(raw, raw)['geometry']
        self.assertEqual(point['data']['x']['lexeme'], '10000001')
        self.assertEqual(point['data']['y']['lexeme'], '0.50000000000000001')
        with self.assertRaisesRegex(ValueError, 'zero spelling'):
            compare(row('ATTR', 'a', dict(y=0, yAxisDirection='up')), row('ATTR', 'a', dict(y=-0.0)))
