from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import kb
import enet_module_store as em
import library_page_store as lp
import module_library_screen as screen
from test_library_page_store import native_source
from verify_jlceda_enet_v2 import normalize_source


@unittest.skipUnless(sys.platform == 'win32', 'Native replay requires D-drive Windows paths')
class ModuleLibraryScreenTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=lp.ROOT / '.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.root = self.folder / 'store'
        raw = native_source().decode('utf-8')
        for key, value in [('Unique ID', 'core'), ('Designator', 'U01')]:
            raw += json.dumps({'type': 'ATTR', 'id': key, 'ticket': 1}) + '||' + json.dumps({'parentId': 'c', 'key': key, 'value': value}) + '|\n'
        path = self.folder / 'source.epru'
        path.write_text(raw, encoding='utf-8')
        self.sid = kb.add(self.root, path, 'test://native', kind='pipeline-run', license='native-license')
        plan = dict(schema_version=1, kind='jlceda-library-page-archive-plan', source_record_id=self.sid,
                    page_uuid='page', scalar_context=None)
        path = self.folder / 'library-plan.json'
        path.write_bytes(eb.encode(plan))
        self.lid = lp.archive(self.root, path)['evidence_record_id']
        self.source = dict(version='2.0.0', components={
            'core': dict(props={'Unique ID': 'core', 'Designator': 'U01', 'Symbol': 'sym'},
                         pinInfoMap={'01': dict(name='', number='01', net='GND')}),
            'peer': dict(props={'Designator': 'P1'}, pinInfoMap={'1': dict(name='', number='1', net='GND')})},
            designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
        self.cid = self.add_candidate(self.source)
        self.plan = dict(schema_version=1, kind='jlceda-module-library-screen-plan', candidate_record_id=self.cid,
                         library_record_id=self.lid, components=[dict(enet_component_id='core', native_component_id='c')])

    def add_candidate(self, source):
        path = self.folder / 'report.json'
        path.write_bytes(eb.encode(normalize_source(json.dumps(source))))
        return em.import_candidate(self.root, path, ['core'], 'test://enet/' + kb.file_digest(path),
                                   'enet-license', source_version=2)['candidate_record_id']

    def test_complete_boundary_and_unknown_name_remain_without_authority_writes(self):
        before = len(kb.read_records(self.root))
        result = screen.build(self.root, self.plan)
        self.assertEqual(len(kb.read_records(self.root)), before)
        self.assertEqual(result['summary'], dict(selected_components=1, withheld_components=1, boundary_nets=1, external_components=1))
        self.assertEqual(result['candidate']['nets'][0]['external_pins'], [
            {'component_id': 'peer', 'pin_id': '1', 'source_pointer': '/components/peer/pinInfoMap/1'}])
        row = result['components'][0]
        self.assertEqual(row['identity_comparisons']['unique_id']['state'], 'exact')
        self.assertEqual(row['pins'][0]['enet_pin']['number'], '01')
        self.assertEqual(row['pins'][0]['enet_pin']['intentional_nc'], 'unknown')
        self.assertIn('pin-name-unknown', row['shortages'])
        self.assertEqual(result['provenance']['module']['license'], 'enet-license')
        self.assertEqual(result['provenance']['library']['source']['license'], 'native-license')
        self.assertEqual(result['provenance']['library']['source']['record_id'], self.sid)
        self.assertEqual(result['design_use'], 'not-authorized')
        self.assertEqual(result['physical_pin_correspondence'], 'not-proven')
        self.assertEqual(result['native_symbol_to_footprint_number_agreement'], 'candidate-only')
        self.assertTrue(any('physical correspondence' in item for item in result['limitations']))

    def test_binding_complete_bijection_and_schema_failures(self):
        for changes in [dict(components=[]), dict(components=[self.plan['components'][0]]*2),
                        dict(schema_version=True), dict(command='calc'),
                        dict(components=[dict(enet_component_id='peer', native_component_id='c')]),
                        dict(components=[dict(enet_component_id='core', native_component_id='missing')])]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                screen.build(self.root, dict(self.plan, **changes))

    def test_wrong_identity_and_exact_pin_number_are_withheld(self):
        source = deepcopy(self.source)
        source['components']['core']['props'].update(Designator='U1', Symbol='different')
        pin = source['components']['core']['pinInfoMap'].pop('01')
        pin['number'] = '1'
        source['components']['core']['pinInfoMap']['1'] = pin
        cid = self.add_candidate(source)
        result = screen.build(self.root, dict(self.plan, candidate_record_id=cid))
        row = result['components'][0]
        self.assertIn('identity-designator-conflict', row['shortages'])
        self.assertIn('identity-symbol-conflict', row['shortages'])
        self.assertIn('native-enet-pin-set-difference', row['shortages'])
        self.assertEqual(row['pins'][0]['native_match_count'], 0)

    def test_exact_name_candidate_and_name_conflict_remain_unverified(self):
        raw = native_source().decode('utf-8')
        lines = raw.splitlines(keepends=True)
        page = next(i for i, line in enumerate(lines) if 'SCH_PAGE' in line)
        lines.insert(page, json.dumps({'type': 'ATTR', 'id': 'label', 'ticket': 1}) + '||' +
                     json.dumps({'parentId': 'pin', 'key': 'Pin Name', 'value': 'GND'}) + '|\n')
        for key, value in [('Unique ID', 'core'), ('Designator', 'U01')]:
            lines.append(json.dumps({'type': 'ATTR', 'id': key, 'ticket': 1}) + '||' +
                         json.dumps({'parentId': 'c', 'key': key, 'value': value}) + '|\n')
        path = self.folder / 'named.epru'
        path.write_text(''.join(lines), encoding='utf-8')
        sid = kb.add(self.root, path, 'test://named-native', kind='pipeline-run', license='native-license')
        plan_path = self.folder / 'named-plan.json'
        plan_path.write_bytes(eb.encode(dict(schema_version=1, kind='jlceda-library-page-archive-plan',
                                            source_record_id=sid, page_uuid='page', scalar_context=None)))
        lid = lp.archive(self.root, plan_path)['evidence_record_id']
        for name, expected in [('GND', 'exact'), ('VCC', 'conflict'), ('', 'unknown')]:
            with self.subTest(name=name):
                source = deepcopy(self.source)
                source['components']['core']['pinInfoMap']['01']['name'] = name
                cid = self.add_candidate(source)
                result = screen.build(self.root, dict(self.plan, candidate_record_id=cid, library_record_id=lid))
                row = result['components'][0]
                self.assertEqual(row['pins'][0]['name_comparison']['state'], expected)
                self.assertEqual(row['state'], 'exact-key-number-candidate' if expected == 'exact' else 'withheld')
                self.assertEqual(result['design_use'], 'not-authorized')
                self.assertEqual(result['engineering_verification'], 'not-run')

    def test_evaluation_dependency_and_history_do_not_bypass_integrity(self):
        candidate, path = eb.load_record(self.root, self.cid)
        label_file = self.folder / 'labels.json'
        label_file.write_bytes(b'{}')
        label = kb.add(self.root, label_file, 'test://labels', kind='retrieval-qrels')
        forged = kb.add(self.root, path, 'test://forged', kind='pipeline-run', derived_from=candidate['derived_from'],
                        license=candidate['license'], metadata={'role': 'enet-module-candidate-v2', 'dependency_record_ids': [label]})
        for active in (True, False):
            with self.assertRaisesRegex(ValueError, 'evaluation-excluded'):
                screen.build(self.root, dict(self.plan, candidate_record_id=forged), require_active=active)
        with self.assertRaisesRegex(ValueError, 'boolean'):
            screen.build(self.root, self.plan, require_active='false')

    def test_supersession_and_backup_restore(self):
        before = screen.build(self.root, self.plan)
        backup = self.folder / 'backup.zip'
        eb.backup(self.root, backup)
        restored = self.folder / 'restore'
        eb.restore(backup, restored)
        self.assertEqual(screen.build(restored, self.plan), before)
        path = self.folder / 'revision.epru'
        path.write_bytes(b'changed native revision')
        kb.add(self.root, path, 'test://native', kind='pipeline-run', supersedes=[self.sid])
        with self.assertRaisesRegex(ValueError, 'Inactive'):
            screen.build(self.root, self.plan)
        historical = screen.build(self.root, self.plan, require_active=False)
        self.assertTrue(historical['provenance']['library']['historical_access'])
        self.assertFalse(historical['provenance']['library']['active'])

    def test_cli_exclusive_output_and_invalid_plan_prewrite(self):
        plan = self.folder / 'plan.json'
        output = self.folder / 'screen.json'
        plan.write_bytes(eb.encode(self.plan))
        command = [sys.executable, str(lp.ROOT/'scripts/module_library_screen.py'), '--root', str(self.root),
                   '--plan', str(plan), '--output', str(output)]
        result = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout+result.stderr)
        original = output.read_bytes()
        self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
        self.assertEqual(output.read_bytes(), original)
        output.unlink()
        plan.write_bytes(b'{"schema_version":1,"schema_version":1}')
        self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
        self.assertFalse(output.exists())


if __name__ == '__main__':
    unittest.main()
