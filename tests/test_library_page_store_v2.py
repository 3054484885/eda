"""Explicit v2 archive/replay failure cases; synthetic data, no accuracy labels."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import evidence_base as eb
import kb
import library_page_store as v1
import library_page_store_v2 as store
import library_routed_pins_v2 as routed
from test_library_page_store import native_source
from verify_pin_candidates import create_case


def deleted_source():
    text = native_source().decode('utf-8')
    # Tombstones are empty payloads, not JSON null. One selected PAD and one name are deleted.
    text = text.replace('{"num": "01"}|', '|')
    pin = '{"type": "ATTR", "id": "name", "ticket": 1}|||\n'
    return text.replace('{"type": "DOCHEAD"}||{"docType": "SCH_PAGE"',
                        pin + '{"type": "DOCHEAD"}||{"docType": "SCH_PAGE"').encode('utf-8')


@unittest.skipUnless(sys.platform == 'win32', 'Professional CLI uses D-drive Windows paths')
class LibraryV2Tests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT / '.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.root = self.folder / 'store'
        self.source = self.add(deleted_source(), 'test://native')
        self.plan = dict(schema_version=2, kind='jlceda-library-page-archive-plan',
                         source_record_id=self.source, page_uuid='page')
        self.plan_path = self.folder / 'plan.json'

    def add(self, raw, uri, **options):
        path = self.folder / 'input.bin'
        path.write_bytes(raw)
        return kb.add(self.root, path, uri, kind=options.pop('kind', 'pipeline-run'),
                      license=options.pop('license', 'test-license'), **options)

    def archive(self, plan=None, **options):
        self.plan_path.write_bytes(eb.encode(self.plan if plan is None else plan))
        return store.archive(self.root, self.plan_path, **options)

    def forged(self, packet, parent, **options):
        return self.add(eb.encode(packet), 'test://forged/' + eb.identity(packet) + str(options),
                        derived_from=parent, metadata={'role': store.EVIDENCE_ROLE}, **options)

    def test_deletions_survive_archive_query_restore_and_never_enter_search(self):
        out = self.archive(); rid = out['evidence_record_id']
        expected = store.resolve(self.root, rid)
        observation = expected['packet']['observation']
        self.assertEqual(len(observation['deleted_records']), 2)
        binding = store.query(self.root, rid, 'c')['binding']
        self.assertFalse(binding['footprint']['pads'])
        self.assertIn('deleted-library-records-require-review', binding['number_comparison']['shortages'])
        self.assertEqual(eb.load_record(self.root, self.source)[1].read_bytes(), deleted_source())
        self.assertEqual(self.archive(), out)
        self.assertEqual(len(kb.read_records(self.root)), 3)
        eb.build_index(self.root)
        self.assertFalse(eb.evaluation_snapshot(self.root)['units'])
        eb.backup(self.root, self.folder / 'backup.zip')
        restored = self.folder / 'restored'
        eb.restore(self.folder / 'backup.zip', restored)
        self.assertEqual(store.resolve(restored, rid), expected)
        eb.build_index(restored)
        self.assertTrue(eb.doctor(restored)['ok'])

    def test_explicit_versions_and_roles_do_not_fallback(self):
        for changes in [dict(schema_version=1), dict(schema_version=True), dict(scalar_context=None),
                        dict(page_uuid='p\0q')]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.archive(dict(self.plan, **changes))
        out = self.archive()
        with self.assertRaisesRegex(ValueError, 'role'):
            v1.resolve(self.root, out['evidence_record_id'])
        clean = self.add(native_source(), 'test://clean')
        self.plan_path.write_bytes(eb.encode(dict(schema_version=1, kind=self.plan['kind'],
            source_record_id=clean, page_uuid='page', scalar_context=None)))
        old = v1.archive(self.root, self.plan_path)
        with self.assertRaisesRegex(ValueError, 'role'):
            store.resolve(self.root, old['evidence_record_id'])

    def test_rehashed_tampering_cannot_remove_deletions_or_upgrade_claims(self):
        out = self.archive(); packet = store.resolve(self.root, out['evidence_record_id'])['packet']
        for mutate in [lambda p: p['observation'].update(deleted_records=[]),
                       lambda p: p.update(design_use='authorized'),
                       lambda p: p['observation'].update(schema_version=True),
                       lambda p: p['source'].update(sha256='0'*64),
                       lambda p: p.update(schema_version=1)]:
            changed = deepcopy(packet); mutate(changed)
            rid = self.forged(changed, out['plan_record_id'])
            with self.assertRaises(ValueError): store.resolve(self.root, rid)
        for options in [dict(license='other'), dict(status='validated')]:
            rid = self.forged(packet, out['plan_record_id'], **options)
            with self.assertRaises(ValueError): store.resolve(self.root, rid)

    def test_supersession_history_and_implementation_policy(self):
        out = self.archive(); rid = out['evidence_record_id']
        self.add(b'next revision', 'test://native', supersedes=[self.source])
        with self.assertRaisesRegex(ValueError, 'Inactive'): store.resolve(self.root, rid)
        self.assertTrue(store.resolve(self.root, rid, require_active=False)['provenance']['historical_access'])
        node, fingerprints = store.implementation()
        with patch.object(store, 'implementation', return_value=(node, dict(fingerprints, changed='0'*64))):
            with self.assertRaisesRegex(ValueError, 'fingerprint'):
                store.resolve(self.root, rid, require_active=False)

    def test_evaluation_ancestors_and_dependencies_are_refused_without_writes(self):
        evaluation = self.add(b'labels', 'test://labels', kind='retrieval-qrels')
        for options in [dict(derived_from=evaluation), dict(metadata={'dependency_record_ids': [evaluation]})]:
            source = self.add(deleted_source(), 'test://excluded/' + str(options), **options)
            before = len(kb.read_records(self.root))
            with self.assertRaisesRegex(ValueError, 'evaluation-excluded'):
                self.archive(dict(self.plan, source_record_id=source))
            self.assertEqual(len(kb.read_records(self.root)), before)

    def test_observed_report_timeout_and_partial_write_do_not_claim_success(self):
        out = self.archive(); observation = store.resolve(self.root, out['evidence_record_id'])['packet']['observation']
        observation['deleted_records'] = []
        report = self.folder / 'report.json'; report.write_bytes(eb.encode(observation))
        before = len(kb.read_records(self.root))
        with self.assertRaisesRegex(ValueError, 'differs'): self.archive(observed_report=report)
        with patch.object(store.subprocess, 'run', side_effect=subprocess.TimeoutExpired(['node'], 45)):
            with self.assertRaises(subprocess.TimeoutExpired): self.archive()
        self.assertEqual(len(kb.read_records(self.root)), before)
        with kb.store_lock(self.root, timeout=.1): pass
        # Use a fresh source/plan: this must cover first-write interruption,
        # rather than failure injected after a previously successful archive.
        fresh_source = self.add(deleted_source(), 'test://fresh-first-archive')
        fresh_plan = dict(self.plan, source_record_id=fresh_source)
        before_partial = len(kb.read_records(self.root))
        original = kb._add; calls = []
        def fail(*args, **kwargs):
            calls.append(1)
            if len(calls) == 2: raise OSError('injected write failure')
            return original(*args, **kwargs)
        with patch.object(kb, '_add', side_effect=fail), self.assertRaises(v1.PartialArchiveError) as error:
            self.archive(fresh_plan)
        self.assertEqual(len(kb.read_records(self.root)), before_partial + 1)
        self.assertEqual(len(error.exception.completed_record_ids), 1)
        parent_id = error.exception.completed_record_ids[0]
        parent = eb.load_record(self.root, parent_id)[0]
        self.assertEqual(parent['derived_from'], fresh_source)
        self.assertEqual(parent['metadata'], {'role': store.PLAN_ROLE})
        recovered = self.archive(fresh_plan)
        self.assertEqual(recovered['plan_record_id'], parent_id)
        self.assertEqual(len(kb.read_records(self.root)), before_partial + 2)
        self.assertEqual(store.resolve(self.root, recovered['evidence_record_id'])['provenance']['source_record_id'], fresh_source)

    def test_dual_store_consumer_restore_cli_and_deleted_pad_not_resurrected(self):
        out = self.archive(); source_root = self.folder / 'source'
        sid, _, _ = create_case(source_root, self.folder)
        args = (source_root, sid, self.root, out['evidence_record_id'], 'c')
        result = routed.build(*args, selected_adapter='explicit-pin-table-v1')
        self.assertEqual(result['schema_version'], 2)
        self.assertEqual(result['counts']['unknown'], 3)
        self.assertFalse(result['library_binding']['footprint']['pads'])
        self.assertIn('missing-or-ambiguous-pad-number', result['rows'][0]['shortages'])
        self.assertEqual(result['design_use'], 'not-authorized')
        before = {str(r): {p.name: p.read_bytes() for p in (r/'records').glob('*.json')} for r in (source_root,self.root)}
        for r in (source_root, self.root):
            eb.backup(r, self.folder/(r.name+'.zip'))
            eb.restore(self.folder/(r.name+'.zip'), self.folder/(r.name+'-restored'))
        restored = routed.build(self.folder/'source-restored', sid, self.folder/'store-restored',
            out['evidence_record_id'], 'c', selected_adapter='explicit-pin-table-v1')
        self.assertEqual(restored, result)
        cli = subprocess.run([sys.executable, str(Path(routed.__file__)), '--source-root', str(source_root),
            '--structure', sid, '--library-root', str(self.root), '--library-record', out['evidence_record_id'],
            '--component', 'c', '--adapter', 'explicit-pin-table-v1'], capture_output=True)
        self.assertEqual(cli.returncode, 0, cli.stdout)
        self.assertEqual(json.loads(cli.stdout), result)
        for r in (source_root,self.root):
            self.assertEqual(before[str(r)], {p.name:p.read_bytes() for p in (r/'records').glob('*.json')})
        node, fingerprints = store.implementation()
        with patch.object(store, 'implementation', return_value=(node, dict(fingerprints, changed='0'*64))):
            with self.assertRaisesRegex(ValueError, 'fingerprint'):
                routed.build(*args, selected_adapter='explicit-pin-table-v1')


if __name__ == '__main__': unittest.main()
