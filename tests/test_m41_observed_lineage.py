"""Synthetic on-disk replay cases, independent of private EDA captures."""
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest

from scripts import m41_observed_lineage as replay


class ObservedLineageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.a, self.b = self.root / 'import', self.root / 'cold'
        self.name = 'Example'
        self.project = 'a' * 64
        self.frozen = self.a / 'documents/LCEDA-Pro/projects' / self.name
        self.receipt = self.a / 'native-import-inventory.json'
        for folder in (self.frozen, self.a / 'input/project', self.b / 'input/project'):
            for path in ('Example.eprj3', 'sch/a.esch2', 'pcb/a.epcb2'):
                self.write(folder / path, path.encode())
        self.archive = b'archive'
        self.write(self.a / 'input/native-source.epro2', self.archive)
        self.write(self.receipt, dict(run_id='import', revision=self.name,
                   revision_kind='native-ui-import-after-observed-exit',
                   archive_sha256=replay.digest(self.archive), files=replay.snapshot(self.frozen)))
        self.stage(self.a, 'import', 'native-import-save', 1, 'initial')
        self.stage(self.b, 'cold', 'readback', 2, 'reopened')

    def write(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(value if isinstance(value, bytes) else json.dumps(value).encode())

    def stage(self, root, run, operation, hour, project):
        def ts(minute):
            return f'2026-12-20T{hour:02}:{minute:02}:00Z'

        def event(step, **fields):
            return dict(step=step, run_id=run, host_session_id=f'{run}-session', **fields)

        def active(side, kind, project_id):
            return dict(uuid=side, project=project_id, type=kind, tab=f'{side}@{project_id}')

        receipt_hash = replay.digest(self.receipt.read_bytes())
        launch = dict(run_id=run, run_root=str(root), pid=hour, operation=operation,
                      started_utc=ts(1), project_uuid=project, inventory_receipt_sha256=receipt_hash,
                      **{key: '0' * 64 for key in replay.BUILD_KEYS})
        events = [event(step) for step in replay.PREFIX]
        meta = dict(window_id=1, renderer_id=1)
        rows = replay.snapshot(root / 'input/project')
        events[5].update(pid=hour, manifest_name='Example.eprj3', manifest_sha256=replay.digest(b'Example.eprj3'),
                         project_uuid=project, schematic_document_uuid='schematic', pcb_document_uuid='pcb', **meta)
        if run == 'import':
            archive_hash = replay.digest(self.archive)
            launch.update(import_project_name=self.name, import_archive_sha256=archive_hash, import_archive_bytes=len(self.archive))
            events.extend((event('native-import-intent', archive_sha256=archive_hash, archive_bytes=len(self.archive),
                                 imported_project_uuid=self.project, project_name=self.name),
                           event('native-import-manifest-observed', imported_project_uuid=self.project,
                                 archive_sha256=archive_hash, manifest_sha256='1'*64)))
            for side, kind in (('schematic', 1), ('pcb', 3)):
                current = active(side, kind, self.project)
                tab = dict(state='matched', tab_id=current['tab'])
                response = dict(schema_version=1, kind=f'active-{side}-save', project_uuid=self.project,
                                before=tab, after=tab, sdk_result='true', saved=True, **{f'{side}_uuid':side})
                fields = dict(side=side, project_uuid=self.project, **meta)
                events.extend((event('native-save-selection', invocation_id=f'{side}-select', response=current, **fields),
                               event('native-save-result', invocation_id=f'{side}-save', response=response, **fields)))
        else:
            launch.update(source_root=str(self.frozen), source_inventory_path=str(self.receipt), source_manifest_relative='Example.eprj3')
            for side, kind in (('schematic', 1), ('pcb', 3)):
                filename = f'{side}.enet'
                raw = side.encode()
                self.write(root / 'downloads' / filename, raw)
                current = active(side, kind, project)
                identity = dict(project_uuid=project, document_uuid=side, document_type=kind, tab_id=current['tab'])
                seal = dict(run_id=run, host_session_id=f'{run}-session', document_uuid=side, name=filename,
                            file_identity=side, export_id=f'{side}-export', byte_length=len(raw), sha256=replay.digest(raw))
                events.extend((event('active-tab', side=side, active=current, invocation_id=f'{side}-before'),
                               event('export-sealed', side=side, event=seal, active_before=identity, active_after=identity,
                                     before_invocation_id=f'{side}-before', after_invocation_id=f'{side}-after')))
            events.extend((event('pads-observed', pads=dict(tab_id='pcb@reopened', rows=[dict(ref='R1', pin='1', primitive_id='pad', pad_number='1', net='N', x=1, y=2, layer=1)],
                                                           first_invocation_id='first-pad', second_invocation_id='second-pad')),
                           event('same-session-captures-returned', engineering_verified=False, source_revision_verified=False)))
        events.extend(event(step) for step in replay.SUFFIX)
        self.write(root / 'launch.json', launch)
        self.write(root / 'process-observation.json', dict(run_id=run, pid=hour, exit_code=0, exited=True, residual_pids=[],
                   census_error=None, evidence_origin='retained-process-handle', process_created_utc=ts(0), observed_utc=ts(2)))
        self.write(root / 'preflight-inventory.json', dict(inventory_receipt_sha256=receipt_hash, original=rows, copy=rows))
        self.write(root / 'postflight-inventory.json', dict(run_id=run, pid=hour, exit_code=0, observed_utc=ts(3), process_absent=True,
                   exit_evidence_origin='retained-process-handle', original_unchanged=True, copy_unchanged=True,
                   original_difference=[], copy_difference=[], original_inventory=rows, copy_inventory=rows))
        self.write_log(root, events)

    def write_log(self, root, rows):
        self.write(root / 'visible-readback.jsonl', '\n'.join(json.dumps(row) for row in rows).encode())

    def test_observations_do_not_grant_authority(self):
        result = replay.verify(self.a, self.b)
        self.assertEqual(result['state'], 'observed-lineage-consistent')
        self.assertFalse(result['source_revision_verified'])
        self.assertFalse(result['migration_authorized'])

    def test_wrong_sessions_false_save_stale_tab_and_reordered_events(self):
        original = [json.loads(line) for line in (self.a / 'visible-readback.jsonl').read_text().splitlines()]
        for case, mutate, message in (
            ('foreign save', lambda r: r[10].update(host_session_id='other'), 'mixed run or session'),
            ('string true', lambda r: r[10]['response'].update(saved='true'), 'typed save did not succeed'),
            ('stale tab', lambda r: r[10]['response']['after'].update(tab_id='old'), 'typed save did not succeed'),
            ('wrong order', lambda r: r.__setitem__(slice(7, 9), r[7:9][::-1]), 'event sequence'),
        ):
            with self.subTest(case=case):
                rows = deepcopy(original)
                mutate(rows)
                self.write_log(self.a, rows)
                with self.assertRaisesRegex(ValueError, message):
                    replay.verify(self.a, self.b)

    def test_failed_exit_cannot_reuse_successful_export(self):
        path = self.b / 'process-observation.json'
        record = json.loads(path.read_bytes())
        self.write(path, {**record, 'exit_code': 96})
        with self.assertRaisesRegex(ValueError, 'clean exit'):
            replay.verify(self.a, self.b)

    def test_manifest_alone_cannot_replace_full_project(self):
        (self.frozen / 'pcb/a.epcb2').unlink()
        with self.assertRaisesRegex(ValueError, 'substituted frozen project'):
            replay.verify(self.a, self.b)

    def test_substituted_archive_or_netlist_bytes_are_rejected(self):
        staged = self.a / 'input/native-source.epro2'
        self.write(staged, b'ARCHIVE')
        with self.assertRaisesRegex(ValueError, 'archive.*mismatch'):
            replay.verify(self.a, self.b)
        self.write(staged, self.archive)
        self.write(self.b / 'downloads/pcb.enet', b'PCB')
        with self.assertRaisesRegex(ValueError, 'export seal mismatch'):
            replay.verify(self.a, self.b)

    def test_pinned_inventory_cannot_be_substituted(self):
        self.write(self.receipt, self.receipt.read_bytes() + b'\n')
        with self.assertRaisesRegex(ValueError, 'does not pin'):
            replay.verify(self.a, self.b)

    def test_duplicate_json_members_rejected(self):
        with self.assertRaisesRegex(ValueError, 'duplicate JSON member'):
            replay.parse(r'{"run_id":"x","run_\u0069d":"y"}')
