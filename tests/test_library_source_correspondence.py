"""Source-bound comparison must replay upstream and preserve engineering gaps."""
from pathlib import Path
import subprocess
import sys
import unittest
from jsonschema import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import kb
import library_pin_correspondence as lpc
import library_source_correspondence as source
import package_pins as pp
import test_module_package_pin_consumption as module_fixture
import test_library_pin_correspondence as library_fixture


class LibrarySourceCorrespondenceTests(unittest.TestCase):
    def setUp(self):
        fixture = module_fixture.ModulePackagePinConsumptionTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.f = fixture
        self.root = fixture.root
        self.proposal = fixture.report_result['run_record_id']
        self.assets = library_fixture.LibraryPinCorrespondenceTests().make_input()
        del self.assets['datasheet_pins']
        self.assets['expected_identity'] = dict(manufacturer='Synthetic', mpn='TEST-MODULE', package='HSOP')
        for key, rows in (('symbol', 'pins'), ('footprint', 'pads')):
            self.assets[key][rows] = [{'number': '1'}, {'number': '2'}]
        self.rehash()

    def rehash(self):
        for key in ('device', 'symbol', 'footprint'):
            self.assets['capture']['response_sha256'][key] = lpc.canonical_hash(self.assets[key])

    def build(self):
        return source.build(self.root, self.proposal, self.assets)

    def test_full_replay_preserves_anchors_revision_and_unresolved_row(self):
        result = self.build()
        self.assertEqual(result['identity_state'], 'exact')
        self.assertEqual(result['source_identity']['document_revision'], 'A')
        self.assertEqual(len(result['source_assertions']['fields']), 2)
        self.assertEqual(result['source_assertions']['fields'][0]['evidence']['page'], 1)
        self.assertEqual(result['selected_rows'][-1]['state'], 'unresolved-identifier')
        self.assertEqual(result['comparison']['state'], 'incomplete-or-unknown')
        self.assertEqual(result['comparison']['number_completeness'], 'not-proven')
        self.assertEqual(result['design_use'], 'not-authorized')
        self.assertEqual(result['package_applicability'], 'header-label-only')
        self.assertEqual(len(result['comparison']['number_equivalent_candidates']), 2)
        self.assertEqual(result['dependencies'][0]['record_id'], self.proposal)
        frozen = eb.encode(result)
        self.assets['capture']['method'] = 'official-read-only-cli'
        self.assertEqual(eb.encode(result), frozen)

    def test_identity_conflict_unknown_and_no_free_datasheet_input(self):
        for value, expected in (('WRONG', 'conflict'), (None, 'unknown')):
            self.assets['expected_identity']['mpn'] = value
            result = self.build()
            self.assertEqual(result['identity_state'], expected)
            self.assertEqual(result['comparison']['number_equivalent_candidates'], [])
        self.assets['datasheet_pins'] = [{'number': '1', 'state': 'candidate'}]
        with self.assertRaises(ValidationError):
            self.build()

    def test_rehashed_forged_proposal_and_wrong_parent_rejected(self):
        _, path = eb.load_record(self.root, self.proposal)
        report = eb.read_json(path)
        report['tables'][0]['rows'].pop()
        forged = eb.save_artifact(self.root, report, 'test://forged-pin-report', 'pipeline-run', self.f.sid)
        with self.assertRaisesRegex(ValueError, 'complete current replay'):
            source.build(self.root, forged, self.assets)
        wrong = eb.save_artifact(self.root, report, 'test://wrong-parent', 'pipeline-run', self.f.f['source_id'])
        with self.assertRaises(ValueError):
            source.build(self.root, wrong, self.assets)

    def test_evaluation_descendant_and_unsupported_report_remain_unusable(self):
        value = self.build()
        doc, _ = eb.load_structure(self.root, self.f.sid)
        doc['pages'][0]['tables'] = []
        sid = eb.save_artifact(self.root, doc, 'test://unsupported-structure', 'document-structure',
                               value['source_proposal']['source_record_id'])
        _, report = pp.propose(self.root, sid, 'HSOP')
        rid = eb.save_artifact(self.root, report, 'test://unsupported-report', 'pipeline-run', sid)
        result = source.build(self.root, rid, self.assets)
        self.assertIsNone(result['source_assertions'])
        self.assertEqual(result['comparison']['number_equivalent_candidates'], [])
        self.assertEqual(result['completeness'], 'not-proven')
        eval_id = eb.save_artifact(self.root, {}, 'test://evaluation-root', 'evaluation-report',
                                   value['source_proposal']['source_record_id'])
        bad = eb.save_artifact(self.root, report, 'test://eval-child', 'pipeline-run', eval_id)
        with self.assertRaisesRegex(ValueError, 'evaluation-derived'):
            source.build(self.root, bad, self.assets)

    def test_backup_restore_and_source_revision_invalidation(self):
        before = self.build()
        backup = self.f.base / 'library-backup.zip'
        restored = self.f.base / 'library-restored'
        eb.backup(self.root, backup)
        eb.restore(backup, restored)
        self.assertEqual(before, source.build(restored, self.proposal, self.assets))
        record, path = eb.load_record(self.root, before['source_proposal']['source_record_id'])
        kb.add(self.root, path, 'test://new-source-revision', kind='datasheet', supersedes=[record['record_id']])
        with self.assertRaisesRegex(ValueError, 'inactive'):
            self.build()

    def test_actual_cli_export_failure_and_store_no_write(self):
        assets_path = self.f.base / 'library-assets.json'
        assets_path.write_bytes(eb.encode(self.assets))
        output = self.f.base / 'exchange/source-bound.json'
        result = subprocess.run([sys.executable, str(source.lpc.ROOT/'scripts/library_source_correspondence.py'),
                                 '--root', str(self.root), '--proposal', self.proposal,
                                 '--assets', str(assets_path), '--out', str(output)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(eb.read_json(output), self.build())
        original = output.read_bytes()
        with self.assertRaisesRegex(ValueError, 'distinct new'):
            source.export(self.root, self.proposal, assets_path, output)
        self.assertEqual(original, output.read_bytes())
        bad_output = self.root / 'untracked/report.json'
        with self.assertRaisesRegex(ValueError, 'knowledge'):
            source.export(self.root, self.proposal, assets_path, bad_output)
        self.assertFalse(bad_output.parent.exists())
        assets_path.write_text('{"schema_version":1,"schema_version":1}', encoding='utf-8')
        with self.assertRaises(ValueError):
            source.export(self.root, self.proposal, assets_path, self.f.base/'no-output/report.json')
        self.assertFalse((self.f.base/'no-output').exists())


if __name__ == '__main__':
    unittest.main()
