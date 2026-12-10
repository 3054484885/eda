import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
from verify_jlceda_native_pcb_pad_nets import rebuild_inventory, validate_report


def row(kind, rid, payload):
    return json.dumps(dict(type=kind, ticket=1, id=rid))+'||'+(
        '' if payload is ... else json.dumps(payload, ensure_ascii=False))+'|'


def source(payload=None):
    head = json.dumps(dict(type='DOCHEAD'))+'||'+json.dumps(dict(uuid='pcb', client='client', docType='PCB'))+'|'
    return '\ufeff'+head+'\r\n'+row('COMPONENT','c',{})+'\r\n'+row(
        'PAD_NET',json.dumps(['PAD_NET','c','01','p,1']), {'padNet':'GND'} if payload is None else payload)


class NativePcbPadNetTests(unittest.TestCase):
    def test_exact_identity_and_source_locators(self):
        raw = source()
        report = rebuild_inventory(raw,'pcb')
        self.assertTrue(validate_report(raw, report)['ok'])
        entry = report['pad_net_declarations'][0]
        self.assertEqual((entry['pad_number'],entry['pad_id']),('01','p,1'))
        self.assertEqual(raw.encode()[entry['locator']['byte_start']:entry['locator']['byte_end']].decode(),entry['locator']['quote'])
        self.assertEqual(report['physical_pad_correspondence'],'not-proven')

    def test_unknown_and_tombstone_not_connected_or_nc(self):
        for payload in ({}, {'padNet':None}, {'padNet':''}, {'padNet':0}):
            report = rebuild_inventory(source(payload),'pcb')
            self.assertEqual(report['counts']['unresolved_declarations'],1)
        report = rebuild_inventory(source(...),'pcb')
        self.assertEqual(report['counts']['active_pad_net_declarations'],0)
        self.assertEqual(report['pad_net_declarations'][0]['net']['state'],'deleted')

    def test_omission_tampering_and_promoted_validation_rejected(self):
        raw=source()
        for mutate in (lambda r:r['pad_net_declarations'].clear(),
                       lambda r:r['components'][0]['pad_nets'][0]['net'].update(value='VCC'),
                       lambda r:r.update(copper_connectivity='verified'),
                       lambda r:r['counts'].update(components=True)):
            report = copy.deepcopy(rebuild_inventory(raw,'pcb'))
            mutate(report)
            with self.assertRaises(ValueError):validate_report(raw,report)

    def test_wrong_document_and_malformed_key_rejected(self):
        with self.assertRaises(ValueError):rebuild_inventory(source(),'absent')
        raw=source().replace('\\"01\\"','1')
        with self.assertRaises(ValueError):rebuild_inventory(raw,'pcb')

    def test_distinct_raw_key_duplicates_are_not_resolved_by_order(self):
        raw=source()+'\n'+row('PAD_NET','[ "PAD_NET", "c", "01", "p,1" ]',{'padNet':'VCC'})
        report=rebuild_inventory(raw,'pcb')
        self.assertEqual(report['counts']['unresolved_declarations'],2)
        self.assertTrue(all('ambiguous-decoded-pad-key' in d['issues'] for d in report['pad_net_declarations']))
