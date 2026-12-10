from __future__ import annotations

from copy import deepcopy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import kb
import library_page_store as store


def native_source():
    rows = []
    def row(kind, payload, identifier=None):
        outer = dict(type=kind)
        if identifier is not None:
            outer.update(id=identifier, ticket=1)
        rows.append(json.dumps(outer) + '||' + json.dumps(payload, ensure_ascii=False) + '|\n')
    def head(kind, uuid):
        row('DOCHEAD', dict(docType=kind, uuid=uuid, client='test'))
    head('DEVICE', 'dev')
    row('META', dict(attributes={'Symbol': 'sym', 'Footprint': 'fp', 'Manufacturer Part': 'EXACT-电源'}), 'META')
    head('FOOTPRINT', 'fp')
    row('PAD', dict(num='01'), 'pad')
    head('SYMBOL', 'sym')
    row('META', dict(docType=2), 'META')
    row('PART', {}, 'part')
    row('PIN', dict(partId='part'), 'pin')
    row('ATTR', dict(parentId='pin', key='Pin Number', value='01'), 'n')
    head('SCH_PAGE', 'page')
    row('COMPONENT', dict(partId='part'), 'c')
    for key, value in [('Device', 'dev'), ('Symbol', 'sym'), ('Manufacturer Part', None)]:
        row('ATTR', dict(parentId='c', key=key, value=value), key)
    return ''.join(rows).encode('utf-8')


class LibraryPlanTests(unittest.TestCase):
    def test_schema_and_strict_json_do_not_accept_ambiguous_or_extra_input(self):
        plan = dict(schema_version=1, kind='jlceda-library-page-archive-plan', source_record_id='a'*64,
                    page_uuid='page', scalar_context=None)
        store.validate_plan(plan)
        for changes in [dict(schema_version=True), dict(scalar_context='verified'), dict(page_uuid=''),
                        dict(command='calc'), dict(page_uuid='p\0q')]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                store.validate_plan(dict(plan, **changes))
        for raw in [b'{"a":1,"a":2}', b'{"x":NaN}', b'"\\ud800"', b'['*97+b'0'+b']'*97]:
            with self.subTest(raw=raw), self.assertRaises((ValueError, UnicodeError)):
                store.parse_json(raw, 65536)
        with self.assertRaisesRegex(ValueError, 'byte budget'):
            store.parse_json(b'[[0]]', 3)


@unittest.skipUnless(sys.platform == 'win32', 'Fixed Professional file CLI requires D-drive Windows paths')
class LibraryPageStoreTests(unittest.TestCase):
    def setUp(self):
        runtime = store.ROOT / '.runtime'
        runtime.mkdir(exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=runtime)
        self.addCleanup(self.temporary.cleanup)
        self.folder = Path(self.temporary.name)
        self.root = self.folder / 'store'
        self.source = self.add(native_source(), 'source://native')
        self.plan = dict(schema_version=1, kind='jlceda-library-page-archive-plan', source_record_id=self.source,
                         page_uuid='page', scalar_context='flat-base-local-library-assumption-v1')
        self.plan_path = self.folder / 'plan.json'

    def add(self, raw, uri, *, parent=None, metadata=None, kind='pipeline-run', license='test-license',
            supersedes=None, status='unverified'):
        path = self.folder / 'input.bin'
        path.write_bytes(raw)
        return kb.add(self.root, path, uri, kind=kind, license=license, derived_from=parent,
                      metadata=metadata, supersedes=supersedes, status=status)

    def archive(self, plan=None, observed=None):
        self.plan_path.write_bytes(eb.encode(self.plan if plan is None else plan))
        return store.archive(self.root, self.plan_path, observed_report=observed)

    def forged(self, packet, plan_id, *, license='test-license', status='unverified'):
        return self.add(eb.encode(packet), 'forged://' + eb.identity(packet) + '/' + license + status,
                        parent=plan_id, metadata={'role': 'jlceda-library-page-evidence-v1'}, license=license, status=status)

    def test_archive_idempotent_replay_query_license_and_index_exclusion(self):
        result = self.archive()
        rid = result['evidence_record_id']
        self.assertEqual(self.archive(), result)
        self.assertEqual(len(kb.read_records(self.root)), 3)
        resolved = store.resolve(self.root, rid)
        packet = resolved['packet']
        self.assertEqual(packet['assessment'], 'candidate-unverified')
        self.assertEqual(packet['observation']['counts']['components'], 1)
        self.assertEqual(packet['source']['license'], 'test-license')
        binding = store.query(self.root, rid, 'c')['binding']
        self.assertEqual(binding['number_comparison']['pairs'][0]['number'], '01')
        self.assertEqual(binding['scalar_prediction']['fields'][0]['predicted_value'], 'EXACT-电源')
        self.assertEqual(binding['scalar_prediction']['context_verification'], 'not-established')
        with self.assertRaisesRegex(ValueError, 'not found'):
            store.query(self.root, rid, 'missing')
        for record in kb.read_records(self.root):
            self.assertEqual(record['status'], 'unverified')
        eb.build_index(self.root)
        self.assertFalse(eb.evaluation_snapshot(self.root)['units'])
        self.assertTrue(eb.doctor(self.root)['ok'])

    def test_full_observed_report_must_match_before_any_authority_write(self):
        rid = self.archive()['evidence_record_id']
        observation = store.resolve(self.root, rid)['packet']['observation']
        supplied = self.folder / 'observed.json'
        supplied.write_bytes(eb.encode(observation))
        self.assertEqual(self.archive(observed=supplied)['evidence_record_id'], rid)
        for mutate in [lambda p: p['counts'].update(components=0), lambda p: p.update(design_use='authorized'),
                       lambda p: p['bindings'][0]['component'].update(id='forged')]:
            before = len(kb.read_records(self.root))
            altered = deepcopy(observation)
            mutate(altered)
            supplied.write_bytes(eb.encode(altered))
            with self.assertRaisesRegex(ValueError, 'differs'):
                self.archive(observed=supplied)
            self.assertEqual(len(kb.read_records(self.root)), before)

    def test_rehashed_packet_cannot_change_fields_counts_states_or_provenance(self):
        result = self.archive()
        packet = store.resolve(self.root, result['evidence_record_id'])['packet']
        for mutate in [lambda p: p.update(design_use='authorized'), lambda p: p['source'].update(license='fake'),
                       lambda p: p['observation']['counts'].update(components=True),
                       lambda p: p['observation']['bindings'][0]['scalar_prediction']['fields'][0].update(predicted_value='WRONG'),
                       lambda p: p['observation']['bindings'][0]['component']['locator'].update(byte_start=0)]:
            altered = deepcopy(packet)
            mutate(altered)
            forged = self.forged(altered, result['plan_record_id'])
            with self.assertRaisesRegex(ValueError, 'differs'):
                store.resolve(self.root, forged)

    def test_source_and_packet_corruption_are_rejected(self):
        result = self.archive()
        record, path = eb.load_record(self.root, self.source)
        path.write_bytes(b'corruption')
        with self.assertRaises(ValueError):
            store.resolve(self.root, result['evidence_record_id'])

    def test_supersession_requires_explicit_history_but_history_cannot_bypass_type_policy(self):
        result = self.archive()
        self.add(b'new source revision', 'source://native', supersedes=[self.source])
        with self.assertRaisesRegex(ValueError, 'Inactive'):
            store.resolve(self.root, result['evidence_record_id'])
        historical = store.resolve(self.root, result['evidence_record_id'], require_active=False)
        self.assertFalse(historical['provenance']['active'])
        self.assertTrue(historical['provenance']['historical_access'])
        with self.assertRaisesRegex(ValueError, 'boolean'):
            store.resolve(self.root, result['evidence_record_id'], require_active='false')
        with self.assertRaisesRegex(ValueError, 'Inactive'):
            self.archive()

    def test_evaluation_ancestry_and_extra_dependencies_never_become_library_evidence(self):
        evaluation = self.add(b'labels', 'evaluation://private', kind='retrieval-qrels')
        for options in [dict(parent=evaluation), dict(metadata={'dependency_record_ids': [evaluation]})]:
            source = self.add(native_source(), 'source://evaluation/' + str(len(kb.read_records(self.root))), **options)
            plan = dict(self.plan, source_record_id=source)
            before = len(kb.read_records(self.root))
            with self.assertRaisesRegex(ValueError, 'evaluation-excluded'):
                self.archive(plan)
            self.assertEqual(len(kb.read_records(self.root)), before)

    def test_license_and_status_cannot_be_upgraded_by_reingesting_valid_bytes(self):
        result = self.archive()
        packet = store.resolve(self.root, result['evidence_record_id'])['packet']
        for options in [dict(license='other-license'), dict(status='validated')]:
            forged = self.forged(packet, result['plan_record_id'], **options)
            with self.assertRaises(ValueError):
                store.resolve(self.root, forged)

    def test_changed_implementation_fails_instead_of_silently_reinterpreting_history(self):
        result = self.archive()
        node, fingerprints = store.implementation()
        with patch.object(store, 'implementation', return_value=(node, dict(fingerprints, changed='a'*64))):
            with self.assertRaisesRegex(ValueError, 'fingerprint changed'):
                store.resolve(self.root, result['evidence_record_id'])

    def test_timeout_and_nonzero_cli_do_not_create_records_and_release_writer_lock(self):
        before = len(kb.read_records(self.root))
        for failure in [subprocess.TimeoutExpired(['node'], 45), OSError('injected spawn error')]:
            with patch.object(store.subprocess, 'run', side_effect=failure), self.assertRaises((OSError, subprocess.SubprocessError)):
                self.archive()
            self.assertEqual(len(kb.read_records(self.root)), before)
            with kb.store_lock(self.root, timeout=.1):
                pass
        with patch.object(store.subprocess, 'run', return_value=subprocess.CompletedProcess([], 1, b'{}', b'failure')):
            with self.assertRaisesRegex(ValueError, 'CLI failed'):
                self.archive()
        self.assertEqual(len(kb.read_records(self.root)), before)

    def test_invalid_page_or_source_is_rejected_without_archive(self):
        before = len(kb.read_records(self.root))
        with self.assertRaisesRegex(ValueError, 'CLI failed'):
            self.archive(dict(self.plan, page_uuid='missing'))
        self.assertEqual(len(kb.read_records(self.root)), before)
        invalid = self.add(b'not native data', 'source://bad')
        with self.assertRaisesRegex(ValueError, 'CLI failed'):
            self.archive(dict(self.plan, source_record_id=invalid))

    def test_partial_write_retains_acknowledged_parent_without_false_success(self):
        original, calls = kb._add, []
        def failing(*args, **kwargs):
            calls.append(args[1].name)
            if len(calls) == 2:
                raise OSError('injected packet write failure')
            return original(*args, **kwargs)
        before = len(kb.read_records(self.root))
        with patch.object(kb, '_add', side_effect=failing), self.assertRaises(store.PartialArchiveError) as failure:
            self.archive()
        self.assertEqual(len(failure.exception.completed_record_ids), 1)
        self.assertEqual(len(kb.read_records(self.root)), before + 1)
        parent = eb.load_record(self.root, failure.exception.completed_record_ids[0])[0]
        self.assertEqual(parent['derived_from'], self.source)

    def test_no_authority_mutation_in_read_scope_and_no_c_drive_temp_creation(self):
        with eb.verification_scope(self.root), self.assertRaisesRegex(ValueError, 'mutation'):
            self.archive()
        with patch.object(store.tempfile, 'tempdir', 'C:/must-not-create'):
            with patch.object(store.tempfile, 'TemporaryDirectory') as create:
                with self.assertRaisesRegex(ValueError, 'D:'):
                    self.archive()
                create.assert_not_called()

    def test_uncached_default_probe_never_runs_and_node_extensions_are_removed(self):
        with patch.object(store.tempfile, 'tempdir', None), \
             patch.object(store.tempfile, '_get_default_tempdir', side_effect=AssertionError('default probe forbidden')) as probe:
            with patch.object(os, 'environ', dict(os.environ, TMPDIR='C:/must-not-probe')):
                with self.assertRaisesRegex(ValueError, 'D:'):
                    self.archive()
            original = store.subprocess.run
            environments = []
            def run(*args, **kwargs):
                environments.append(kwargs['env'])
                return original(*args, **kwargs)
            with patch.object(os, 'environ', dict(os.environ, NODE_OPTIONS='--require C:/must-not-load.js', NODE_PATH='C:/must-not-load')), \
                 patch.object(store.subprocess, 'run', side_effect=run):
                self.archive()
            self.assertTrue(environments)
            self.assertTrue(all(not {'NODE_OPTIONS', 'NODE_PATH'} & {k.upper() for k in e} for e in environments))
            probe.assert_not_called()

    def test_backup_fresh_restore_then_full_replay_and_diagnostic_exclusion(self):
        result = self.archive()
        rid = result['evidence_record_id']
        before = store.resolve(self.root, rid)
        eb.build_index(self.root)
        backup = self.folder / 'backup.zip'
        eb.backup(self.root, backup)
        restored = self.folder / 'restored'
        eb.restore(backup, restored)
        self.assertEqual(store.resolve(restored, rid), before)
        eb.build_index(restored)
        self.assertFalse(eb.evaluation_snapshot(restored)['units'])
        self.assertTrue(eb.doctor(restored)['ok'])


if __name__ == '__main__':
    unittest.main()
