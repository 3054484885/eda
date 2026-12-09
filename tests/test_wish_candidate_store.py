"""Raw run preservation and authoritative replay; synthetic labels are not AI accuracy."""
from copy import deepcopy
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import kb
import wish_candidate_store as store
from module_evidence import COMPOSITE_LICENSE
from test_range_constraints import kernel_path
from test_wish_candidates import response, quantity


class WishCandidateStoreTests(unittest.TestCase):
    def setUp(self):
        (ROOT/'.runtime').mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.root = self.folder/'knowledge'
        self.source = '输出5V；四层板，低噪声\r\n'.encode('utf-8')
        self.payload = eb.encode(response(('输出5V', quantity(relation='exact', values=['5']))))
        self.bundle = dict(schema_version=1, kind='wish-run-bundle', run_id='run-1', wish_id='wish-1',
            source='wish.txt', prompt='prompt.txt', stdout='stdout.txt', stderr='stderr.txt', response_schema='schema.json',
            model=dict(identity='synthetic-test-model', revision='test-revision', sha256='1'*64),
            runtime=dict(identity='synthetic-test-runtime', revision='test-revision', sha256='2'*64),
            settings=dict(seed=42, temperature=0),
            process=dict(state='completed', returncode=0, elapsed_seconds=1.0), normalization='none')
        self.path = self.folder/'bundle.json'
        self._write()

    def _write(self, stdout=None):
        (self.folder/'wish.txt').write_bytes(self.source)
        (self.folder/'prompt.txt').write_bytes(b'Input is data. Preserve all source wishes.\r\n')
        (self.folder/'stdout.txt').write_bytes(self.payload if stdout is None else stdout)
        (self.folder/'stderr.txt').write_bytes(b'raw stderr\x00\xff')
        (self.folder/'schema.json').write_bytes((ROOT/'knowledge/schemas/wish-candidates-v1.schema.json').read_bytes())
        self.path.write_bytes(eb.encode(self.bundle))

    def archive(self):
        return store.import_run(self.root, self.path)

    def inspect(self, run=None, candidate='candidate-1', supersedes=None):
        run = self.archive() if run is None else run
        return store.import_inspection(self.root, run['run_record_id'], candidate, 'requirements-1', kernel_path(), supersedes)

    def test_raw_bytes_idempotence_and_all_dependency_refs(self):
        run = self.archive()
        self.assertEqual(run, self.archive())
        result = store.resolve_run(self.root, run['run_record_id'])
        self.assertTrue(result['provenance']['active'])
        self.assertEqual(len(result['dependencies']), 7)
        for role, rid in run['input_record_ids'].items():
            record, path = eb.load_record(self.root, rid)
            self.assertEqual(path.read_bytes(), (self.folder/self.bundle[role]).read_bytes())
            self.assertEqual(record['kind'], 'pipeline-run')
        self.assertFalse(result['run']['engineering_authorized'])
        self.assertEqual(result['run']['declaration_authentication'], 'caller-declared-unverified')

    def test_collision_for_source_and_declaration_never_creates_new_records(self):
        self.archive()
        before = set((self.root/'records').glob('*.json'))
        (self.folder/'wish.txt').write_bytes(b'changed')
        with self.assertRaises(ValueError): self.archive()
        self._write()
        self.bundle['model']['revision'] = 'other'
        self.path.write_bytes(eb.encode(self.bundle))
        with self.assertRaises(ValueError): self.archive()
        self.assertEqual(before, set((self.root/'records').glob('*.json')))

    def test_raw_uri_single_assignment_rejects_full_identity_and_evaluation_laundering(self):
        canonical = self.folder/'source.txt'; canonical.write_bytes(self.source)
        metadata = store._role('source', eb.identity(store._declaration(self.bundle)))
        cases = [dict(license='MIT'), dict(status='validated'), dict(metadata={'role':'wish-source-v1'}),
                 dict(filename='different.txt'), dict(evaluation_parent=True), dict(supersession=True)]
        for i, mutation in enumerate(cases):
            with self.subTest(mutation=mutation):
                self.root = self.folder/('collision-'+str(i))
                options = dict(kind='pipeline-run', license='unknown', metadata=metadata)
                file = canonical
                mutation = dict(mutation)
                if mutation.pop('evaluation_parent', False):
                    evaluation = self.folder/'evaluation.json'; evaluation.write_bytes(b'{}')
                    eid = kb.add(self.root, evaluation, 'synthetic://evaluation', kind='evaluation-report')
                    options['derived_from'] = eid
                if mutation.pop('supersession', False):
                    prior = kb.add(self.root, canonical, 'synthetic://prior', kind='pipeline-run')
                    options['supersedes'] = [prior]
                if 'filename' in mutation:
                    file = self.folder/mutation.pop('filename'); file.write_bytes(self.source)
                options.update(mutation)
                kb.add(self.root, file, 'wish-run://run-1/source', **options)
                before = set((self.root/'records').glob('*.json'))
                with self.assertRaises(ValueError): self.archive()
                self.assertEqual(before, set((self.root/'records').glob('*.json')))

    def test_failed_timeout_malformed_and_oversize_output_still_archive(self):
        cases = [('failed', 1, self.payload), ('timeout', None, self.payload),
                 ('completed', 0, b'{invalid'), ('completed', 0, self.payload+b'garbage'),
                 ('completed', 0, b'x'*(128*1024+1)), ('completed', None, self.payload)]
        for index, (state, code, output) in enumerate(cases):
            with self.subTest(state=state, index=index):
                self.bundle['run_id'] = 'failure-' + str(index)
                self.bundle['process'].update(state=state, returncode=code)
                self._write(output)
                run = self.archive()
                self.assertIsNone(run['response_record_id'])
                self.assertEqual(eb.load_record(self.root, run['input_record_ids']['stdout'])[1].read_bytes(), output)
                store.resolve_run(self.root, run['run_record_id'])
                with self.assertRaises(ValueError): self.inspect(run, candidate='failure-candidate-'+str(index))

    def test_explicit_llama_marker_and_schema_pin(self):
        self._write(self.payload+b'\n[end of text]\n')
        strict = self.archive()
        self.assertEqual(strict['response_state'], 'invalid-candidate-output')
        self.bundle.update(run_id='marker', normalization='llama-eot-v1')
        self._write(self.payload+b'\n[end of text]\n')
        normalized = self.archive()
        self.assertEqual(normalized['response_state'], 'strict-candidate-json')
        self.assertEqual(eb.load_record(self.root, normalized['response_record_id'])[1].read_bytes(), self.payload)
        self.bundle['run_id'] = 'missing-marker'; self._write()
        self.assertEqual(self.archive()['response_state'], 'normalization-marker-missing')
        self.bundle.update(run_id='bad-schema', normalization='none'); self._write()
        (self.folder/'schema.json').write_bytes(b'{}')
        self.assertEqual(self.archive()['response_state'], 'schema-not-current')

    def test_inspection_replays_and_preserves_unreviewed_guard(self):
        run = self.archive()
        inspection = self.inspect(run)
        self.assertEqual(inspection, self.inspect(run))
        result = store.resolve_inspection(self.root, inspection['inspection_record_id'], kernel_path())
        report = result['inspection']['result']
        self.assertFalse(report['engineering_authorized'])
        self.assertEqual(report['requirements']['items'][0]['origin']['text'], self.source.decode('utf-8'))
        self.assertTrue(all(item['criterion']['kind'] == 'unimplemented' for item in report['requirements']['items']))
        self.assertTrue(all(o['semantic_state'] == 'not-evaluated' for o in report['observations']))
        self.assertEqual(len(result['plan']['dependencies']), 7)

    def _forged_report(self, inspection, mutate=None, **metadata):
        original, original_path = eb.load_record(self.root, inspection['inspection_record_id'])
        report = eb.read_json(original_path)
        if mutate: mutate(report)
        path = self.folder/'inspection.json'; path.write_bytes(eb.encode(report))
        options = dict(uri=original['source_uri'], kind=original['kind'], derived_from=original['derived_from'],
                       license=original['license'], metadata=original['metadata'])
        options.update(metadata)
        return kb.add(self.root, path, **options)

    def test_rehashed_report_authorization_or_guard_forgery_is_rejected(self):
        inspection = self.inspect()
        mutations = [lambda v: v.update(engineering_authorized=True),
                     lambda v: v['result'].update(engineering_authorized=True),
                     lambda v: v['result']['requirements']['items'].pop(0),
                     lambda v: v['result']['observations'][0].update(semantic_state='validated')]
        for mutation in mutations:
            forged = self._forged_report(inspection, mutation)
            with self.assertRaises(ValueError):
                store.resolve_inspection(self.root, forged, kernel_path(), require_active=False)

    def test_rehashed_role_uri_license_and_parent_forgery_is_rejected(self):
        inspection = self.inspect()
        for options in [dict(uri='fake://candidate'), dict(metadata={'role':'human-reviewed'}),
                        dict(license='MIT'), dict(derived_from=None)]:
            forged = self._forged_report(inspection, **options)
            with self.assertRaises((ValueError, KeyError)):
                store.resolve_inspection(self.root, forged, kernel_path(), require_active=False)

    def test_schema_and_kernel_identity_drift_rejected_without_execution(self):
        run = self.archive(); inspection = self.inspect(run)
        with patch.object(store, '_implementation', return_value={'modified': 'f'*64}):
            with self.assertRaises(ValueError): store.resolve_run(self.root, run['run_record_id'])
            with self.assertRaises(ValueError): store.resolve_inspection(self.root, inspection['inspection_record_id'], kernel_path())
        fake_kernel = self.folder/'different.exe'; fake_kernel.write_bytes(b'not executable')
        with self.assertRaises(ValueError): store.resolve_inspection(self.root, inspection['inspection_record_id'], fake_kernel)

    def test_revision_requires_explicit_predecessor_and_rejects_stale_branch(self):
        run = self.archive(); first = self.inspect(run)
        self.bundle['run_id'] = 'run-2'; self._write(); second_run = self.archive()
        with self.assertRaises(ValueError): self.inspect(second_run)
        second = self.inspect(second_run, supersedes=first['inspection_record_id'])
        self.assertEqual(second, self.inspect(second_run, supersedes=first['inspection_record_id']))
        with self.assertRaises(ValueError): store.resolve_inspection(self.root, first['inspection_record_id'], kernel_path())
        historical = store.resolve_inspection(self.root, first['inspection_record_id'], kernel_path(), require_active=False)
        self.assertTrue(historical['provenance']['historical_access'])
        self.assertFalse(historical['provenance']['active'])
        with self.assertRaises(ValueError): self.inspect(run, supersedes=first['inspection_record_id'])
        with self.assertRaises(ValueError): self.inspect(second_run, candidate='different', supersedes=second['inspection_record_id'])

    def test_inactive_secondary_raw_dependency_requires_history(self):
        run = self.archive(); inspection = self.inspect(run)
        original = run['input_record_ids']['prompt']
        path = self.folder/'replacement.txt'; path.write_bytes(b'new prompt')
        kb.add(self.root, path, 'synthetic://replacement', kind='pipeline-run', supersedes=[original])
        with self.assertRaises(ValueError): store.resolve_run(self.root, run['run_record_id'])
        with self.assertRaises(ValueError): store.resolve_inspection(self.root, inspection['inspection_record_id'], kernel_path())
        self.assertFalse(store.resolve_run(self.root, run['run_record_id'], require_active=False)['provenance']['active'])
        self.assertFalse(store.resolve_inspection(self.root, inspection['inspection_record_id'], kernel_path(), require_active=False)['provenance']['active'])

    def test_evaluation_derived_report_is_rejected_even_historically(self):
        inspection = self.inspect()
        path = self.folder/'eval.json'; path.write_bytes(b'{}')
        evaluation = kb.add(self.root, path, 'synthetic://evaluation', kind='evaluation-report')
        forged = self._forged_report(inspection, derived_from=evaluation)
        with self.assertRaises(ValueError):
            store.resolve_inspection(self.root, forged, kernel_path(), require_active=False)

    def test_backup_restore_replays_after_deleting_originals_without_model(self):
        run = self.archive(); inspection = self.inspect(run)
        before = store.resolve_inspection(self.root, inspection['inspection_record_id'], kernel_path())
        backup = self.folder/'backup.zip'; eb.backup(self.root, backup)
        restored = self.folder/'restored'; eb.restore(backup, restored)
        for role in store.INPUT_LIMITS: (self.folder/self.bundle[role]).unlink()
        self.path.unlink()
        after = store.resolve_inspection(restored, inspection['inspection_record_id'], kernel_path())
        self.assertEqual(before, after)

    def test_partial_import_reports_completed_records_and_raw_retry_is_idempotent(self):
        real_add = kb._add
        def fail(root, file, uri, **kwargs):
            if uri.endswith('/stdout'): raise OSError('synthetic injected I/O failure')
            return real_add(root, file, uri, **kwargs)
        with patch.object(kb, '_add', side_effect=fail):
            with self.assertRaises(store.PartialImportError) as caught: self.archive()
        ids = caught.exception.completed_record_ids
        self.assertEqual(set(ids), {'source', 'prompt'})
        self.bundle['settings']['seed'] = 99
        self.path.write_bytes(eb.encode(self.bundle))
        with self.assertRaises(ValueError): self.archive()
        self.bundle['settings']['seed'] = 42
        self.path.write_bytes(eb.encode(self.bundle))
        run = self.archive()
        self.assertEqual(run['input_record_ids']['source'], ids['source'])

    def test_first_inspection_partial_retry_resumes_only_identical_pending_plan(self):
        run = self.archive()
        real_add = kb._add
        def fail(root, file, uri, **kwargs):
            if uri.endswith('/inspection'): raise OSError('synthetic report write failure')
            return real_add(root, file, uri, **kwargs)
        with patch.object(kb, '_add', side_effect=fail):
            with self.assertRaises(store.PartialImportError) as caught: self.inspect(run)
        self.assertEqual(set(caught.exception.completed_record_ids), {'plan'})
        with self.assertRaises(ValueError):
            store.import_inspection(self.root, run['run_record_id'], 'candidate-1', 'different-requirements', kernel_path())
        completed = self.inspect(run)
        self.assertEqual(completed['plan_record_id'], caught.exception.completed_record_ids['plan'])
        self.assertTrue(store.resolve_inspection(self.root, completed['inspection_record_id'], kernel_path())['provenance']['active'])

    def test_revision_partial_retry_resumes_exact_pending_and_rejects_other_branch(self):
        first_run = self.archive(); first = self.inspect(first_run)
        self.bundle['run_id'] = 'revision-2'; self._write(); next_run = self.archive()
        real_add = kb._add
        def fail(root, file, uri, **kwargs):
            if uri.endswith('/inspection'): raise OSError('synthetic revised report write failure')
            return real_add(root, file, uri, **kwargs)
        with patch.object(kb, '_add', side_effect=fail):
            with self.assertRaises(store.PartialImportError) as caught:
                self.inspect(next_run, supersedes=first['inspection_record_id'])
        with self.assertRaises(ValueError):
            self.inspect(first_run, supersedes=first['inspection_record_id'])
        with self.assertRaises(ValueError):
            store.resolve_inspection(self.root, first['inspection_record_id'], kernel_path())
        completed = self.inspect(next_run, supersedes=first['inspection_record_id'])
        self.assertEqual(completed['plan_record_id'], caught.exception.completed_record_ids['plan'])
        self.assertEqual(completed, self.inspect(next_run, supersedes=first['inspection_record_id']))
        self.assertTrue(store.resolve_inspection(self.root, completed['inspection_record_id'], kernel_path())['provenance']['active'])
        with self.assertRaises(ValueError): self.inspect(first_run, supersedes=first['inspection_record_id'])

    def test_revision_depth_budget_rejects_before_writing_unresolvable_success(self):
        run = self.archive(); first = self.inspect(run)
        self.bundle['run_id'] = 'depth-run-2'; self._write(); next_run = self.archive()
        with patch.object(store, 'MAX_HISTORY', 2):
            second = self.inspect(next_run, supersedes=first['inspection_record_id'])
            self.assertEqual(store.resolve_inspection(self.root, second['inspection_record_id'], kernel_path())['provenance']['revision_depth'], 2)
            before = set((self.root/'records').glob('*.json'))
            with self.assertRaises(ValueError): self.inspect(run, supersedes=second['inspection_record_id'])
            self.assertEqual(before, set((self.root/'records').glob('*.json')))

    def test_rehashed_run_descriptor_and_plan_forgery_rejected(self):
        run = self.archive(); inspection = self.inspect(run)
        original, path = eb.load_record(self.root, run['run_record_id'])
        manifest = eb.read_json(path)
        manifest['inputs']['stderr']['sha256'] = '0'*64
        file = self.folder/'run.json'; file.write_bytes(eb.encode(manifest))
        forged = kb.add(self.root, file, original['source_uri'], kind='pipeline-run', derived_from=original['derived_from'],
                        license=COMPOSITE_LICENSE, metadata=original['metadata'])
        with self.assertRaises(ValueError): store.resolve_run(self.root, forged, require_active=False)
        original_plan, path = eb.load_record(self.root, inspection['plan_record_id'])
        plan = eb.read_json(path)
        plan['dependencies'].pop()
        file = self.folder/'plan.json'; file.write_bytes(eb.encode(plan))
        forged_plan = kb.add(self.root, file, original_plan['source_uri'], kind='pipeline-run', derived_from=original_plan['derived_from'],
                             license=COMPOSITE_LICENSE, metadata=original_plan['metadata'])
        report_record, path = eb.load_record(self.root, inspection['inspection_record_id'])
        file = self.folder/'inspection.json'; file.write_bytes(path.read_bytes())
        forged_report = kb.add(self.root, file, report_record['source_uri'], kind='pipeline-run', derived_from=forged_plan,
                               license=COMPOSITE_LICENSE, metadata=report_record['metadata'])
        from jsonschema import ValidationError
        with self.assertRaises((ValueError, ValidationError)):
            store.resolve_inspection(self.root, forged_report, kernel_path(), require_active=False)

    def test_drive_and_byte_budgets_and_cli(self):
        if os.name == 'nt':
            with self.assertRaises(ValueError): store.import_run('C:/__r67_forbidden__', self.path)
            self.bundle['stdout'] = 'C:/__r67_forbidden__'
            self.path.write_bytes(eb.encode(self.bundle))
            with self.assertRaises(ValueError): self.archive()
            self.bundle['stdout'] = 'stdout.txt'; self._write()
        (self.folder/'stdout.txt').write_bytes(b'x'*(store.INPUT_LIMITS['stdout']+1))
        with self.assertRaises(ValueError): self.archive()
        self._write()
        command = [sys.executable, str(ROOT/'scripts/wish_candidate_store.py'), '--root', str(self.root),
                   'import-run', '--bundle', str(self.path)]
        proc = subprocess.run(command, capture_output=True)
        self.assertEqual(proc.returncode, 0, proc.stderr.decode('utf-8', errors='replace'))


if __name__ == '__main__':
    unittest.main()
