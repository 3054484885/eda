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

    def write_live_receipts(self):
        for root in (self.a, self.b):
            launch = json.loads((root / 'launch.json').read_bytes())
            process_path = root / 'process-observation.json'
            process = json.loads(process_path.read_bytes())
            log = (root / 'visible-readback.jsonl').read_bytes()
            events = []
            run = launch['run_id']
            if root == self.a:
                manifest = self.frozen / 'Example.eprj3'
                for i, (step, fields) in enumerate((
                    ('chooser-confirmed', dict(path=str(root / 'input/native-source.epro2'),
                                               sha256=replay.digest(self.archive), target_absent=True)),
                    ('create-form-confirmed', dict(directory=str(self.frozen.parent), project=self.name,
                                                   format='eprj3', target_absent=True)),
                    ('native-success-observed', dict(manifest_path=str(manifest), manifest_exists=True, text='success')),
                )):
                    events.append(dict(step=step, observation_id=str(i), run_id=run, pid=launch['pid'], window_handle=9,
                                       process_created_utc=process['process_created_utc'], utc=f'2026-12-20T01:01:0{i}Z', **fields))
            inventory_path = self.receipt if root == self.a else root / 'preflight-inventory.json'
            self.write(root / 'live-supervisor-observation.json', dict(
                schema_version=1, kind='retained-process-ui-observation', operation=launch['operation'], run_id=run,
                pid=launch['pid'], process_created_utc=process['process_created_utc'], host_session_id=f'{run}-session',
                module_sha256=launch['module_sha256'], live_log_sha256=replay.digest(log), host_event_count=len(log.splitlines()),
                ui_events=events, inventory_sha256=replay.digest(inventory_path.read_bytes()),
                process_observation_sha256=replay.digest(process_path.read_bytes()),
                source_revision_verified=False, engineering_verified=False, migration_authorized=False))

    def test_pinned_archive_and_live_supervisor_replay_remain_observations(self):
        self.seal_raw_capture(*self.raw_capture_fixture())
        self.write_live_receipts()
        result = replay.verify(self.a, self.b, require_raw_pads=True, require_live_supervisor=True,
                               expected_archive_sha256=replay.digest(self.archive))
        self.assertTrue(result['archive_pin_matched'])
        self.assertEqual(set(result['live_supervisor_receipts']), {'import', 'cold'})
        self.assertFalse(result['source_revision_verified'])
        with self.assertRaisesRegex(ValueError, 'pinned archive'):
            replay.verify(self.a, self.b, expected_archive_sha256='f' * 64)

    def test_live_supervisor_rejects_wrong_log_or_import_ui(self):
        self.write_live_receipts()
        path = self.a / 'live-supervisor-observation.json'
        original = json.loads(path.read_bytes())
        for patch in (
            lambda row: row.update(live_log_sha256='f' * 64),
            lambda row: row.update(source_revision_verified=True),
            lambda row: row['ui_events'][0].update(sha256='f' * 64),
            lambda row: row['ui_events'][2].update(window_handle=8),
            lambda row: row['ui_events'][2].update(utc='2026-12-20T01:00:59Z'),
        ):
            current = deepcopy(original)
            patch(current)
            self.write(path, current)
            with self.assertRaisesRegex(ValueError, 'live supervisor receipt'):
                replay.verify(self.a, self.b, require_live_supervisor=True)

    def raw_capture_fixture(self):
        log = self.b / 'visible-readback.jsonl'
        events = [json.loads(line) for line in log.read_text().splitlines()]
        seal, observed = events[10:12]
        active = seal['active_after']
        parts = []
        for ref, pins in (('R1', ('2', '1')), ('LED1', ('1', '2'))):
            parts.append(dict(designator=ref, component_primitive_id=f'component-{ref}', pads=[
                dict(primitive_id=f'primitive-{ref}-{pin}', pad_number=pin, net=f'net-{pin}',
                     x=int(pin), y=1.5, layer=1) for pin in pins]))
        rows = [dict(ref=part['designator'], pin=row['pad_number'], **row)
                for part in parts for row in sorted(part['pads'], key=lambda row: row['pad_number'])]
        # Raw inventories may contain additional pads and missing SDK labels.
        parts[0]['pads'].append(dict(primitive_id='mechanical', pad_number=None, net=None, x=0, y=0, layer=12))
        response = dict(project_uuid=active['project_uuid'], pcb_uuid=active['document_uuid'], tab_id=active['tab_id'],
                        engineering_verified=False, components=parts)
        pads = observed['pads']
        pads.update(rows=rows, led1_999999='not-reported-in-inventory')
        capture = dict(schema_version=1, kind='active-pcb-pad-observation', run_id=observed['run_id'],
                       host_session_id=observed['host_session_id'], pcb_enet_export_id=seal['event']['export_id'],
                       active_before=active, active_after=deepcopy(active), before_invocation_id=seal['after_invocation_id'],
                       after_invocation_id='final-pad-probe', responses=[
                           dict(invocation_id=pads[key], response_json=json.dumps(response, indent=indent))
                           for key, indent in (('first_invocation_id', None), ('second_invocation_id', 2))])
        return events, capture

    def seal_raw_capture(self, events, capture):
        path = self.b / 'downloads' / replay.PAD_CAPTURE_NAME
        self.write(path, capture)
        raw = path.read_bytes()
        events[11]['capture'] = dict(name=path.name, byte_length=len(raw), sha256=replay.digest(raw))
        self.write_log(self.b, events)
        return path

    def test_replays_two_raw_observations_and_scopes_authority(self):
        self.seal_raw_capture(*self.raw_capture_fixture())
        result = replay.verify(self.a, self.b, require_raw_pads=True)
        self.assertEqual(result['state'], 'observed-lineage-consistent')
        self.assertEqual(result['pad_evidence'], 'raw-pad-observation-replayed')
        self.assertEqual(result['scoped_pad_rows'], 4)
        self.assertTrue(all(result[key] is False for key in ('source_revision_verified', 'engineering_verified', 'migration_authorized')))

    def test_legacy_is_explicit_and_never_used_for_a_malformed_declaration(self):
        self.assertEqual(replay.verify(self.a, self.b)['pad_evidence'], 'producer-reported-repeat-summary')
        with self.assertRaisesRegex(ValueError, 'capture required'):
            replay.verify(self.a, self.b, require_raw_pads=True)
        events, _ = self.raw_capture_fixture()
        events[11]['capture'] = None
        self.write_log(self.b, events)
        with self.assertRaisesRegex(ValueError, 'invalid raw PCB pad capture declaration'):
            replay.verify(self.a, self.b)

    def test_rejects_missing_or_tampered_capture(self):
        path = self.seal_raw_capture(*self.raw_capture_fixture())
        self.write(path, path.read_bytes().replace(b'final-pad-probe', b'other-pad-probe'))
        with self.assertRaisesRegex(ValueError, 'capture integrity mismatch'):
            replay.verify(self.a, self.b, require_raw_pads=True)
        path.unlink()
        with self.assertRaises(FileNotFoundError):
            replay.verify(self.a, self.b)

    def test_rejects_resealed_cross_context_or_invocation_reuse(self):
        fixture = self.raw_capture_fixture()
        for mutate, message in (
            (lambda e, c: c.update(run_id='other'), 'capture binding mismatch'),
            (lambda e, c: c.update(host_session_id='other'), 'capture binding mismatch'),
            (lambda e, c: c.update(pcb_enet_export_id='schematic-export'), 'capture binding mismatch'),
            (lambda e, c: c.update(before_invocation_id='schematic-after'), 'capture binding mismatch'),
            (lambda e, c: c['active_after'].update(tab_id='foreign'), 'capture binding mismatch'),
            (lambda e, c: c['responses'].reverse(), 'invalid raw PCB pad invocation'),
            (lambda e, c: c.update(after_invocation_id='first-pad'), 'reused or missing invocation'),
            (lambda e, c: e[11]['pads']['rows'][0].update(net='different'), 'summary mismatch'),
            (lambda e, c: e[11]['pads'].update(led1_999999='absent'), 'summary mismatch'),
        ):
            with self.subTest(message=message):
                events, capture = deepcopy(fixture)
                mutate(events, capture)
                self.seal_raw_capture(events, capture)
                with self.assertRaisesRegex(ValueError, message):
                    replay.verify(self.a, self.b, require_raw_pads=True)

    def test_rejects_resealed_response_disagreements_and_invalid_properties(self):
        fixture = self.raw_capture_fixture()
        for mutate, message in (
            (lambda r: r.update(pcb_uuid='wrong'), 'response scope'),
            (lambda r: r.update(engineering_verified=0), 'response scope'),
            (lambda r: r['components'][0]['pads'][0].update(net='different'), 'responses differ'),
            (lambda r: r['components'][0]['pads'][0].update(x=True), 'invalid or duplicate raw PCB pad'),
            (lambda r: r['components'][0]['pads'][0].update(x=10**400), 'invalid or duplicate raw PCB pad'),
            (lambda r: r['components'][0]['pads'][0].update(layer=3), 'invalid or duplicate raw PCB pad'),
            (lambda r: r['components'][0]['pads'].pop(0), 'selected raw PCB pad missing'),
            (lambda r: r['components'][1]['pads'].append(dict(primitive_id='unknown', pad_number=None, net=None,
                                                             x=0, y=0, layer=1)), 'raw LED1 pad control inconclusive'),
        ):
            with self.subTest(message=message):
                events, capture = deepcopy(fixture)
                response = capture['responses'][1]
                parsed = json.loads(response['response_json'])
                mutate(parsed)
                response['response_json'] = json.dumps(parsed)
                self.seal_raw_capture(events, capture)
                with self.assertRaisesRegex(ValueError, message):
                    replay.verify(self.a, self.b, require_raw_pads=True)

    def test_rejects_resealed_duplicate_nested_members_and_overflow_exponent(self):
        fixture = self.raw_capture_fixture()
        for old, new, message in (
            ('"x": 2', '"x": 2, "x": 2', 'duplicate JSON member: x'),
            ('"x": 2', '"x": 1e999', 'invalid or duplicate raw PCB pad'),
        ):
            with self.subTest(message=message):
                events, capture = deepcopy(fixture)
                response = capture['responses'][0]
                self.assertIn(old, response['response_json'])
                response['response_json'] = response['response_json'].replace(old, new, 1)
                self.seal_raw_capture(events, capture)
                with self.assertRaisesRegex(ValueError, message):
                    replay.verify(self.a, self.b, require_raw_pads=True)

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
