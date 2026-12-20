from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts import m41_ra6e2_second_pair_replay as replay

q = replay.q


class SecondPairReplayTest(unittest.TestCase):
    @staticmethod
    def write(path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        fixture = Path(tmp.name).resolve()
        self.root, source = fixture / 'run', fixture / 'source'
        isolated = self.root / 'input' / 'project'
        self.receipt = fixture / 'receipt.json'
        project = q.digest(str(isolated).encode())
        self.manifest = dict(format='folder', profile=dict(
            boards={replay.BOARD: dict(uuid=replay.BOARD, title='Board1')},
            schematics={replay.COLLECTION: dict(uuid=replay.COLLECTION, name='Schematic2', board=replay.BOARD)},
            sheets={replay.SCHEMATIC: dict(uuid=replay.SCHEMATIC, title='P1', schematic_uuid=replay.COLLECTION)},
            pcbs={replay.PCB: dict(uuid=replay.PCB, title='PCB3', board=replay.BOARD)}))
        for directory in (source, isolated):
            self.write(directory / replay.MANIFEST, self.manifest)
            for _, _, relative in replay.SIDE_DOCS.values():
                self.write(directory / relative, relative.encode())
            for i in range(18):
                self.write(directory / 'aux' / str(i), str(i).encode())
        rows = q.snapshot(source)
        self.write(self.receipt, dict(revision=replay.REVISION, repository='easyeda/easyeda-viewer',
                                      files=[dict(row, git_blob='0' * 40) for row in rows]))
        pin = q.digest(self.receipt.read_bytes())
        pin_patch = patch.object(replay, 'ACQUISITION_SHA', pin)
        pin_patch.start()
        self.addCleanup(pin_patch.stop)

        common = dict(run_id='fixture', pid=42)
        origin = 'retained-process-handle'
        session = 'fixture-session'
        def ts(minute):
            return f'2026-12-21T03:{minute:02}:00Z'

        def event(step, **fields):
            return dict(step=step, run_id=common['run_id'], host_session_id=session, **fields)

        builds = dict.fromkeys(q.BUILD_KEYS, '0' * 64)
        self.write(self.root / 'launch.json', dict(**common, **builds, operation=replay.OPERATION, run_root=str(self.root),
                   started_utc=ts(1), project_uuid=project, inventory_receipt_sha256=pin, source_root=str(source),
                   source_inventory_path=str(self.receipt), source_manifest_relative=replay.MANIFEST))
        self.write(self.root / 'process-observation.json', dict(**common, exit_code=0, exited=True, residual_pids=[],
                   census_error=None, evidence_origin=origin, process_created_utc=ts(0), observed_utc=ts(2)))
        self.write(self.root / 'preflight-inventory.json', dict(inventory_receipt_sha256=pin, original=rows, copy=rows))
        self.write(self.root / 'postflight-inventory.json', dict(**common, exit_code=0, observed_utc=ts(3), process_absent=True,
                   exit_evidence_origin=origin, original_unchanged=True, copy_unchanged=True,
                   original_difference=[], copy_difference=[], original_inventory=rows, copy_inventory=rows))
        self.events = [event(step) for step in q.PREFIX]
        self.events[5].update(pid=42, window_id=1, renderer_id=1, project_uuid=project, manifest_name=replay.MANIFEST,
                              manifest_sha256=q.digest((source / replay.MANIFEST).read_bytes()),
                              schematic_document_uuid=replay.SCHEMATIC, pcb_document_uuid=replay.PCB)
        for i, (side, (doc, kind, _)) in enumerate(replay.SIDE_DOCS.items(), start=1):
            name = f'{side}.enet'
            enet = {section: {} for section in replay.SECTIONS}
            enet.update(version='2.0.0', projectId=project)
            enet['components'][f'component-{i}'] = dict(props={}, pinInfoMap={
                '1': dict(number='1', name='A', net=f'net-{i}'), '2': dict(number='2', name='B', net='')})
            raw = json.dumps(enet).encode()
            self.write(self.root / 'downloads' / name, raw)
            tab = f'{doc}@{project}'
            identity = dict(project_uuid=project, document_uuid=doc, document_type=kind, tab_id=tab)
            item = dict(name=name, run_id=common['run_id'], host_session_id=session, document_uuid=doc,
                        byte_length=len(raw), sha256=q.digest(raw), file_identity=f'2:{i}', export_id=f'{side}-export')
            self.events.extend((event('active-tab', side=side, active=dict(uuid=doc, project=project, type=kind, tab=tab),
                                      invocation_id=f'{side}-before'),
                                event('export-sealed', side=side, event=item, active_before=identity,
                                      active_after=deepcopy(identity), before_invocation_id=f'{side}-before',
                                      after_invocation_id=f'{side}-after')))
        self.events.append(event('same-session-captures-returned', engineering_verified=False, source_revision_verified=False))
        self.events.extend(event(step) for step in q.SUFFIX)
        self.supervisor = dict(**common, schema_version=1, kind='retained-process-ui-observation', ui_events=[],
                               operation=replay.OPERATION, process_created_utc=ts(0), host_session_id=session,
                               module_sha256=builds['module_sha256'], **dict.fromkeys(replay.GATES, False))
        self.seal_log()

    def seal_log(self):
        raw = ('\n'.join(json.dumps(event) for event in self.events) + '\n').encode()
        self.write(self.root / 'visible-readback.jsonl', raw)
        self.write(self.root / 'live-supervisor-observation.json', dict(
            **self.supervisor, live_log_sha256=q.digest(raw), host_event_count=len(self.events),
            inventory_sha256=q.digest((self.root / 'preflight-inventory.json').read_bytes()),
            process_observation_sha256=q.digest((self.root / 'process-observation.json').read_bytes())))

    def verify(self):
        return replay.verify(self.root, self.receipt)

    def test_replays_two_exports_without_granting_authority(self):
        result = self.verify()
        self.assertEqual(result['state'], 'observed-second-pair-enet-consistent')
        self.assertEqual(result['frozen_files'], 21)
        self.assertEqual(result['observed_event_count'], 16)
        for side, (doc, _, _) in replay.SIDE_DOCS.items():
            export = result['exports'][side]
            self.assertEqual(export['document_uuid'], doc)
            self.assertEqual([export[key] for key in ('components', 'endpoints', 'nets', 'empty_net_endpoints')], [1, 2, 1, 1])
        self.assertEqual(result['pad_observation'], 'not-run')
        self.assertEqual(result['drc'], 'not-run')
        self.assertTrue(all(result[gate] is False for gate in replay.GATES))

    def test_rehashed_wrong_active_tab_rejected(self):
        self.events[7]['active']['tab'] = 'stale'
        self.seal_log()
        with self.assertRaisesRegex(ValueError, 'wrong active document'):
            self.verify()

    def test_reordered_events_rejected(self):
        self.events[7:9] = self.events[7:9][::-1]
        self.seal_log()
        with self.assertRaisesRegex(ValueError, 'unexpected event sequence'):
            self.verify()

    def test_missing_enet_rejected(self):
        (self.root / 'downloads' / 'pcb.enet').unlink()
        with self.assertRaisesRegex(ValueError, 'two sealed ENET'):
            self.verify()

    def test_enet_changed_after_seal_rejected(self):
        path = self.root / 'downloads' / 'pcb.enet'
        path.write_bytes(path.read_bytes().replace(b'net-2', b'net-9'))
        with self.assertRaisesRegex(ValueError, 'export seal mismatch'):
            self.verify()

    def test_changed_acquisition_receipt_rejected(self):
        self.receipt.write_bytes(self.receipt.read_bytes() + b'\n')
        with self.assertRaisesRegex(ValueError, 'Wrong pinned acquisition receipt digest'):
            self.verify()

    def test_incomplete_host_receipt_rejected(self):
        (self.root / 'live-supervisor-observation.json').unlink()
        with self.assertRaises(OSError):
            self.verify()
