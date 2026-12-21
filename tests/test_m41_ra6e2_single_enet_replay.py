"""Synthetic sealed-control cases. Real ENET receipts are checked separately."""
from copy import deepcopy
from pathlib import Path
import unittest
from unittest.mock import patch

import test_m41_ra6e2_second_pair_replay as fixture_module
from scripts import m41_ra6e2_single_enet_replay as replay

q = replay.q


class SingleEnetReplayTest(unittest.TestCase):
    def fixture(self, operation, *, pcb2_title=None, pcb2_extra_file=False, pcb2_revision=None):
        fixture = fixture_module.SecondPairReplayTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        side, doc, kind, relative, board, title, document_title = replay.CONTROLS[operation]
        root = fixture.root
        launch = q.parse(q.read(root / 'launch.json'))
        pre = q.parse(q.read(root / 'preflight-inventory.json'))
        post = q.parse(q.read(root / 'postflight-inventory.json'))
        first = 7 if side == 'schematic' else 9
        active, sealed = fixture.events[first:first + 2]
        window = fixture.events[5]
        del window['schematic_document_uuid'], window['pcb_document_uuid']
        window.update(side=side, document_uuid=doc, board_uuid=board)
        project = launch['project_uuid']
        # Host says tabId is opaque. All three observations must agree.
        tab = 'opaque-sdk-tab' if side == 'schematic' else f'{doc}@{project}'
        identity = dict(project_uuid=project, document_uuid=doc, document_type=kind, tab_id=tab)
        active['active'] = dict(uuid=doc, project=project, type=kind, tab=tab)
        sealed.update(active_before=identity, active_after=deepcopy(identity))
        sealed['event']['document_uuid'] = doc
        if side == 'schematic':
            profile = fixture.manifest['profile']
            profile['boards'][board] = dict(uuid=board, title=title)
            col = replay.SCHEMATIC1_COLLECTION
            profile['schematics'][col] = dict(uuid=col, name='Schematic1', board=board)
            profile['sheets'][doc] = dict(uuid=doc, title='P1', schematic_uuid=col)
        elif operation == replay.PCB2:
            profile = fixture.manifest['profile']
            profile['boards'][board] = dict(uuid=board, title=title)
            profile['pcbs'][doc] = dict(uuid=doc, title=pcb2_title or document_title, board=board)
        if operation in (replay.SCHEMATIC1, replay.PCB2):
            native = operation == replay.PCB2
            manifest_name = replay.PCB2_MANIFEST if native else replay.pair.MANIFEST
            source = Path(launch['source_root'])
            for directory in (source, root / 'input' / 'project'):
                if native:
                    (directory / replay.pair.MANIFEST).unlink()
                for i in range((6 if pcb2_extra_file else 7) if native else 1):
                    (directory / 'aux' / str(i)).unlink()
                fixture.write(directory / relative, relative.encode())
                fixture.write(directory / manifest_name, fixture.manifest)
            rows = q.snapshot(source)
            manifest_sha = q.digest((source / manifest_name).read_bytes())
            if native:
                revision = pcb2_revision or manifest_sha
                acquisition = dict(revision=revision,
                                   revision_kind='local-native-import-snapshot-manifest-not-upstream',
                                   native_archive_sha256=q.digest(b'synthetic native archive'), files=rows)
                revision_patch = patch.object(replay, 'PCB2_REVISION', revision)
                revision_patch.start()
                fixture.addCleanup(revision_patch.stop)
            else:
                acquisition = q.parse(q.read(fixture.receipt))
                acquisition['files'] = [dict(row, git_blob='0' * 40) for row in rows]
            fixture.write(fixture.receipt, acquisition)
            pin = q.digest(fixture.receipt.read_bytes())
            pin_patch = (patch.object(replay, 'PCB2_RECEIPT', pin) if native else
                         patch.object(replay.pair, 'ACQUISITION_SHA', pin))
            pin_patch.start()
            fixture.addCleanup(pin_patch.stop)
            launch.update(inventory_receipt_sha256=pin, source_manifest_relative=manifest_name)
            pre.update(inventory_receipt_sha256=pin, original=rows, copy=rows)
            post.update(original_inventory=rows, copy_inventory=rows)
            window.update(manifest_name=manifest_name, manifest_sha256=manifest_sha)
        fixture.events = fixture.events[:7] + [active, sealed, dict(
            step='single-capture-returned', run_id=launch['run_id'], host_session_id=fixture.supervisor['host_session_id'],
            side=side, document_uuid=doc, **dict.fromkeys(replay.pair.GATES, False))] + fixture.events[-4:]
        (root / 'downloads' / ('pcb.enet' if side == 'schematic' else 'schematic.enet')).unlink()
        launch['operation'] = fixture.supervisor['operation'] = operation
        fixture.write(root / 'launch.json', launch)
        fixture.write(root / 'preflight-inventory.json', pre)
        fixture.write(root / 'postflight-inventory.json', post)
        fixture.seal_log()
        return fixture

    def test_accepts_each_control_without_claiming_pair_or_authority(self):
        for operation, values in replay.CONTROLS.items():
            with self.subTest(operation=operation):
                fixture = self.fixture(operation)
                result = replay.verify(fixture.root, fixture.receipt, operation)
                self.assertEqual(result['document_uuid'], values[1])
                self.assertEqual(result['export']['name'], values[0] + '.enet')
                self.assertEqual(result['export']['endpoints'], 2)
                self.assertEqual(result['observed_event_count'], 14)
                self.assertEqual(result['frozen_files'], 15 if operation == replay.PCB2 else 21)
                self.assertTrue(all(result[gate] is False for gate in replay.pair.GATES))
                self.assertEqual(result['drc'], 'not-run')

    def test_pcb2_wrong_manifest_title_rejected(self):
        fixture = self.fixture(replay.PCB2, pcb2_title='PCB3')
        with self.assertRaisesRegex(ValueError, 'Wrong manifest PCB binding'):
            replay.verify(fixture.root, fixture.receipt, replay.PCB2)

    def test_pcb2_rehashed_inventory_with_extra_file_rejected(self):
        fixture = self.fixture(replay.PCB2, pcb2_extra_file=True)
        with self.assertRaisesRegex(ValueError, 'Incomplete pinned acquisition inventory'):
            replay.verify(fixture.root, fixture.receipt, replay.PCB2)

    def test_pcb2_rehashed_receipt_with_wrong_manifest_revision_rejected(self):
        fixture = self.fixture(replay.PCB2, pcb2_revision='0' * 64)
        with self.assertRaisesRegex(ValueError, 'Native manifest revision mismatch'):
            replay.verify(fixture.root, fixture.receipt, replay.PCB2)

    def test_pcb2_wrong_active_document_rejected(self):
        fixture = self.fixture(replay.PCB2)
        fixture.events[7]['active']['uuid'] = replay.PCB3
        fixture.seal_log()
        with self.assertRaisesRegex(ValueError, 'Wrong active document'):
            replay.verify(fixture.root, fixture.receipt, replay.PCB2)

    def test_pcb2_wrong_active_project_rejected(self):
        fixture = self.fixture(replay.PCB2)
        fixture.events[7]['active']['project'] = 'f' * 64
        fixture.seal_log()
        with self.assertRaisesRegex(ValueError, 'Wrong active document'):
            replay.verify(fixture.root, fixture.receipt, replay.PCB2)

    def test_other_control_cannot_reuse_receipt(self):
        fixture = self.fixture(replay.PCB3)
        with self.assertRaisesRegex(ValueError, 'invalid launch binding'):
            replay.verify(fixture.root, fixture.receipt, replay.SCHEMATIC1)

    def test_different_after_tab_rejected_even_with_rehashed_log(self):
        fixture = self.fixture(replay.PCB3)
        fixture.events[8]['active_after']['tab_id'] = 'switched'
        fixture.seal_log()
        with self.assertRaisesRegex(ValueError, 'Export tab or invocation binding mismatch'):
            replay.verify(fixture.root, fixture.receipt, replay.PCB3)

    def test_extra_counterpart_and_changed_file_rejected(self):
        fixture = self.fixture(replay.PCB3)
        extra = fixture.root / 'downloads' / 'schematic.enet'
        fixture.write(extra, b'extra')
        with self.assertRaisesRegex(ValueError, 'only the selected sealed ENET'):
            replay.verify(fixture.root, fixture.receipt, replay.PCB3)
        extra.unlink()
        pcb = fixture.root / 'downloads' / 'pcb.enet'
        pcb.write_bytes(pcb.read_bytes().replace(b'net-2', b'net-x'))
        with self.assertRaisesRegex(ValueError, 'Single ENET export seal mismatch'):
            replay.verify(fixture.root, fixture.receipt, replay.PCB3)

    def test_nonzero_exit_rejected_even_with_existing_export(self):
        fixture = self.fixture(replay.PCB3)
        process = fixture.root / 'process-observation.json'
        fixture.write(process, dict(q.parse(q.read(process)), exit_code=134))
        fixture.seal_log()
        with self.assertRaisesRegex(ValueError, 'clean exit'):
            replay.verify(fixture.root, fixture.receipt, replay.PCB3)

    def test_falsey_completion_value_does_not_match_false(self):
        fixture = self.fixture(replay.SCHEMATIC1)
        fixture.events[9]['engineering_verified'] = 0
        fixture.seal_log()
        with self.assertRaisesRegex(ValueError, 'event scope or authority'):
            replay.verify(fixture.root, fixture.receipt, replay.SCHEMATIC1)
