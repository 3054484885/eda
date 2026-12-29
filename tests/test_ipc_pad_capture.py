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


def _ipc(*, comment='sample A', third_x=100, net='N/C'):
    locations = [('1', 'SIG', 100, 200), ('2', 'GND', 200, 200), ('3', net, third_x, 100)]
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

    def test_alias_table_availability_is_visible_without_renaming_nets(self):
        aliased = _ipc().replace(b'P  UNITS CUST 0\n', b'P  UNITS CUST 0\nP  NNAME1 GND\n')
        report = _inspect(_capture(aliased, aliased))
        self.assertTrue(report['ipc_net_aliases_declared'])
        self.assertEqual(report['comparison']['unresolved_nets'], 3)
        self.assertEqual(report['comparison']['equal_named_nets'], 0)
        self.assertNotIn('GND', json.dumps(report))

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

    def test_native_cli_preserves_two_originals_and_reports_candidate(self):
        typed_raw = json.dumps(self.typed()).encode()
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


if __name__ == '__main__':
    unittest.main()
