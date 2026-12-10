import copy
import hashlib
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from verify_jlceda_native_static_v3 import rebuild_source, validate_report
from verify_jlceda_native_static_v2 import rebuild_source as v2


def row(kind, identifier=None, payload=None, *, empty=False):
    outer = dict(type=kind, ticket=2)
    if identifier is not None:
        outer['id'] = identifier
    return json.dumps(outer, ensure_ascii=False) + '||' + ('' if empty else json.dumps(payload, ensure_ascii=False)) + '|'


def head():
    return row('DOCHEAD', payload=dict(uuid='d', docType='PCB', client='client'))


def fixture():
    return '\ufeff' + '\r\n'.join([head(), row('META', 'META', dict(title='电源')),
        row('NET', '["NET",""]', empty=True),
        row('RULE_SELECTOR', '["RULE_SELECTOR",["NET",""]]', empty=True),
        row('LINE', 'deleted', empty=True), row('LINE', 'live', dict(x=1))]) + '\r\n'


class NativeStaticV3Tests(unittest.TestCase):
    def test_tombstones_preserved_exact_and_v2_stays_rejecting(self):
        text = fixture()
        report = rebuild_source(text)
        self.assertEqual(validate_report(report)['state'], 'observed')
        self.assertEqual(report['schema_version'], 3)
        self.assertEqual(report['source_sha256'], hashlib.sha256(text.encode()).hexdigest())
        self.assertEqual((report['summary']['tombstone_count'], report['summary']['live_atom_count']), (3, 2))
        rows = report['documents'][0]['records']
        self.assertEqual([r['payload_state'] for r in rows], ['object', 'empty', 'empty', 'empty', 'object'])
        for r in rows:
            loc = r['locator']
            self.assertEqual(text.encode()[loc['byte_start']:loc['byte_end']].decode(), loc['quote'])
            if r['payload_state'] == 'empty':
                self.assertIsNone(r['payload'])
                self.assertEqual(r['payload_quote'], '')
        with self.assertRaises(ValueError):
            v2(text)

    def test_tombstone_does_not_authorize_duplicate_replay(self):
        for first, second in [('abc', 'ABC'), ('["NET","gnd"]', '["NET","GND"]')]:
            for empty_first in (True, False):
                text = '\n'.join([head(), row('NET', first, {}, empty=empty_first),
                                  row('NET', second, {}, empty=not empty_first)])
                with self.assertRaises(ValueError):
                    rebuild_source(text)

    def test_invalid_empty_and_literal_null_controls_are_rejected(self):
        for text in [row('DOCHEAD', empty=True), head()+'\n'+row('META', 'META', empty=True),
                     head()+'\n'+row('LINE', 'l', None),
                     head()+'\n'+row('DELETE_DOC', 'x', empty=True)]:
            with self.assertRaises(ValueError):
                rebuild_source(text)

    def test_tampered_tombstone_and_verification_claims_rejected(self):
        report = rebuild_source(fixture())
        for mutation in [lambda r: r['documents'][0]['records'].pop(1),
                         lambda r: r['documents'][0]['records'][1].update(payload={}, payload_state='object'),
                         lambda r: r['summary'].update(tombstone_count=0),
                         lambda r: r.update(network_membership='known'),
                         lambda r: r.update(host_verification='passed')]:
            altered = copy.deepcopy(report)
            mutation(altered)
            with self.assertRaises(ValueError):
                validate_report(altered)


if __name__ == '__main__':
    unittest.main()
