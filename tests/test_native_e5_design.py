"""Synthetic PCB comparisons retain identity and provenance even when sums match."""
import json
import unittest

from scripts.audit_jlceda_archive_body import _documents
from scripts.native_e5_design import compare_design


def row(kind, uid, payload, ticket=2):
    shell = {'type': kind, 'ticket': ticket}
    if uid is not None:
        shell['id'] = uid
    body = '' if payload is None else json.dumps(payload)
    return (json.dumps(shell) + '||' + body + '|\n').encode()


def placeholder(uid='a', maximum=5, kind='LINE', ticket=286):
    return row('ELE_PLACEHOLDER', uid, dict(dataType=kind, max=maximum), ticket)


def compare(before, after, kind='PCB', version='1'):
    def parse(body, client, revision, locations):
        head = dict(docType=kind, uuid='p', client=client, version=revision, updateTime=1, editVersion='4.1')
        data = row('DOCHEAD', None, head, 0) + row('META', 'META', dict(title='p'), 1) + body
        return _documents(data, locations=locations)[kind, 'p'][0]

    source, archive = {}, {}
    return compare_design(parse(before, 'source', '1', source), parse(after, 'reader', version, archive),
                          source, archive)


class NativeDesignTest(unittest.TestCase):
    def test_reorder_and_sparse_numeric_suffixes(self):
        line = row('LINE', 'e5', dict(x=1))
        deleted = row('RULE_SELECTOR', 'd', None)
        report = compare(line + deleted + placeholder(), placeholder() + deleted + line)
        self.assertEqual((report['non_placeholder_rows'], report['tombstones']), (3, 1))
        self.assertTrue(report['non_placeholder_order_changed'])
        self.assertEqual(report['deletion_locations'], [['d', 'RULE_SELECTOR', 4, 4]])
        p = report['placeholders']
        self.assertEqual((p['unchanged'], p['changes'], p['meaning']), (1, [], 'unknown'))
        group, = p['groups']
        self.assertEqual(group['source'], group['archive'])
        self.assertTrue(group['source']['sum_plus_count_matches_span'])

    def test_unchanged_sum_does_not_hide_ticket_or_max_changes(self):
        for other, count in ((placeholder(ticket=287) + placeholder('b', 1), 1),
                             (placeholder(maximum=4) + placeholder('b', 2), 2)):
            with self.subTest(other=other):
                p = compare(placeholder() + placeholder('b', 1), other)['placeholders']
                self.assertTrue(p['groups'][0]['sum_equal'])
                self.assertEqual((p['changed'], p['unchanged']), (count, 2 - count))
                self.assertEqual(p['changes'][0]['source'], dict(ticket=286, dataType='LINE', max=5, line=3))
                self.assertEqual(p['changes'][0]['archive']['ticket'], 287 if count == 1 else 286)

    def test_changed_type_and_replaced_identity(self):
        p = compare(placeholder() + placeholder('b', 0),
                    placeholder('c', 0) + placeholder(kind='PAD_NET'))['placeholders']
        self.assertEqual([p[k] for k in ('changed', 'source_only', 'archive_only', 'unchanged')], [1, 1, 1, 0])
        a, b, c = p['changes']
        self.assertEqual([a['id'], a['source']['line'], a['archive']['line']], ['a', 3, 4])
        self.assertNotIn('archive', b)
        self.assertNotIn('source', c)
        self.assertIsNone(next(g for g in p['groups'] if g['data_type'] == 'PAD_NET')['sum_equal'])

    def test_strict_records_and_document_identity(self):
        line = row('LINE', 'e5', dict(x=1))
        for other in (b'', line + line, row('LINE', 'e5', dict(x=1), 3),
                      row('LINE', 'e5', dict(x=1.0000000000000002)), placeholder('e5'),
                      row('PAD_NET', 'e5', dict(x=1)), row('LINE', 'e5', None)):
            for pair in ((line, other), (other, line)):
                with self.subTest(pair=pair), self.assertRaises(ValueError):
                    compare(*pair)
        with self.assertRaises(ValueError):
            compare(line, line, version='2')
        with self.assertRaises(ValueError):
            compare(placeholder(), placeholder(), kind='SCH')

    def test_malformed_simulation_is_not_a_live_record(self):
        for body in (row(' ', 'e1', {}), row('LINE', 'e1', []), row('LINE', 'e1', False),
                     row('LINE', 'e1', {}).replace(b'"ticket": 2, ', b'')):
            with self.subTest(body=body), self.assertRaises(ValueError):
                compare(body, body, kind='SIMULATION')

    def test_invalid_placeholders_even_if_identical(self):
        for body in (placeholder(maximum=-1), placeholder(maximum=True), placeholder(maximum=2**53),
                     placeholder(maximum=2**53 - 1) + placeholder('b', 1), placeholder(kind=' '),
                     placeholder().replace(b'286', b'-0'), placeholder().replace(b'"max": 5', b'"max": -0'),
                     placeholder().replace(b'"ticket"', b'"firstTicket": 1, "ticket"'),
                     placeholder() * 2, row('ELE_PLACEHOLDER', 'a', None)):
            with self.subTest(body=body), self.assertRaises(ValueError):
                compare(body, body)
