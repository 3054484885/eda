"""Independent IPC and PCB pad observations, not an engineering DRC fixture."""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
from ipc_pad_capture import inspect_ipc_pad_capture


def _ipc(*, comment='sample A', third_x=100, net='N/C', extra=()):
    locations = [('1', 'SIG', 100, 200), ('2', 'GND', 200, 200), ('3', net, third_x, 100), *extra]
    rows = ['C  ' + comment, 'P  UNITS CUST 0']
    for pin, net_token, x, y in locations:
        rows.append(f'327{net_token:<14}   U1    -{pin:<4}       A01X{x:+07d}Y{y:+07d}')
    return ('\n'.join([*rows, '389BOARD_EDGE', '999']) + '\n').encode()


def _capture(a=None, b=None, *, pads=None):
    def digest(raw):
        return dict(bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())
    a, b = (_ipc() if a is None else a), (_ipc(comment='sample B') if b is None else b)
    if pads is None:
        pads = [dict(component_id='c1', primitive_id=f'p{i}', designator='U1', number=str(i), net=net, x=x, y=y)
                for i, (net, x, y) in enumerate([('SIG', 0, 0), ('GND', 10, 0), ('', 0, 10)], 1)]
    pads_json = json.dumps(pads, separators=(',', ':'))
    receipt = {
        'schema_version': 1, 'kind': 'eda-browser-online-context', 'extension_version': '0.21.0',
        'origin_authority': 'unknown', 'revision_authority': 'unknown', 'fresh_readback': 'not-run',
        'design_write': 'not-run', 'project_export': 'not-checked', 'engineering_verified': False,
        'state': 'ipc-pad-candidate', 'reason': None, 'design_wide_coverage': 'unverified',
        'physical_mapping': 'not-run', 'ipc_api': 'PCB_ManufactureData.getIpcD356AFile',
        'context': dict(project_id='cloud', pcb_id='board', tab_id='board@cloud', document_type=3),
        'project_modified_at': None,
        'ipc_before': digest(a), 'ipc_after': digest(b),
        'ipc_byte_state': 'same-bytes' if a == b else 'different-bytes',
        'pad_observation': dict(count=len(pads), position_unit='mil', **digest(pads_json.encode())),
    }
    return dict(kind='eda-browser-ipc-pad-capture', schema_version=1, receipt=receipt, pads_json=pads_json,
                ipc_before=base64.b64encode(a).decode(), ipc_after=base64.b64encode(b).decode())


def _inspect(packet):
    return inspect_ipc_pad_capture(json.dumps(packet).encode())


class IpcPadCaptureTests(unittest.TestCase):
    def test_comment_drift_and_relative_mirror_are_observations(self):
        report = _inspect(_capture())
        self.assertEqual(report['ipc_byte_state'], 'different-bytes')
        self.assertEqual(report['ipc_noncomment_body'], 'same')
        self.assertEqual(report['ipc_coverage']['state'], 'partial')
        self.assertEqual(report['state'], 'candidate-checked')
        self.assertEqual(report['physical_mapping'], 'not-verified')
        self.assertEqual(report['common_revision'], 'unknown')
        self.assertEqual(report['comparison']['equal_named_nets'], 2)
        self.assertEqual(report['comparison']['unresolved_nets'], 1)
        self.assertEqual(report['comparison']['named_net_evidence'], {
            'state': 'partial', 'unresolved_reasons': {'ipc-nc-token': 1, 'pcb-empty': 1},
            'unresolved_samples': [{'pad_row': 3, 'ipc_line': 5, 'reasons': ['ipc-nc-token', 'pcb-empty']}],
        })
        self.assertEqual(report['comparison']['relative_positions']['matching_orientations'], [{'x_sign': 1, 'y_sign': -1}])
        self.assertNotIn('SIG', json.dumps(report))

    def test_new_extension_context_uses_the_same_ipc_contract(self):
        packet = _capture()
        for version in ('0.22.0', '0.23.0'):
            packet['receipt']['extension_version'] = version
            self.assertEqual(_inspect(packet)['state'], 'candidate-checked')
        packet['receipt']['extension_version'] = '0.20.0'
        with self.assertRaisesRegex(ValueError, 'receipt state'):
            _inspect(packet)

    def test_same_keys_and_nets_cannot_hide_moved_test_point(self):
        changed = _ipc(third_x=140)
        report = _inspect(_capture(changed, changed))
        self.assertEqual(report['comparison']['unique_pairs'], 3)
        self.assertIn('position-conflict', report['blockers'])
        self.assertEqual(report['state'], 'blocked')

    def test_net_and_ipc_drift_are_distinct_failures(self):
        wrong = _ipc().replace(b'327SIG ', b'327VCC ')
        report = _inspect(_capture(wrong, wrong))
        self.assertEqual(report['comparison']['net_conflict_samples'], [{'pad_row': 1, 'ipc_line': 3}])
        self.assertIn('conflicting_named_nets', report['blockers'])
        self.assertEqual(report['comparison']['equal_named_nets'], 1)
        self.assertEqual(report['comparison']['unresolved_nets'], 1)
        self.assertEqual(report['comparison']['named_net_evidence']['state'], 'named-conflict')
        report = _inspect(_capture(b=wrong))
        self.assertIn('ipc-noncomment-records-changed', report['blockers'])

    def test_repeat_pads_are_never_collapsed_to_a_unique_candidate(self):
        pads = json.loads(_capture()['pads_json'])
        pads[1]['number'] = '1'
        report = _inspect(_capture(pads=pads))
        self.assertEqual(report['comparison']['duplicate_pcb_keys'], 1)
        self.assertEqual(report['comparison']['unique_pairs'], 1)
        self.assertEqual(report['comparison']['ipc_only_keys'], 1)
        self.assertEqual(report['state'], 'blocked')
        self.assertEqual(report['comparison']['address_samples'], {
            'pcb_only_keys': [], 'ipc_only_keys': [{'ipc_lines': [4], 'occurrences': 1}],
            'duplicate_pcb_keys': [{'pad_rows': [1, 2], 'occurrences': 2}], 'duplicate_ipc_keys': [],
        })

    def test_observation_v1_checks_all_resolved_repeat_pairs(self):
        from ipc_pad_capture import compare_ipc_pads, parse_ipc356
        pads = json.loads(_capture()['pads_json'])
        pads.extend(dict(pads[0], primitive_id=f'p{i}', number='4', x=x, net='SIG')
                    for i, x in ((4, 20), (5, 22)))
        raw = _ipc(extra=(('4', 'SIG', 320, 200), ('4', 'SIG', 300, 200)))
        comparison = compare_ipc_pads(pads, parse_ipc356(raw), observation_v1=True)
        self.assertEqual(comparison['resolved_repeat_pairs'], 2)
        self.assertEqual(comparison['unique_pairs'], 3)
        self.assertEqual(comparison['matched_entity_pairs'], 5)
        self.assertEqual(comparison['conflicting_named_nets'], 0)

    def test_observation_v1_retains_conflicts_beyond_reported_geometry_groups(self):
        from ipc_pad_capture import _comparison_blockers, compare_ipc_pads, parse_ipc356

        pads = json.loads(_capture()['pads_json'])
        extra = []
        for group in range(13):
            number = str(10 + group)
            for offset in (0, 2):
                pads.append(dict(pads[0], primitive_id=f'group-{group}-{offset}', number=number, x=20 + offset))
                net = 'OTHER' if group == 12 and offset == 2 else 'SIG'
                extra.append((number, net, 300 + offset * 10, 200))
        pads.sort(key=lambda row: (row['component_id'].encode('utf-16be'), row['primitive_id'].encode('utf-16be')))
        ipc = parse_ipc356(_ipc(extra=extra))
        comparison = compare_ipc_pads(pads, ipc, observation_v1=True)
        self.assertEqual(comparison['resolved_repeat_pairs'], 26)
        self.assertEqual(len(comparison['repeat_positions']['samples']), 12)
        self.assertEqual(comparison['conflicting_named_nets'], 1)
        self.assertEqual(_comparison_blockers(comparison, ipc), ['conflicting_named_nets'])

        extra[-1] = (*extra[-1][:1], 'N/C', *extra[-1][2:])
        ipc = parse_ipc356(_ipc(extra=extra))
        comparison = compare_ipc_pads(pads, ipc, observation_v1=True)
        self.assertEqual(comparison['unresolved_repeat_nets'], 1)
        self.assertEqual(_comparison_blockers(comparison, ipc), ['unresolved_repeat_nets'])

    def test_repeat_positions_keep_unique_versus_ambiguous_two_by_two_matches(self):
        pads = json.loads(_capture()['pads_json'])
        pads.extend(dict(pads[0], primitive_id=f'p{i}', number='4', x=x)
                    for i, x in ((4, 20), (5, 22)))
        ipc = _ipc(extra=(('4', 'SIG', 320, 200), ('4', 'SIG', 300, 200)))
        report = _inspect(_capture(ipc, ipc, pads=pads))
        self.assertEqual(report['state'], 'blocked')
        self.assertEqual(report['physical_mapping'], 'not-verified')
        self.assertEqual(report['comparison']['unique_pairs'], 3)
        self.assertIn('duplicate_pcb_keys', report['blockers'])
        self.assertIn('duplicate_ipc_keys', report['blockers'])
        self.assertEqual(report['comparison']['repeat_positions'], {
            'state': 'position-candidates', 'groups': 1, 'state_counts': {'unique-position-candidate': 1},
            'samples': [{'state': 'unique-position-candidate', 'pad_rows': [4, 5], 'ipc_lines': [6, 7],
                         'pairs': [{'pad_row': 4, 'ipc_line': 7}, {'pad_row': 5, 'ipc_line': 6}]}],
        })

        pads[-1]['x'] = 20.1
        ipc = _ipc(extra=(('4', 'SIG', 300, 200), ('4', 'SIG', 301, 200)))
        repeat = _inspect(_capture(ipc, ipc, pads=pads))['comparison']['repeat_positions']
        self.assertEqual(repeat['state'], 'incomplete')
        self.assertEqual(repeat['state_counts'], {'ambiguous-position': 1})
        self.assertEqual(repeat['samples'], [
            {'state': 'ambiguous-position', 'pad_rows': [4, 5], 'ipc_lines': [6, 7]},
        ])

    def test_individually_unique_repeat_pairs_require_one_shared_translation(self):
        pads = json.loads(_capture()['pads_json'])
        pads.extend(dict(pads[0], primitive_id=f'p{i}', number=number, x=x)
                    for i, number, x in ((4, '4', 20), (5, '4', 22), (6, '5', 20), (7, '5', 22)))
        # Calibration admits [-1,+1] around the unique-pair X offset. The two
        # duplicate groups can fit only opposite endpoints of that interval.
        ipc = _ipc(extra=(('4', 'SIG', 298, 200), ('4', 'SIG', 318, 200),
                          ('5', 'SIG', 302, 200), ('5', 'SIG', 322, 200)))
        repeat = _inspect(_capture(ipc, ipc, pads=pads))['comparison']['repeat_positions']
        self.assertEqual(repeat['state'], 'shared-translation-conflict')
        self.assertEqual(repeat['state_counts'], {'unique-position-candidate': 2})
        self.assertEqual(repeat['samples'], [
            {'state': 'unique-position-candidate', 'pad_rows': [4, 5], 'ipc_lines': [6, 7]},
            {'state': 'unique-position-candidate', 'pad_rows': [6, 7], 'ipc_lines': [8, 9]},
        ])

    def test_ipc_body_drift_suppresses_repeat_pairing_even_with_valid_calibration(self):
        pads = json.loads(_capture()['pads_json'])
        pads.extend(dict(pads[0], primitive_id=f'p{i}', number='4', x=x)
                    for i, x in ((4, 20), (5, 22)))
        before = _ipc(extra=(('4', 'SIG', 300, 200), ('4', 'SIG', 320, 200)))
        after = before.replace(b'X+000320', b'X+000321')
        self.assertNotEqual(before, after)
        report = _inspect(_capture(before, after, pads=pads))
        self.assertIn('ipc-noncomment-records-changed', report['blockers'])
        self.assertEqual(report['comparison']['relative_positions']['state'], 'relative-position-candidate')
        self.assertEqual(report['comparison']['repeat_positions'], {
            'state': 'ipc-body-changed', 'groups': 1, 'state_counts': {}, 'samples': [],
        })

    def test_one_sided_and_repeat_locations_keep_raw_ordinals(self):
        original = _ipc()
        rows = original.splitlines()
        rows.insert(4, rows[2])
        repeated = b'\n'.join(rows) + b'\n'
        pads = json.loads(_capture()['pads_json'])
        pads[1]['number'] = '22'
        report = _inspect(_capture(repeated, repeated, pads=pads))
        self.assertEqual(report['comparison']['address_samples'], {
            'pcb_only_keys': [{'pad_rows': [2], 'occurrences': 1}],
            'ipc_only_keys': [{'ipc_lines': [4], 'occurrences': 1}],
            'duplicate_pcb_keys': [], 'duplicate_ipc_keys': [{'ipc_lines': [3, 5], 'occurrences': 2}],
        })
        self.assertNotIn('U1', json.dumps(report))

    def test_address_locator_lists_have_a_fixed_limit(self):
        pad = json.loads(_capture()['pads_json'])[0]
        pads = [dict(pad, primitive_id=f'p{i:03d}', number=str(20 + i // 15))
                for i in range(15 * 15)]
        report = _inspect(_capture(pads=pads))
        comparison = report['comparison']
        self.assertEqual(comparison['pcb_only_keys'], 15)
        self.assertEqual(comparison['duplicate_pcb_keys'], 15)
        for field in ('pcb_only_keys', 'duplicate_pcb_keys'):
            locations = comparison['address_samples'][field]
            self.assertEqual(len(locations), 12)
            self.assertEqual(locations[0], {'pad_rows': list(range(1, 13)), 'occurrences': 15})
        self.assertEqual(comparison['named_net_evidence'], {
            'state': 'no-unique-pairs', 'unresolved_reasons': {}, 'unresolved_samples': [],
        })

    def test_alias_table_availability_is_visible_without_renaming_nets(self):
        aliased = _ipc().replace(b'P  UNITS CUST 0\n', b'P  UNITS CUST 0\nP  NNAME1 GND\n')
        report = _inspect(_capture(aliased, aliased))
        self.assertTrue(report['ipc_net_aliases_declared'])
        self.assertEqual(report['comparison']['unresolved_nets'], 3)
        self.assertEqual(report['comparison']['equal_named_nets'], 0)
        self.assertNotIn('GND', json.dumps(report))

    def test_named_net_evidence_counts_overlapping_reasons_without_blocking_position_candidate(self):
        pads = json.loads(_capture()['pads_json'])
        pads[0]['net'], pads[1]['net'] = None, 'N/C'
        data = (_ipc().replace(b'P  UNITS CUST 0\n', b'P  UNITS CUST 0\nP  NNAME1 GND\n')
                .replace(b'327SIG', b'327   ').replace(b'327GND', b'327N/C'))
        report = _inspect(_capture(data, data, pads=pads))
        self.assertEqual(report['state'], 'candidate-checked')
        self.assertEqual(report['blockers'], [])
        self.assertIs(report['engineering_verified'], False)
        comparison = report['comparison']
        self.assertEqual(comparison['relative_positions']['state'], 'relative-position-candidate')
        self.assertEqual((comparison['unique_pairs'], comparison['unresolved_nets'], comparison['equal_named_nets']),
                         (3, 3, 0))
        self.assertEqual(comparison['named_net_evidence'], {
            'state': 'no-named-pairs',
            'unresolved_reasons': {'ipc-alias-table': 3, 'ipc-empty': 1, 'ipc-nc-token': 2,
                                   'pcb-null': 1, 'pcb-empty': 1, 'pcb-nc-token': 1},
            'unresolved_samples': [
                {'pad_row': 1, 'ipc_line': 4, 'reasons': ['ipc-alias-table', 'ipc-empty', 'pcb-null']},
                {'pad_row': 2, 'ipc_line': 5, 'reasons': ['ipc-alias-table', 'ipc-nc-token', 'pcb-nc-token']},
                {'pad_row': 3, 'ipc_line': 6, 'reasons': ['ipc-alias-table', 'ipc-nc-token', 'pcb-empty']},
            ],
        })

    def test_named_net_evidence_bounds_unresolved_samples_without_clipping_reason_counts(self):
        pads = json.loads(_capture()['pads_json'])
        for i, pad in enumerate(pads, 1):
            pad['primitive_id'], pad['net'] = f'p{i:02d}', 'SECRET'
        for i in range(4, 14):
            pads.append(dict(pads[0], primitive_id=f'p{i:02d}', number=str(i), x=i))
        for count in (12, 13):
            with self.subTest(count=count):
                data = (_ipc(extra=tuple((str(i), 'N/C', 100 + 10*i, 200) for i in range(4, count + 1)))
                        .replace(b'327SIG', b'327N/C').replace(b'327GND', b'327N/C'))
                report = _inspect(_capture(data, data, pads=pads[:count]))
                self.assertEqual(report['state'], 'candidate-checked')
                self.assertEqual(report['comparison']['unresolved_nets'], count)
                self.assertEqual(report['comparison']['named_net_evidence'], {
                    'state': 'no-named-pairs', 'unresolved_reasons': {'ipc-nc-token': count},
                    'unresolved_samples': [{'pad_row': i, 'ipc_line': i+2, 'reasons': ['ipc-nc-token']}
                                           for i in range(1, 13)],
                })
                self.assertNotIn('SECRET', json.dumps(report))

    def test_named_net_evidence_reports_full_unique_pair_agreement(self):
        pads = json.loads(_capture()['pads_json'])
        pads[2]['net'] = 'THIRD'
        ipc = _ipc(net='THIRD')
        report = _inspect(_capture(ipc, ipc, pads=pads))
        self.assertEqual(report['state'], 'candidate-checked')
        self.assertEqual(report['comparison']['equal_named_nets'], 3)
        self.assertEqual(report['comparison']['named_net_evidence'], {
            'state': 'all-unique-pairs-agree', 'unresolved_reasons': {}, 'unresolved_samples': [],
        })

    def test_multiple_primary_images_are_not_a_single_board(self):
        data = _ipc().replace(b'P  UNITS CUST 0\n', b'P  UNITS CUST 0\nP  IMAGE PRIMARY\nP  IMAGE PRIMARY\n')
        report = _inspect(_capture(data, data))
        self.assertIn('multiple-ipc-images', report['blockers'])
        self.assertEqual(report['state'], 'blocked')

    def test_digest_and_receipt_mutations_are_rejected(self):
        for mutate in (lambda p: p.update(pads_json=p['pads_json']+' '),
                       lambda p: p.update(ipc_after=p['ipc_after']+'\r\n'),
                       lambda p: p['receipt'].update(revision_authority='verified'),
                       lambda p: p['receipt']['context'].update(document_type=1),
                       lambda p: p['receipt']['pad_observation'].update(position_unit='mm')):
            packet = _capture()
            mutate(packet)
            with self.assertRaises(ValueError):
                _inspect(packet)

    def test_actual_cli_returns_blocked_and_creates_no_files(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'private.json'
            raw = json.dumps(_capture(b=_ipc(third_x=140))).encode()
            path.write_bytes(raw)
            process = subprocess.run([sys.executable, str(ROOT/'scripts/ipc_pad_capture.py'), '--input', str(path)],
                                     capture_output=True, text=True, timeout=15)
            self.assertEqual(process.returncode, 3, process.stderr)
            self.assertEqual(json.loads(process.stdout)['state'], 'blocked')
            self.assertEqual(path.read_bytes(), raw)
            self.assertEqual(list(path.parent.iterdir()), [path])


class NativeIpcPadCaptureTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.ipc = _ipc().replace(b'389BOARD_EDGE\n', b'').replace(b'\n', b'\r\n')
        self.context = dict(documentType='pcb', documentUuid='board', pageVisibility='visible',
                            projectName='private-project-title', projectUuid='cloud', tabId='board@cloud')
        self.pads = [dict(primitiveId=f'c1p{i}', padNumber=str(i), net=net, x=x, y=y)
                     for i, (net, x, y) in enumerate([('SIG', 0, 0), ('GND', 10, 0), ('', 0, 10)], 1)]

    def typed(self):
        return dict(version='v1', type='response', ok=True, id='sample-1', windowId='window-1', seq=1,
                    seqAbandoned=0, mutationContextAvailable=True, context=dict(self.context),
                    mutationContext=dict(self.context), result=dict(count=1, partial=False, incomplete=False,
                        coverage=dict(pads=dict(available=1, failed=0, geometryAvailable=len(self.pads),
                                                geometryUnavailable=0, notRequested=0, observed=len(self.pads),
                                                requested=True, serialized=len(self.pads), unavailable=0)),
                        components=[dict(primitiveId='c1', designator='U1', padFailures=[], pads=self.pads)]))

    def check_pair(self, typed_raw, ipc_raw=None):
        ipc_path, typed_path = self.root/'native.ipc', self.root/'typed.json'
        if ipc_raw is None:
            ipc_raw = self.ipc
        ipc_path.write_bytes(ipc_raw)
        typed_path.write_bytes(typed_raw)
        command = [sys.executable, str(ROOT/'scripts/ipc_pad_capture.py'), '--ipc', str(ipc_path),
                   '--typed-pads', str(typed_path), '--expected-project', 'cloud', '--expected-pcb', 'board']
        result = subprocess.run(command, capture_output=True, text=True, timeout=15)
        self.assertEqual(ipc_path.read_bytes(), ipc_raw)
        self.assertEqual(typed_path.read_bytes(), typed_raw)
        self.assertCountEqual(self.root.iterdir(), (ipc_path, typed_path))
        return result

    def check_archive(self, archive_pads, *, project='cloud', typed=None, extra=b'', schematic_extra=b''):
        from test_epro2_source import PAGE, BrowserSavedNodeControlTests as fixture

        def atom(kind, identifier, value):
            shell = json.dumps(dict(type=kind, id=identifier))
            return f'{shell}||{json.dumps(value)}|\n'.encode()

        source = (fixture.BOARD + fixture.SCH + fixture.BOARD_META + PAGE + fixture.PAGE_META + schematic_extra
                  + fixture.PCB.replace(b'pcb-1', b'board') + fixture.BOARD_META
                  + atom('COMPONENT', 'c1', {})
                  + atom('ATTR', 'ref-c1', dict(parentId='c1', key='Designator', value='U1')) + extra)
        source += b''.join(atom('PAD_NET', json.dumps(['PAD_NET', 'c1', number, local]), dict(padNet=net))
                           for number, local, net in archive_pads)
        return self.check_archive_source(source, project=project, typed=typed)

    def check_archive_source(self, source, *, project='cloud', typed=None):
        from test_epro2_source import archive

        archive_raw = archive(source=source, metadata=b'{"uuid":"cloud","title":"Example"}')
        typed_raw = json.dumps(self.typed() if typed is None else typed).encode()
        archive_path, typed_path = self.root/'project.epro2', self.root/'typed.json'
        for path, raw in ((archive_path, archive_raw), (typed_path, typed_raw)):
            path.write_bytes(raw)
        command = [sys.executable, str(ROOT/'scripts/ipc_pad_capture.py'), '--archive', str(archive_path),
                   '--typed-pads', str(typed_path), '--expected-project', project,
                   '--expected-page', 'page-1', '--expected-pcb', 'board']
        result = subprocess.run(command, capture_output=True, text=True, timeout=15)
        self.assertEqual((archive_path.read_bytes(), typed_path.read_bytes()), (archive_raw, typed_raw))
        self.assertCountEqual(self.root.iterdir(), (archive_path, typed_path))
        return result

    def test_archive_pad_identity_preserves_distinct_repeated_addresses_and_equal_empty(self):
        self.pads.append(dict(self.pads[0], primitiveId='c1p4'))
        result = self.check_archive([('1', 'p1', 'SIG'), ('2', 'p2', 'GND'), ('3', 'p3', ''), ('1', 'p4', 'SIG')],
                                    extra=b'{"type":"ATTR","id":"deleted-attr"}|||\n')
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report['comparison'], dict(equal_named=3, equal_empty=1))
        self.assertEqual(report['duplicate_typed_addresses'], 1)
        self.assertEqual(report['common_revision'], 'unknown')
        self.assertFalse(report['engineering_verified'])

    def test_archive_pad_mismatch_and_unavailable_net_keep_input_locators(self):
        self.pads[1]['net'] = None
        result = self.check_archive([('1', 'p1', 'OTHER'), ('2', 'p2', 'GND'), ('4', 'p4', 'VCC')])
        self.assertEqual(result.returncode, 3, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report['comparison'], dict(net_mismatch=1, net_unavailable=1, only_typed=1, only_archive=1))
        mismatch = report['difference_samples'][0]
        self.assertEqual((mismatch['component_index'], mismatch['pad_index']), (1, 1))
        self.assertIsNone(mismatch['archive_ticket'])
        self.assertEqual(len(mismatch['archive_row_sha256']), 64)
        self.assertNotIn('OTHER', result.stdout)

    def test_archive_pad_rejects_wrong_project_and_duplicate_primitive_identity(self):
        result = self.check_archive([('1', 'p1', 'SIG')], project='other')
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn('archive project identity', result.stderr)
        result = self.check_archive([('1', 'p1', 'SIG'), ('2', 'p1', 'GND')])
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn('Duplicate archive pad identity', result.stderr)

    def test_archive_pad_does_not_promote_matching_marker_to_a_named_net(self):
        self.pads[2]['net'] = 'N/C'
        result = self.check_archive([('1', 'p1', 'SIG'), ('2', 'p2', 'GND'), ('3', 'p3', 'N/C')])
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertEqual(json.loads(result.stdout)['comparison'], dict(equal_named=2, net_unresolved=1))

    def test_archive_pad_checks_nonfinite_pcb_payload_even_when_schematic_is_unsupported(self):
        bad_line = b'{"type":"LINE","id":"line-1"}||{"r":[{"x":1e999}]}|\n'
        unsupported_body = b'{"type":"LINE","id":"schematic-line"}||[]|\n'
        unsupported = self.check_archive([], schematic_extra=unsupported_body)
        self.assertEqual(unsupported.returncode, 1)
        self.assertEqual(json.loads(unsupported.stderr)['error'], 'Unsupported saved design records')
        for schematic_extra in (b'', unsupported_body):
            with self.subTest(schematic_unsupported=bool(schematic_extra)):
                result = self.check_archive([], extra=bad_line, schematic_extra=schematic_extra)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, '')
                self.assertIn('Out of range float', json.loads(result.stderr)['error'])

    def test_archive_pad_keeps_superseded_split_layer_out_of_active_payload_validation(self):
        from test_epro2_source import NativeSavedNodeControlTests

        fixture = NativeSavedNodeControlTests()
        row = fixture.row
        lower_layer = row('LAYER', {'layerName': 'old-layer-name'}, id='["LAYER",1]', ticket=2)
        invalid_lower_layer = lower_layer.replace(b'"old-layer-name"', b'1e999')
        source = fixture.source().replace(b'"pcb-1"', b'"board"')
        self.assertIn(lower_layer, source)
        source = source.replace(lower_layer, invalid_lower_layer)
        source += row('COMPONENT', {}, id='c1', ticket=5)
        source += row('ATTR', {'parentId': 'c1', 'key': 'Designator', 'value': 'U1'}, id='ref-c1', ticket=6)
        for ticket, pad in enumerate(self.pads, 7):
            key = json.dumps(['PAD_NET', 'c1', pad['padNumber'], pad['primitiveId'][2:]])
            source += row('PAD_NET', {'padNet': pad['net']}, id=key, ticket=ticket)

        result = self.check_archive_source(source)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report['state'], 'candidate-checked')
        self.assertEqual(report['comparison'], dict(equal_named=2, equal_empty=1))

    def test_native_cli_preserves_two_originals_and_reports_candidate(self):
        typed = self.typed()
        typed['result']['components'][0]['pads'] = list(reversed(self.pads))
        typed_raw = json.dumps(typed).encode()
        result = self.check_pair(typed_raw)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, '')
        report = json.loads(result.stdout)
        self.assertEqual(report['kind'], 'jlceda-native-ipc-pad-check')
        self.assertEqual(report['input_binding'], 'caller-supplied-files')
        self.assertEqual(report['ipc_document_binding'], 'unverified')
        self.assertEqual(report['state'], 'candidate-checked')
        self.assertEqual(report['common_revision'], 'unknown')
        self.assertEqual(report['physical_mapping'], 'not-verified')
        self.assertIs(report['engineering_verified'], False)
        for key, raw in (('ipc', self.ipc), ('typed_pads', typed_raw)):
            self.assertEqual(report[key]['bytes'], len(raw))
            self.assertEqual(report[key]['sha256'], hashlib.sha256(raw).hexdigest())
        self.assertEqual(report['comparison']['unique_pairs'], 3)
        self.assertEqual(report['comparison']['equal_named_nets'], 2)
        self.assertEqual(report['comparison']['unresolved_nets'], 1)
        self.assertEqual(report['comparison']['named_net_evidence']['unresolved_samples'], [{
            'pad_row': 3, 'ipc_line': 5, 'reasons': ['ipc-nc-token', 'pcb-empty'],
            'typed_locator': {'component_index': 1, 'pad_index': 1},
        }])
        self.assertEqual(report['comparison']['relative_positions']['matching_orientations'], [{'x_sign': 1, 'y_sign': -1}])
        for key in ('ipc_before', 'ipc_after', 'ipc_byte_state', 'capture_sha256'):
            self.assertNotIn(key, report)
        for raw_field in ('private-project-title', 'SIG', 'GND', 'c1p1', 'U1'):
            self.assertNotIn(raw_field, result.stdout)

    def test_native_cli_preserves_duplicate_pad_address_as_blocker(self):
        self.pads.insert(0, dict(self.pads[0], primitiveId='c1p4', x=2))
        result = self.check_pair(json.dumps(self.typed()).encode())
        self.assertEqual(result.returncode, 3, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report['state'], 'blocked')
        self.assertIn('duplicate_pcb_keys', report['blockers'])
        self.assertEqual(report['comparison']['duplicate_pcb_keys'], 1)
        self.assertEqual(report['comparison']['unique_pairs'], 2)
        self.assertEqual(report['comparison']['address_samples']['duplicate_pcb_keys'], [
            {'pad_rows': [1, 4], 'occurrences': 2},
        ])
        self.assertEqual(report['typed_pad_locators'], [
            {'pad_row': 1, 'component_index': 1, 'pad_index': 2},
            {'pad_row': 4, 'component_index': 1, 'pad_index': 1},
        ])

    def test_native_cli_retains_typed_locator_for_one_to_two_repeat_group(self):
        self.pads.insert(0, dict(self.pads[0], primitiveId='c1p4', padNumber='4', x=20))
        ipc = _ipc(extra=(('4', 'SIG', 300, 200), ('4', 'SIG', 320, 200)))
        result = self.check_pair(json.dumps(self.typed()).encode(), ipc)
        self.assertEqual(result.returncode, 3, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report['comparison']['unique_pairs'], 3)
        self.assertIn('duplicate_ipc_keys', report['blockers'])
        self.assertEqual(report['comparison']['repeat_positions'], {
            'state': 'incomplete', 'groups': 1, 'state_counts': {'unsupported-group-size': 1},
            'samples': [{'state': 'unsupported-group-size', 'pad_rows': [4], 'ipc_lines': [6, 7]}],
        })
        self.assertEqual(report['typed_pad_locators'], [
            {'pad_row': 4, 'component_index': 1, 'pad_index': 1},
        ])

    def test_native_cli_rejects_wrong_scope_and_incomplete_originals(self):
        mutations = {
            'project': lambda x: x['context'].update(projectUuid='other'),
            'pcb': lambda x: x['mutationContext'].update(documentUuid='other'),
            'tab': lambda x: x['mutationContext'].update(tabId='other'),
            'doc_type': lambda x: x['context'].update(documentType='schematic'),
            'result_count': lambda x: x['result'].update(count=2),
            'partial_result': lambda x: x['result'].update(partial=True),
            'incomplete_result': lambda x: x['result'].update(incomplete=True),
            'truncated_pads': lambda x: x['result']['components'][0].update(pads=self.pads[:2]),
            'count_type': lambda x: x['result']['coverage']['pads'].update(available=True),
            'unavailable_component_pads': lambda x: x['result']['components'][0].update(availability={'pads': 'unavailable'}),
            'component_pad_failure': lambda x: x['result']['components'][0].update(padFailures=[{'index': 0}]),
            'component_capture_error': lambda x: x['result']['components'][0].update(captureErrors={'pads': 'failed'}),
        }
        for label, mutate in mutations.items():
            with self.subTest(label=label):
                typed = self.typed()
                mutate(typed)
                result = self.check_pair(json.dumps(typed).encode())
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertEqual(result.stdout, '')
                self.assertIn('error', json.loads(result.stderr))

        typed = json.dumps(self.typed()).encode()
        for malformed, ipc in ((typed[:-1], self.ipc), (typed, self.ipc.removesuffix(b'999\r\n'))):
            result = self.check_pair(malformed, ipc)
            self.assertEqual(result.returncode, 1, result.stdout)
            self.assertEqual(result.stdout, '')
            self.assertIn('error', json.loads(result.stderr))


class ScopedIpcReplayTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.report_path = self.root / 'coordinator-result.json'
        self.probe_path = self.root / 'pcb-reader' / 'probe-result.json'
        self.probe_path.parent.mkdir()

    def saved_run(self, before=None, after=None):
        before = _ipc() if before is None else before
        after = before if after is None else after
        pads = json.loads(_capture()['pads_json'])

        def stamp(raw):
            return {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}

        def frame(raw):
            return {'size': len(raw), 'base64': base64.b64encode(raw).decode()}

        ipc = dict(project_uuid='cloud', pcb_uuid='board', tab_id='board@cloud', pads=pads,
                   ipc_before=frame(before), ipc_after=frame(after))
        editor = dict(ui_scope='pcb-ipc-readonly', window_destroyed=True, handshake={'payload': {'ipc': ipc}})
        probe = dict(mode='pcb-ipc-readonly', status='probe-operations-returned', design_write='not-run',
                     project_bytes_unchanged=True, supervisor_run_id='pcb-reader-1', host_observation={'editor': editor})
        probe_raw = json.dumps(probe).encode()
        report = {'schema_version': 1, 'kind': 'sealed-pcb-ipc-result', 'state': 'pcb-ipc-observed',
                  'pcb-reader': dict(run_root=str(self.probe_path.parent), run_id='pcb-reader-1',
                                     state='host-process-bound-candidate', job_state='candidate',
                                     host_receipt_sha256=hashlib.sha256(probe_raw).hexdigest()),
                  'ipc_observation': dict(project_uuid='cloud', pcb_uuid='board', ipc_before=stamp(before),
                                          ipc_after=stamp(after), pad_observation=dict(count=len(pads), position_unit='mil'),
                                          ipc_byte_state='same-bytes' if before == after else 'different-bytes')}
        return report, probe_raw

    def invoke(self, report, probe_raw, *, pcb='board'):
        report_raw = json.dumps(report).encode()
        self.report_path.write_bytes(report_raw)
        self.probe_path.write_bytes(probe_raw)
        command = [sys.executable, str(ROOT/'scripts/ipc_pad_capture.py'), '--scoped-run', str(self.report_path),
                   '--expected-pcb', pcb]
        run = subprocess.run(command, capture_output=True, text=True, timeout=15)
        self.assertEqual(self.report_path.read_bytes(), report_raw)
        self.assertEqual(self.probe_path.read_bytes(), probe_raw)
        self.assertCountEqual(self.root.rglob('*'), [self.report_path, self.probe_path.parent, self.probe_path])
        return run

    def test_replays_retained_scoped_run_without_rewriting_originals(self):
        report, probe_raw = self.saved_run(after=_ipc(comment='other comment'))
        run = self.invoke(report, probe_raw)
        self.assertEqual(run.returncode, 0, run.stderr)
        checked = json.loads(run.stdout)
        self.assertEqual(checked['kind'], 'jlceda-scoped-pcb-ipc-check')
        self.assertEqual(checked['state'], 'candidate-checked')
        self.assertEqual(checked['host_receipt_sha256'], hashlib.sha256(probe_raw).hexdigest())
        for side in ('ipc_before', 'ipc_after'):
            self.assertEqual(checked[side], report['ipc_observation'][side])
        self.assertEqual(checked['ipc_byte_state'], 'different-bytes')
        self.assertEqual(checked['ipc_noncomment_body'], 'same')
        self.assertEqual(checked['pad_count'], 3)
        self.assertEqual(checked['comparison']['named_net_evidence']['unresolved_samples'], [
            {'pad_row': 3, 'ipc_line': 5, 'reasons': ['ipc-nc-token', 'pcb-empty']},
        ])
        self.assertEqual(checked['comparison']['relative_positions']['matching_orientations'], [{'x_sign': 1, 'y_sign': -1}])
        self.assertEqual(checked['common_revision'], 'unknown')
        self.assertEqual(checked['physical_mapping'], 'not-verified')
        self.assertIs(checked['engineering_verified'], False)

    def test_retained_replay_rejects_wrong_pcb_and_each_digest_mismatch(self):
        report, probe_raw = self.saved_run()
        for label in ('expected_pcb', 'host_receipt', 'ipc_before', 'ipc_after'):
            with self.subTest(label=label):
                latest = json.loads(json.dumps(report))
                actual_probe = probe_raw
                pcb = 'board'
                if label == 'expected_pcb':
                    pcb = 'other-board'
                elif label == 'host_receipt':
                    actual_probe = probe_raw + b'\n'
                else:
                    latest['ipc_observation'][label]['sha256'] = '0' * 64
                run = self.invoke(latest, actual_probe, pcb=pcb)
                self.assertEqual(run.returncode, 1, run.stdout)
                self.assertEqual(run.stdout, '')
                self.assertIn('error', json.loads(run.stderr))


if __name__ == '__main__':
    unittest.main()
