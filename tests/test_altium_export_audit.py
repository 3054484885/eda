"""Synthetic, in-memory Altium ASCII and normalized ENET comparison cases."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from altium_export_audit import audit, replay
from verify_jlceda_enet_v2 import normalize_source


PIN = '|RECORD=2|OWNERINDEX=0|DESIGNATOR=1|NAME=A'
SCH = '\r\n'.join([
    '|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0',
    '|RECORD=1|UNIQUEID=A',
    '|RECORD=34|OWNERINDEX=0|NAME=Designator|TEXT=U1',
    PIN,
    '|RECORD=44|OWNERINDEX=0',
    '|RECORD=45|OWNERINDEX=3|MODELTYPE=PCBLIB|ISCURRENT=T|MODELNAME=FP',
])
PAD = '|RECORD=Pad|COMPONENT=7|NAME=1|NET=0|LAYER=TOP|X=1mil|Y=2mil'
PCB = '\r\n'.join([
    '|RECORD=Board|KIND=Protel_Advanced_PCB|VERSION=5.01',
    '|RECORD=Net|ID=0|NAME=GND',
    '|RECORD=Component|ID=7|SOURCEUNIQUEID=A|SOURCEDESIGNATOR=U1|PATTERN=FP',
    PAD,
])


def graph(net='GND'):
    component = dict(props={'Unique ID': 'A', 'Designator': 'U1', 'FootprintName': 'FP'},
                     pinInfoMap={'1': dict(name='A', number='1', net=net)})
    source = dict(version='2.0.0', components={'A': component}, designRule={},
                  differentialPair={}, netClass={}, equalLengthNetGroup={})
    return normalize_source(json.dumps(source))['graph']


class AltiumExportAuditTests(unittest.TestCase):
    def test_board_header_continuations_cannot_hide_pad_records(self):
        def insert(row):
            return PCB.replace('\r\n', '\r' + row + '\r\n', 1)
        result = audit(SCH, insert('|RECORD=Board|LAYER1NAME=Top'), graph(), graph())
        self.assertEqual(result['components']['A']['pins']['1']['pads'][0]['line'], 4)
        with self.assertRaises(ValueError):
            audit(SCH, insert(PAD), graph(), graph())

    def test_origin_and_current_model_are_independent(self):
        original = graph()
        original['components'][0]['props']['Origin Footprint'] = 'old'
        row = '\r\n|RECORD=41|OWNERINDEX=0|NAME=Origin Footprint|TEXT=old'
        result = audit(SCH + row, PCB, original, graph())
        self.assertEqual(result['summary']['origin_differs'], 1)
        self.assertEqual(result['components']['A']['schematic']['model'], 'FP')
        for text in [SCH, SCH + row + row, SCH + row.replace('old', 'FP')]:
            with self.subTest(text=text), self.assertRaises(ValueError):
                audit(text, PCB, original, graph())

    def test_net_zero_is_real_and_absence_is_not_a_matching_net(self):
        for board, net in [(PCB, ''), (PCB.replace('|NET=0', ''), 'GND'),
                           (PCB.replace('|NET=0', '|NET='), ''), (PCB + '\r\n' + PAD, 'GND')]:
            with self.subTest(board=board), self.assertRaises(ValueError):
                audit(SCH, board, graph(), graph(net))

    def test_frozen_source_rejects_substitution_before_archive_parsing(self):
        from altium_export_audit import MANIFEST
        m = json.loads(MANIFEST.read_text('utf-8'))
        src = m['source']
        file, = [v for v in m['files'] if v['path'].endswith('.zip')]
        entry = dict(path=file['path'].split('/')[-1], oid=file['git_blob'])
        with patch('altium_export_audit.git._git_oid', return_value=(src['commit'], src['root_tree'], 'sha1')), \
             patch('altium_export_audit.git._scoped_tree', return_value=src['selected_tree']), \
             patch('altium_export_audit.git._git_entries', return_value=[entry]), \
             patch('altium_export_audit.git._run_git', return_value=bytes(file['bytes'])), \
             self.assertRaisesRegex(ValueError, 'Wrong export bytes'):
            replay(MANIFEST.parent)

    def test_same_number_and_position_on_two_layers_retains_both_pads(self):
        pcb = PCB + '\r\n' + PAD.replace('TOP', 'MULTILAYER')
        result = audit(SCH, pcb, graph(), graph())
        self.assertEqual(result['summary']['physical_pads'], 2)
        self.assertEqual(result['summary']['missing_net'], 0)
        self.assertEqual(result['a1'], 'blocked')

    def test_missing_net_and_empty_board_export_do_not_prove_nc(self):
        pcb = PCB.replace('|NET=0', '')
        result = audit(SCH, pcb, graph(), graph(''))
        self.assertEqual(result['summary']['missing_net'], 1)
        self.assertEqual(result['a1'], 'blocked')

    def test_ambiguous_fields_and_duplicate_ids(self):
        for pcb in (PCB + '|NAME=1', PCB + '\r\n|RECORD=Net|ID=0|NAME=GND',
                    PCB + '\r\n' + PCB.split('\r\n')[2]):
            with self.subTest(pcb=pcb), self.assertRaises(ValueError):
                audit(SCH, pcb, graph(), graph())

    def test_schematic_owner_identity_and_model(self):
        for old, new in [(PIN, PIN.replace('OWNERINDEX=0', 'OWNERINDEX=1')),
                         ('OWNERINDEX=3', 'OWNERINDEX=0'), ('TEXT=U1', 'TEXT=U2'),
                         ('MODELNAME=FP', 'MODELNAME=FP_2'), ('NAME=A', 'NAME=B'),
                         ('DESIGNATOR=1', 'DESIGNATOR=01')]:
            with self.subTest(change=new), self.assertRaises(ValueError):
                audit(SCH.replace(old, new), PCB, graph(), graph())

    def test_missing_logical_pin_or_pad(self):
        sch = SCH.replace(PIN, '|RECORD=6|OWNERINDEX=0')
        with self.assertRaises(ValueError):
            audit(sch, PCB, graph(), graph())
        with self.assertRaises(ValueError):
            audit(SCH, PCB.removesuffix('\r\n' + PAD), graph(), graph())

    def test_board_identity_and_net_conflicts(self):
        for old, new in [('SOURCEUNIQUEID=A', 'SOURCEUNIQUEID=B'), ('U1', 'U2'),
                         ('PATTERN=FP', 'PATTERN=FP_2'), ('COMPONENT=7', 'COMPONENT=8'),
                         ('NET=0', 'NET=9'), ('NAME=GND', 'NAME=VCC')]:
            with self.subTest(change=new), self.assertRaises(ValueError):
                audit(SCH, PCB.replace(old, new), graph(), graph())
