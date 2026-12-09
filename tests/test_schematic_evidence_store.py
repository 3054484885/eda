from __future__ import annotations
import copy
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import kb
import enet_module_store as enet
import schematic_evidence_store as store
from verify_jlceda_enet import normalize_source, ROOT


class FinishInput:
    def __init__(self, callback):
        self.callback = callback

    def readline(self, limit):
        return self.callback()[:limit]


class SchematicEvidenceTests(unittest.TestCase):
    def setUp(self):
        runtime = ROOT / '.runtime'
        runtime.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=runtime)
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.root = self.folder / 'store'
        self.output = self.folder / 'GeneratedSchematic'
        self.native_bytes = b'\xef\xbb\xbf{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"page","client":"client"}|'
        self.native_id = self.add(self.native_bytes, 'source://native')
        components = {cid: dict(props={'Unique ID': cid, 'Designator': 'U'+str(i), 'Value': 'P'+str(i)},
                               pinInfoMap={'1': dict(name='VCC', number='1', net='VDD', props={})})
                      for i, cid in enumerate(['a', 'b'], 1)}
        source = dict(version='2.0.0', components=components, designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
        self.report = self.folder / 'report.json'
        self.report.write_bytes(eb.encode(normalize_source('\ufeff' + json.dumps(source) + '\r\n')))
        self.ids = enet.import_candidate(self.root, self.report, ['a', 'b'], 'source://enet', 'test-license')
        self.request = dict(schema_version=1, kind='jlceda-evidence-schematic-request', license_policy='require-declared',
                            plan=dict(schema_version=1, kind='jlceda-evidence-native-enet-source', native_record_id=self.native_id,
                            candidate_record_id=self.ids['candidate_record_id'], drawing={},
                            enet_components=[dict(source_component=cid, target_component=cid, designator_property='Designator', value_property='Value') for cid in ['a', 'b']],
                            native_components=[dict(page_uuid='page', native_component='n'+cid, target_component=cid) for cid in ['a', 'b']]))

    def add(self, content, uri, *, license='test-license', parent=None, kind='pipeline-run', metadata=None, supersedes=None):
        path = self.folder / 'input.bin'
        path.write_bytes(content)
        return kb.add(self.root, path, uri, license=license, derived_from=parent, kind=kind, metadata=metadata, supersedes=supersedes)

    def resolve(self, request=None):
        return store.resolve_request(self.root, eb.encode(self.request if request is None else request))

    def finish(self, ready, *, extra=False):
        for name in store.FIXED_FILES:
            path = self.output / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(('synthetic-test-only:' + name).encode())
        if extra:
            (self.output / 'extra.txt').write_bytes(b'bad')
        return dict(schema_version=1, kind='jlceda-evidence-schematic-finish', lease_id=ready['lease_id'],
                    receipt={'state': 'candidate', 'host_verification': 'not-run'},
                    files=[dict(path=name, sha256=kb.file_digest(self.output/name), byte_length=(self.output/name).stat().st_size) for name in store.FIXED_FILES])

    def worker(self, mutate=lambda message: None, *, extra=False, timeout=1):
        stdout = io.BytesIO()

        def response():
            ready = json.loads(stdout.getvalue().splitlines()[0])
            finish = self.finish(ready, extra=extra)
            mutate(finish)
            return eb.encode(finish) + b'\n'
        result = store.run_worker(self.root, eb.encode(self.request), self.output, FinishInput(response), stdout, timeout=timeout)
        return result, stdout

    def test_resolves_exact_source_bytes_hashes_and_complete_dependency_descriptors(self):
        ready = self.resolve()
        self.assertEqual(ready['plan']['native_source_text'].encode(), self.native_bytes)
        self.assertEqual(ready['plan']['native_source_sha256'], kb.digest(self.native_bytes))
        self.assertEqual(ready['plan']['enet']['source_sha256'], eb.load_record(self.root, self.ids['source_record_id'])[0]['sha256'])
        self.assertEqual(set(ready['provenance']['dependency_record_ids']), {self.native_id, *(self.ids[k] for k in ['source_record_id', 'report_record_id', 'candidate_record_id'])})
        self.assertEqual(ready['provenance']['cross_source_project_identity'], 'not-authenticated')
        self.assertEqual(ready['provenance']['license_assessment'], 'declarations-only-not-legal-approval')

    def test_no_candidate_selection_expansion_omission_or_duplicates(self):
        for ids in [['a'], ['a', 'b', 'c'], ['a', 'a']]:
            request = copy.deepcopy(self.request)
            request['plan']['enet_components'] = [dict(source_component=i, target_component=i, designator_property='Designator', value_property='Value') for i in ids]
            with self.assertRaisesRegex(ValueError, 'selection'):
                self.resolve(request)

    def test_superseded_direct_and_ancestor_rejected(self):
        self.add(b'new native', 'source://native', supersedes=[self.native_id])
        with self.assertRaisesRegex(ValueError, 'Inactive|superseded'):
            self.resolve()
        ancestor = self.add(b'parent', 'source://parent')
        child = self.add(self.native_bytes, 'source://child', parent=ancestor)
        request = copy.deepcopy(self.request)
        request['plan']['native_record_id'] = child
        self.add(b'new parent', 'source://parent', supersedes=[ancestor])
        with self.assertRaisesRegex(ValueError, 'Inactive|superseded'):
            self.resolve(request)

    def test_evaluation_ancestor_and_explicit_dependency_never_consumed(self):
        evaluation = self.add(b'eval', 'source://eval', kind='evaluation-report')
        for native in [self.add(self.native_bytes, 'source://eval-child', parent=evaluation),
                       self.add(self.native_bytes, 'source://hidden-eval', metadata={'dependency_record_ids': [evaluation]})]:
            request = copy.deepcopy(self.request)
            request['plan']['native_record_id'] = native
            with self.assertRaisesRegex(ValueError, 'evaluation'):
                self.resolve(request)

    def test_unknown_license_requires_explicit_policy_preserves_ancestor_declaration(self):
        ancestor = self.add(b'parent', 'source://unknown-parent', license='unknown')
        child = self.add(self.native_bytes, 'source://known-child', parent=ancestor)
        request = copy.deepcopy(self.request)
        request['plan']['native_record_id'] = child
        with self.assertRaisesRegex(ValueError, 'license'):
            self.resolve(request)
        request['license_policy'] = 'allow-unknown'
        ready = self.resolve(request)
        self.assertEqual(next(d for d in ready['provenance']['dependencies'] if d['record_id'] == ancestor)['license'], 'unknown')

    def test_composition_requires_only_evidence_sources_and_rejects_inline_bypass(self):
        request = copy.deepcopy(self.request)
        source = request['plan']
        request['plan'] = dict(schema_version=1, kind='jlceda-schematic-composition-plan', namespace='test', title='test', unit='0.01inch', y_axis='up',
                               modules=[dict(instance_id='one', source=source, translation=[0, 0], designators=[dict(component='a', designator='U1')])], joins=[])
        ready = self.resolve(request)
        self.assertEqual(ready['plan']['modules'][0]['source']['kind'], 'jlceda-native-enet-schematic-plan')
        self.assertEqual(ready['provenance']['sources'][0]['instance_id'], 'one')
        request['plan']['modules'][0]['source'] = ready['plan']['modules'][0]['source']
        with self.assertRaises(Exception):
            self.resolve(request)

    def test_tampered_object_utf8_and_size_budgets_reject(self):
        for content in [b'\xff', b'x' * (store.MAX_NATIVE + 1), b'x' * (store.MAX_PLAN + 1)]:
            native = self.add(content, 'source://' + kb.digest(content))
            request = copy.deepcopy(self.request)
            request['plan']['native_record_id'] = native
            with self.assertRaises(Exception):
                self.resolve(request)
        _, path = eb.load_record(self.root, self.native_id)
        path.write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError, 'integrity'):
            self.resolve()

    def test_request_schema_budget_duplicate_keys_and_lone_surrogate(self):
        for raw in [b'x' * (store.MAX_REQUEST + 1), b'{"x":1,"x":2}', b'{"x":"\\ud800"}', b'[' * 65 + b']' * 65, b'\xff']:
            with self.assertRaises(Exception):
                store.resolve_request(self.root, raw)
        request = copy.deepcopy(self.request)
        request['plan']['native_source_text'] = 'must-not-bypass'
        with self.assertRaises(Exception):
            self.resolve(request)

    def test_worker_commits_actual_fixed_files_and_replays_after_restore(self):
        committed, stdout = self.worker()
        self.assertEqual(len(stdout.getvalue().splitlines()), 2)
        self.assertEqual(len(committed['artifact_record_ids']), 3)
        replay = store.replay_consumption(self.root, committed['consumption_record_id'])
        chain = store.replay_receipt(self.root, committed['receipt_record_id'])
        self.assertEqual(chain['state'], 'replayed-archive-chain')
        self.assertEqual(replay['state'], 'replayed-candidate')
        self.assertEqual(replay['host_verification'], 'not-run')
        for name, rid in zip(store.FIXED_FILES, committed['artifact_record_ids']):
            record, path = eb.load_record(self.root, rid)
            self.assertEqual(path.read_bytes(), (self.output / name).read_bytes())
            self.assertEqual(record['license'], store.COMPOSITE_LICENSE)
        eb.backup(self.root, self.folder / 'backup.zip')
        eb.restore(self.folder / 'backup.zip', self.folder / 'restored')
        self.assertEqual(replay, store.replay_consumption(self.folder / 'restored', committed['consumption_record_id']))
        self.assertEqual(chain, store.replay_receipt(self.folder / 'restored', committed['receipt_record_id']))

    def clone_record(self, record_id, *, content=None, metadata=None):
        record, source = eb.load_record(self.root, record_id)
        path = self.folder / record['filename']
        path.write_bytes(source.read_bytes() if content is None else content)
        return kb.add(self.root, path, record['source_uri'], license=record['license'], kind=record['kind'],
                      derived_from=record['derived_from'], metadata=record['metadata'] if metadata is None else metadata)

    def test_receipt_replay_rejects_forged_metadata_and_generator_receipt(self):
        committed, _ = self.worker()
        rid = committed['receipt_record_id']
        record, path = eb.load_record(self.root, rid)
        for metadata in [dict(record['metadata'], role='other'), dict(record['metadata'], dependency_record_ids=[])]:
            forged = self.clone_record(rid, metadata=metadata)
            with self.assertRaisesRegex(ValueError, 'archive identity'):
                store.replay_receipt(self.root, forged)
        receipt = json.loads(path.read_bytes())
        receipt['generator_receipt']['state'] = 'forged'
        forged = self.clone_record(rid, content=eb.encode(receipt))
        with self.assertRaisesRegex(ValueError, 'receipt hash'):
            store.replay_receipt(self.root, forged)

    def test_receipt_replay_rejects_relinked_artifact_wrong_bytes(self):
        committed, _ = self.worker()
        old = committed['artifact_record_ids'][0]
        forged_artifact = self.clone_record(old, content=b'forged bytes with valid immutable hash')
        rid = committed['receipt_record_id']
        record, path = eb.load_record(self.root, rid)
        receipt = json.loads(path.read_bytes())
        receipt['artifact_record_ids'][0] = forged_artifact
        metadata = copy.deepcopy(record['metadata'])
        metadata['dependency_record_ids'] = sorted(forged_artifact if d == old else d for d in metadata['dependency_record_ids'])
        forged = self.clone_record(rid, content=eb.encode(receipt), metadata=metadata)
        with self.assertRaisesRegex(ValueError, 'artifact hash/length'):
            store.replay_receipt(self.root, forged)

    def test_schema_error_is_bounded_and_does_not_echo_source_or_receipt(self):
        secret = 'PRIVATE_SOURCE_MARKER' * 20000
        request = copy.deepcopy(self.request)
        request['unexpected_source'] = secret
        with self.assertRaises(ValueError) as failure:
            self.resolve(request)
        self.assertLess(len(str(failure.exception)), 800)
        self.assertNotIn('PRIVATE_SOURCE_MARKER', str(failure.exception))
        with self.assertRaises(ValueError) as failure:
            store._validate(dict(schema_version=1, kind='jlceda-evidence-schematic-receipt', generator_receipt={'data': secret}),
                            'jlceda-evidence-schematic-receipt')
        self.assertLess(len(str(failure.exception)), 800)
        self.assertNotIn('PRIVATE_SOURCE_MARKER', str(failure.exception))

    def test_nested_boolean_versions_are_rejected(self):
        request = copy.deepcopy(self.request)
        request['plan']['schema_version'] = True
        with self.assertRaises(ValueError):
            self.resolve(request)
        request = copy.deepcopy(self.request)
        request['plan'] = dict(schema_version=True, kind='jlceda-schematic-composition-plan', namespace='test', title='test',
                               unit='0.01inch', y_axis='up', modules=[dict(instance_id='one', source=request['plan'],
                               translation=[0, 0], designators=[])], joins=[])
        with self.assertRaises(ValueError):
            self.resolve(request)

    def test_lease_hash_length_and_path_forgery_rejected_no_commit(self):
        mutations = [lambda f: f.update(lease_id='0'*32), lambda f: f['files'][0].update(sha256='0'*64),
                     lambda f: f['files'][0].update(byte_length=0), lambda f: f['files'][0].update(path='../elsewhere')]
        for i, mutate in enumerate(mutations):
            with self.subTest(i=i):
                output = self.folder / ('case'+str(i)) / 'GeneratedSchematic'
                output.parent.mkdir()
                old = self.output
                self.output = output
                count = len(kb.read_records(self.root))
                try:
                    with self.assertRaises(Exception):
                        self.worker(mutate)
                    self.assertEqual(len(kb.read_records(self.root)), count)
                    self.assertTrue(output.exists())
                finally:
                    self.output = old

    def test_extra_output_and_symlinks_rejected(self):
        with self.assertRaisesRegex(ValueError, 'Unexpected'):
            self.worker(extra=True)
        try:
            (self.folder/'link').symlink_to(self.folder, target_is_directory=True)
        except OSError:
            return
        with self.assertRaisesRegex(ValueError, 'Symlink'):
            store._output_path(self.folder/'link'/'GeneratedSchematic')

    def test_eof_timeout_and_reader_error_release_lock_without_commit(self):
        stdout = io.BytesIO()
        before = len(kb.read_records(self.root))
        with self.assertRaisesRegex(ValueError, 'EOF'):
            store.run_worker(self.root, eb.encode(self.request), self.output, io.BytesIO(), stdout, timeout=1)
        release = threading.Event()
        try:
            with self.assertRaises(TimeoutError):
                store.run_worker(self.root, eb.encode(self.request), self.output, FinishInput(lambda: release.wait(1) or b''), io.BytesIO(), timeout=.01)
        finally:
            release.set()
        def broken():
            raise OSError('injected reader failure')
        with self.assertRaisesRegex(OSError, 'reader failure'):
            store.run_worker(self.root, eb.encode(self.request), self.output, FinishInput(broken), io.BytesIO(), timeout=1)
        with self.assertRaisesRegex(ValueError, 'byte budget'):
            store._read_finish(io.BytesIO(b' ' * store.MAX_FINISH + b'\n'), 1)
        with kb.store_lock(self.root, timeout=.1):
            self.assertEqual(len(kb.read_records(self.root)), before)
        self.assertFalse(self.output.exists())

    def test_partial_archive_retains_completed_records_and_original_output(self):
        original, calls = kb._add, []
        def failing(*args, **kwargs):
            calls.append(args[1].name)
            if len(calls) == 2:
                raise OSError('injected archive failure')
            return original(*args, **kwargs)
        before = len(kb.read_records(self.root))
        with patch.object(kb, '_add', side_effect=failing):
            with self.assertRaises(store.PartialArchiveError) as failure:
                self.worker()
        self.assertEqual(len(failure.exception.completed_record_ids), 1)
        self.assertEqual(len(kb.read_records(self.root)), before + 1)
        self.assertTrue((self.output/store.FIXED_FILES[0]).exists())

    def test_replay_history_only_relaxes_active_not_evaluation(self):
        committed, _ = self.worker()
        rid = committed['consumption_record_id']
        self.add(b'new native', 'source://native', supersedes=[self.native_id])
        with self.assertRaisesRegex(ValueError, 'Inactive'):
            store.replay_consumption(self.root, rid)
        self.assertTrue(store.replay_consumption(self.root, rid, require_active=False)['historical_access'])
        with self.assertRaises(ValueError):
            store.replay_consumption(self.root, rid, require_active='false')

    def test_no_mutation_inside_verification_scope_or_nonfixed_output(self):
        with eb.verification_scope(self.root):
            with self.assertRaisesRegex(ValueError, 'mutation'):
                store.run_worker(self.root, eb.encode(self.request), self.output, io.BytesIO(), io.BytesIO())
        with self.assertRaisesRegex(ValueError, 'Fixed'):
            store.run_worker(self.root, eb.encode(self.request), self.folder/'anything', io.BytesIO(), io.BytesIO())


if __name__ == '__main__':
    unittest.main()
