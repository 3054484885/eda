from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from verify_jlceda_native_static_v2 import rebuild_source, validate_report, object_text, unicode_upper
from verify_jlceda_native_static_roundtrip import archive_roundtrip


def row(outer, payload):
    return json.dumps(outer, ensure_ascii=False, separators=(',', ':')) + '||' + json.dumps(
        payload, ensure_ascii=False, separators=(',', ':')) + '|'


def head(uuid='doc'):
    return row(dict(type='DOCHEAD'), dict(uuid=uuid, docType='SCH_PAGE', client='client'))


def atom(kind='PIN', identifier='p1', **extra):
    return row(dict(type=kind, ticket=2, id=identifier, **extra), dict(label='电源', flag=True))


class NativeStaticV2Tests(unittest.TestCase):
    def test_immutable_archive_restore_keeps_source_and_diagnostics_out_of_search(self):
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory(dir=root/'.runtime') as folder:
            report_path = Path(folder)/'report.json'
            report_path.write_text(json.dumps(rebuild_source(head()+'\n'+atom(firstTicket=0))), encoding='utf-8')
            result = archive_roundtrip(report_path, Path(folder)/'roundtrip')
            self.assertTrue(result['source_bytes_equal'])
            self.assertTrue(result['report_bytes_equal'])
            self.assertTrue(result['uppercase_bytes_equal'])
            self.assertTrue(result['restored_doctor_ok'])
            self.assertEqual(result['search_units'], 0)

    def test_bom_crlf_and_multibyte_locators_are_exact(self):
        text = '\ufeff'+head()+'\r\n'+atom(firstTicket=0)+'\r\n'
        report = rebuild_source(text)
        self.assertEqual(validate_report(report)['state'], 'observed')
        self.assertEqual(report['source_sha256'], hashlib.sha256(text.encode()).hexdigest())
        self.assertNotIn('ticket', report['documents'][0]['head']['outer'])
        entry = report['documents'][0]['records'][0]
        self.assertEqual(entry['outer']['firstTicket'], 0)
        self.assertEqual(text.encode()[entry['locator']['byte_start']:entry['locator']['byte_end']].decode(),
                         entry['locator']['quote'])
        self.assertEqual(entry['locator']['line'], 2)
        self.assertEqual(report['network_membership'], 'unknown')

    def test_report_tampering_and_json_boolean_are_detected(self):
        report = rebuild_source(head()+'\n'+atom())
        for mutate in (
                lambda r: r['documents'][0]['records'][0]['payload'].update(flag=1),
                lambda r: r['documents'][0]['records'][0]['locator'].update(byte_start=0),
                lambda r: r.update(host_verification='passed'),
                lambda r: r.update(dependency_closure='complete'),
                lambda r: r['summary'].update(record_count=5),
                lambda r: r.update(source_sha256='0'*64)):
            altered = copy.deepcopy(report)
            mutate(altered)
            with self.assertRaises(ValueError):
                validate_report(altered)

    def test_creation_clock_not_replaced_by_update_clock(self):
        report = rebuild_source(head()+'\n'+atom(firstTicket=30))
        outer = report['documents'][0]['records'][0]['outer']
        self.assertEqual((outer['ticket'], outer['firstTicket']), (2, 30))
        absent = rebuild_source(head()+'\n'+atom())
        self.assertNotIn('firstTicket', absent['documents'][0]['records'][0]['outer'])
        for value in (True, -1, 0.25, 2**53, None, '0'):
            with self.assertRaises(ValueError):
                rebuild_source(head()+'\n'+atom(firstTicket=value))

    def test_normalization_does_not_merge_or_replay_duplicates(self):
        for first, second in ((atom('NET', 'abc'), atom('NET', 'ABC')),
                              (atom('NET', 'abc'), atom('OTHER', 'ABC')),
                              (atom('OTHER', 'a'), atom('PIN', 'a'))):
            with self.assertRaises(ValueError):
                rebuild_source(head()+'\n'+first+'\n'+second)
        report = rebuild_source(head()+'\n'+atom('NET', '["NET",""]')+'\n'+
                                atom('RULE_SELECTOR', '["RULE_SELECTOR",["NET",""]]'))
        self.assertEqual(report['summary']['normalized_identity_count'], 2)
        self.assertEqual(report['documents'][0]['records'][0]['raw_id'], '["NET",""]')

    def test_unicode_mapping_is_pinned_independently_of_python_version(self):
        self.assertEqual(unicode_upper('aß꟏ꟓꟕ\U00016ebb'), 'ASS꟎꟒꟔\U00016ea0')
        with self.assertRaises(ValueError):
            rebuild_source(head()+'\n'+atom('NET', '\ua7cf')+'\n'+atom('NET', '\ua7ce'))

    def test_document_scope_and_bounds(self):
        text = '\n'.join(head('d'+str(i))+'\n'+atom() for i in range(263))
        self.assertEqual(rebuild_source(text)['summary']['document_count'], 263)
        with self.assertRaises(ValueError):
            rebuild_source(head()+'\n'+head())
        with self.assertRaises(ValueError):
            rebuild_source('\n'.join(head('d'+str(i)) for i in range(1025)))
        with self.assertRaises(ValueError):
            rebuild_source(head()+'\n'+ '\n'.join(atom(identifier=str(i)) for i in range(20000)))
        with self.assertRaises(ValueError):
            rebuild_source(' '*(4*1024*1024+1))

    def test_unsupported_history_is_not_successful_static_observation(self):
        for extra in ({'pend': False}, {'revoke': False}, {'num': 0}, {'client': 'x'}):
            with self.assertRaises(ValueError):
                rebuild_source(head()+'\n'+atom(**extra))
        for kind in ('EDIT_HEAD', 'DELETE_DOC', 'REVOKE', 'PEND', 'X_NET', 'X_SIGNALS', 'X_NET_GROUP', 'X_SIGNAL_GROUP'):
            with self.assertRaises(ValueError):
                rebuild_source(head()+'\n'+atom(kind))
        with self.assertRaises(ValueError):
            rebuild_source(head()+'\n'+json.dumps(dict(type='PIN', ticket=1, id='a'))+'|||')

    def test_array_identity_mismatch_and_alias_refused(self):
        for value in ('[]', '["PIN"]', '["NET","a"]', '["X_SIGNALS","a"]', '["PIN","a",]',
                      '["PIN",'+ '['*48+'0'+']'*48+']', '["PIN","\\ud800"]'):
            with self.assertRaises(ValueError):
                rebuild_source(head()+'\n'+atom(identifier=value))

    def test_hostile_json_depth_duplicates_surrogates_and_suffix(self):
        for payload in ('{"a":1,"a":2}', '{"a":"\\ud800"}',
                        '{"a":'+ '['*48+'0'+']'*48+'}', '{} ,"x":1', 'null', '[]'):
            source = head()+'\n'+json.dumps(dict(type='PIN', ticket=1, id='a'))+'||'+payload+'|'
            with self.assertRaises((ValueError, UnicodeError)):
                rebuild_source(source)
        object_text('{"a":'+ '['*47+'0'+']'*47+'}')

    def test_termination_and_no_head_failure(self):
        for value in ('', atom(), head()+'\n\n', head()+'\r', head()[:-1]+'\n'):
            with self.assertRaises(ValueError):
                rebuild_source(value)
        self.assertEqual(rebuild_source(head()[:-1])['summary']['record_count'], 1)


if __name__ == '__main__':
    unittest.main()
