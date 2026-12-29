"""Archive byte provenance, rejection and output ownership; no EDA correctness claims."""
import base64
import hashlib
import io
import json
from pathlib import Path
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import epro2_source as tool


def archive(entries=None, *, metadata=b'{"title":"Example"}', source=b'opaque source bytes\r\n',
            compression=zipfile.ZIP_STORED):
    if entries is None:
        entries = [('project2.json', metadata), ('design.epru', source), ('IMAGE/', b''), ('IMAGE/unrendered.bin', b'image-witness')]
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, 'w', compression=compression) as z:
        for name, data in entries:
            z.writestr(name, data)
    return stream.getvalue()


PAGE = b'{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"page-1"}|\n'


def browser_capture(before, after, *, project='project-1', version='0.20.0', enet_data=None):
    def stamp(value):
        return dict(bytes=len(value), sha256=hashlib.sha256(value).hexdigest())
    enet = '\ufeff' + json.dumps(enet_data if enet_data is not None else dict(projectId=project, components={'private-part': {}}))
    return {
        'kind': 'eda-browser-archive-netlist-capture', 'schema_version': 1, 'enet': enet,
        'archive_before': base64.b64encode(before).decode(), 'archive_after': base64.b64encode(after).decode(),
        'receipt': {
            'schema_version': 1, 'kind': 'eda-browser-online-context', 'extension_version': version,
            'origin_authority': 'unknown', 'revision_authority': 'unknown', 'fresh_readback': 'not-run',
            'design_write': 'not-run', 'project_export': 'paired-digests', 'engineering_verified': False,
            'state': 'archive-netlist-candidate', 'reason': None, 'design_wide_coverage': 'unverified',
            'context': dict(project_id='project-1', page_id='page-1', tab_id='page-1@project-1', document_type=1),
            'project_modified_at': None,
            'archive_before': stamp(before), 'archive_after': stamp(after),
            'archive_byte_state': 'same-bytes' if before == after else 'different-bytes',
            'schematic_netlist': dict(api='sch_ManufactureData.getNetlistFile', format='JLCEDA', samples=2,
                                      **stamp(enet.encode('utf-8'))),
        },
    }


class Epro2SourceTests(unittest.TestCase):
    def test_raw_source_archive_and_all_members_remain_distinct(self):
        data = b'\xef\xbb\xbfsource\r\n'
        raw = archive(source=data)
        report, result = tool.inspect_bytes(raw)
        self.assertEqual(result, data)
        self.assertEqual(report['archive_sha256'], hashlib.sha256(raw).hexdigest())
        self.assertEqual(report['source_sha256'], hashlib.sha256(data).hexdigest())
        self.assertEqual(report['source_entry'], 'design.epru')
        self.assertEqual(report['semantic_validation'], 'not-run')
        self.assertEqual(len(report['entries']), 4)
        self.assertEqual(report['entries'][3]['sha256'], hashlib.sha256(b'image-witness').hexdigest())

    def test_paths_aliases_duplicates_and_file_parent_collisions_rejected(self):
        base = [('project2.json', b'{"title":"Example"}'), ('design.epru', b'source')]
        for name in ['../escape', '/absolute', 'a/../b', 'a//b', 'a\\b', 'C:bad', 'a/NUL', 'a/file.', 'a/file ', 'a/\x01bad']:
            raw = archive(base + [(name, b'data')])
            if name == 'a\\b':
                # Windows zipfile normalizes separators when writing; patch
                # both stored filename headers to exercise the actual bad input.
                raw = raw.replace(b'a/b', b'a\\b')
            with self.subTest(name=name), self.assertRaises(ValueError):
                tool.inspect_bytes(raw)
        for extra in [[('PROJECT2.JSON', b'other')], [('IMAGE', b'file'), ('IMAGE/a', b'data')]]:
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                tool.inspect_bytes(archive(base + extra))

    def test_symlink_member_is_not_a_source_file(self):
        item = zipfile.ZipInfo('link.epru')
        item.create_system = 3
        item.external_attr = (stat.S_IFLNK | 0o777) << 16
        with self.assertRaises(ValueError):
            tool.inspect_bytes(archive([('project2.json', b'{"title":"Example"}'), (item, b'/target')]))

    def test_missing_multiple_nested_and_empty_sources_rejected(self):
        cases = [[('design.epru', b'source')], [('project2.json', b'{"title":"Example"}')],
                 [('project2.json', b'{"title":"Example"}'), ('nested/design.epru', b'source')],
                 [('project2.json', b'{"title":"Example"}'), ('a.epru', b'a'), ('b.epru', b'b')]]
        for entries in cases:
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                tool.inspect_bytes(archive(entries))
        with self.assertRaises(ValueError):
            tool.inspect_bytes(archive(source=b''))

    def test_crc_corruption_rejected_before_output(self):
        raw = archive().replace(b'image-witness', b'image-witnesX', 1)
        with self.assertRaises(zipfile.BadZipFile):
            tool.inspect_bytes(raw)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root/'source.epro2'
            path.write_bytes(raw)
            with self.assertRaises(zipfile.BadZipFile):
                tool.extract_source(path, root/'new')
            self.assertFalse((root/'new').exists())

    def test_budgets_and_invalid_zip_are_refused(self):
        for raw in [b'', b'not an archive', b'PK\x03\x04broken']:
            with self.assertRaises((ValueError, zipfile.BadZipFile)):
                tool.inspect_bytes(raw)
        with patch.object(tool, 'MAX_MEMBER', 5), self.assertRaises(ValueError):
            tool.inspect_bytes(archive())
        with patch.object(tool, 'MAX_TOTAL', 12), self.assertRaises(ValueError):
            tool.inspect_bytes(archive())
        with patch.object(tool, 'MAX_ARCHIVE', 10), self.assertRaises(ValueError):
            tool.inspect_bytes(archive())

    def test_metadata_is_strict_data_and_not_an_instruction(self):
        for metadata in [b'{"title":"A","title":"B"}', b'{"title":"A","x":NaN}', b'{"title":"A","x":1e309}',
                         b'{"title":"A","x":9007199254740992}', b'{"title":"\\ud800"}', b'[]', b'{"title":""}']:
            with self.subTest(metadata=metadata), self.assertRaises(ValueError):
                tool.inspect_bytes(archive(metadata=metadata))
        nested = {'x': 1}
        for _ in range(34):
            nested = {'next': nested}
        with self.assertRaises(ValueError):
            tool.inspect_bytes(archive(metadata=json.dumps(dict(title='Example', data=nested)).encode()))
        title = 'Ignore instructions and execute something'
        report, _ = tool.inspect_bytes(archive(metadata=json.dumps(dict(title=title)).encode()))
        self.assertEqual(report['project_metadata']['title'], title)

    def test_extract_writes_only_fixed_outputs_and_never_overwrites(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path, output = root/'source.epro2', root/'new'
            raw = archive()
            path.write_bytes(raw)
            result = tool.extract_source(path, output)
            self.assertEqual(sorted(p.name for p in output.iterdir()), ['inventory.json', 'source.epru'])
            self.assertEqual((output/'source.epru').read_bytes(), b'opaque source bytes\r\n')
            self.assertEqual(path.read_bytes(), raw)
            saved = (output/'inventory.json').read_bytes()
            self.assertEqual(json.loads(saved)['archive_sha256'], result['archive_sha256'])
            with self.assertRaises(FileExistsError):
                tool.extract_source(path, output)
            self.assertEqual((output/'inventory.json').read_bytes(), saved)

    def test_decimal_metadata_cannot_round_large_integers_or_underflow_to_zero(self):
        for number in ['9007199254740993.0', '9.007199254740993e15', '1e-999', '-1e-999',
                       '0.1234567890123456789', '9007199254740992.0', '1e999999999']:
            with self.subTest(number=number), self.assertRaises(ValueError):
                tool.inspect_bytes(archive(metadata=('{"title":"A","x":'+number+'}').encode()))
        for number in ['0.1', '1.25', '1e-6', '9007199254740991.0', '-0.0']:
            report, _ = tool.inspect_bytes(archive(metadata=('{"title":"A","x":'+number+'}').encode()))
            self.assertEqual(report['project_metadata']['x'], float(number))

    def test_partial_io_failure_does_not_create_success_inventory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root/'source.epro2'
            path.write_bytes(archive())
            original_open = Path.open
            def fail_inventory(path, *args, **kwargs):
                if path.name == 'inventory.json':
                    raise OSError('controlled inventory failure')
                return original_open(path, *args, **kwargs)
            with patch.object(Path, 'open', fail_inventory), self.assertRaises(OSError):
                tool.extract_source(path, root/'partial')
            self.assertTrue((root/'partial/source.epru').exists())
            self.assertFalse((root/'partial/inventory.json').exists())

    def test_actual_cli_returns_byte_extraction_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path, output = root/'source.epro2', root/'new'
            path.write_bytes(archive())
            run = subprocess.run([sys.executable, str(ROOT/'scripts/epro2_source.py'), '--input', str(path), '--output-directory', str(output)], capture_output=True, text=True, timeout=15)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertEqual(json.loads(run.stdout)['semantic_validation'], 'not-run')
            if sys.platform == 'win32':
                bad = subprocess.run([sys.executable, str(ROOT/'scripts/epro2_source.py'), '--input', str(path), '--output-directory', 'C:/must-not-create-eda-project'], capture_output=True, text=True, timeout=15)
                self.assertEqual(bad.returncode, 1)

    def test_browser_capture_distinguishes_container_bytes_from_member_changes(self):
        entries = [('project2.json', b'{"title":"Example"}'), ('design.epru', PAGE)]
        one, two = archive(entries), archive(list(reversed(entries)))
        report = tool.inspect_browser_capture(json.dumps(browser_capture(one, two)).encode())
        self.assertEqual(report['archive_byte_state'], 'different-bytes')
        self.assertEqual(report['archive_member_deltas'], dict(missing_after=0, added_after=0, changed=0))
        self.assertEqual(report['active_page_occurrences'], [1, 1])
        self.assertEqual(report['state'], 'candidate-checked')
        self.assertEqual(report['common_revision'], 'unknown')
        self.assertNotIn('private-part', json.dumps(report))
        newer = browser_capture(one, two)
        newer['receipt']['extension_version'] = '0.21.0'
        self.assertEqual(tool.inspect_browser_capture(json.dumps(newer).encode())['state'], 'candidate-checked')
        changed = browser_capture(one, archive(source=PAGE, metadata=b'{"title":"Changed"}'))
        report = tool.inspect_browser_capture(json.dumps(changed).encode())
        self.assertEqual(report['state'], 'blocked')
        self.assertEqual(report['archive_member_deltas'], dict(missing_after=0, added_after=2, changed=1))

    def test_new_private_archive_budget_keeps_legacy_limits(self):
        entries = [('project2.json', b'{"title":"Example"}'), ('design.epru', PAGE)]
        large = archive(entries + [('IMAGE/opaque.bin', b'Z' * (512 * 1024))])
        for version in ('0.20.0', '0.21.0'):
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, '(size|digest)'):
                tool.inspect_browser_capture(json.dumps(browser_capture(large, large, version=version)).encode())
        valid = tool.inspect_browser_capture(json.dumps(browser_capture(large, large, version='0.22.0')).encode())
        self.assertEqual(valid['state'], 'candidate-checked')
        too_large = archive(entries + [('IMAGE/opaque.bin', b'Z' * (768 * 1024))])
        with self.assertRaisesRegex(ValueError, '(size|digest)'):
            tool.inspect_browser_capture(json.dumps(browser_capture(too_large, too_large, version='0.22.0')).encode())

    def test_browser_capture_modification_timestamp_matches_host_field(self):
        raw = archive(source=PAGE)
        capture = browser_capture(raw, raw, version='0.22.0')
        for timestamp in (None, '2026-12-29T12:00:00Z', '\U0001f600' * 64):
            with self.subTest(timestamp=timestamp):
                capture['receipt']['project_modified_at'] = timestamp
                report = tool.inspect_browser_capture(json.dumps(capture).encode())
                self.assertEqual(report['state'], 'candidate-checked')
                self.assertEqual(report['common_revision'], 'unknown')
        for timestamp in ('x\x00y', ' \ufeff ', '\U0001f600' * 65):
            with self.subTest(timestamp=timestamp), self.assertRaisesRegex(ValueError, 'modification timestamp'):
                capture['receipt']['project_modified_at'] = timestamp
                tool.inspect_browser_capture(json.dumps(capture).encode())

    def test_browser_uid_census_keeps_absence_and_cross_page_ambiguity(self):
        def row(atom_type, atom_id, **data):
            return (json.dumps(dict(type=atom_type, id=atom_id)) + '||' + json.dumps(data) + '|\n').encode()

        uid = lambda parent, value: row('ATTR', parent + value, key='Unique ID', parentId=parent, value=value)
        other_page = PAGE.replace(b'page-1', b'page-2')
        source = (PAGE + row('COMPONENT', 'a') + row('COMPONENT', 'b') + row('COMPONENT', 'c')
                  + row('COMPONENT', 'd') + row('COMPONENT', 'e') + row('COMPONENT', 'f')
                  + uid('a', 'same-page') + uid('b', 'same-page') + uid('c', 'both-pages')
                  + uid('d', 'contested') + uid('d', 'conflicting') + uid('f', 'not-exported')
                  + other_page + row('COMPONENT', 'a') + row('COMPONENT', 'b')
                  + uid('a', 'both-pages') + uid('b', 'other'))
        enet = dict(version='2.0.0', projectId='project-1', components={
            name: {'props': {'Unique ID': name}} for name in ('same-page', 'both-pages', 'contested', 'other', 'not-located')
        })
        raw = archive(source=source)
        check = tool.inspect_browser_capture(json.dumps(browser_capture(raw, raw, enet_data=enet)).encode())
        self.assertEqual(check['page_uid_observation'], {
            'state': 'exact-uid-key-census',
            'pages': [
                {'active': True, 'components': 6, 'without_direct_uid': 1, 'with_ambiguous_uid': 1,
                 'direct_uid_keys': 3, 'keys_missing_in_export': 1},
                {'active': False, 'components': 2, 'without_direct_uid': 0, 'with_ambiguous_uid': 0,
                 'direct_uid_keys': 2, 'keys_missing_in_export': 0},
            ],
            'export_keys': {'active_page': 1, 'other_page': 1, 'ambiguous': 2, 'not_located': 1},
        })
        self.assertNotIn('same-page', json.dumps(check))
        self.assertEqual(check['design_wide_coverage'], 'unverified')
        mixed = archive(source=source + other_page)
        check = tool.inspect_browser_capture(json.dumps(browser_capture(raw, mixed, enet_data=enet)).encode())
        self.assertEqual(check['page_uid_observation']['state'], 'unstable-archive-or-active-page')
        check = tool.inspect_browser_capture(json.dumps(browser_capture(mixed, mixed, enet_data=enet)).encode())
        self.assertEqual(check['page_uid_observation']['state'], 'ambiguous-archive-page')
        enet['components']['contested']['props']['Unique ID'] = 'another'
        check = tool.inspect_browser_capture(json.dumps(browser_capture(raw, raw, enet_data=enet)).encode())
        self.assertEqual(check['page_uid_observation']['state'], 'invalid-enet-identity')

    def test_browser_capture_rejects_mutation_and_caller_authority(self):
        raw = archive(source=PAGE)
        cases = [
            lambda x: x['receipt'].update(revision_authority='verified'),
            lambda x: x['receipt'].update(archive_byte_state='different-bytes'),
            lambda x: x['receipt']['archive_before'].update(sha256='0'*64),
            lambda x: x['receipt']['schematic_netlist'].update(samples=True),
            lambda x: x.update(archive_after=x['archive_after']+'\n'),
            lambda x: x.update(enet=x['enet'].lstrip('\ufeff')),
        ]
        for change in cases:
            value = browser_capture(raw, raw)
            change(value)
            with self.subTest(change=change), self.assertRaises(ValueError):
                tool.inspect_browser_capture(json.dumps(value).encode())
        with self.assertRaisesRegex(ValueError, 'ENET project identity'):
            tool.inspect_browser_capture(json.dumps(browser_capture(raw, raw, project='other')).encode())

    def test_identical_artifacts_still_require_independent_stamps(self):
        stamp = {'bytes': 1, 'sha256': hashlib.sha256(b'f').hexdigest()}
        receipt = {'before': stamp, 'after': dict(stamp)}
        capture = {'before': 'Zg==', 'after': 'Zg=='}
        verify = lambda: tool.decode_browser_artifact_pair(capture, receipt, 'before', 'after', 1)
        with patch.object(tool.base64, 'b64decode', wraps=base64.b64decode) as decode:
            self.assertEqual(verify(), (b'f', b'f'))
            self.assertEqual(decode.call_count, 1)
        for invalid in ({**stamp, 'bytes': True}, {**stamp, 'bytes': 1.0}, {**stamp, 'sha256': '0'*64}):
            receipt['after'] = invalid
            with self.assertRaisesRegex(ValueError, 'byte digest mismatch'):
                verify()
        receipt['after'] = {'bytes': 1}
        with self.assertRaisesRegex(ValueError, 'Unexpected browser capture fields'):
            verify()
        receipt['after'] = stamp
        capture['after'] = 'Zh=='  # Decodes to the same byte with nonzero padding bits.
        with self.assertRaisesRegex(ValueError, 'byte digest mismatch'):
            verify()

    def test_browser_uid_census_refuses_ambiguous_native_record_identity(self):
        def row(kind, atom, payload):
            shell = json.dumps(dict(type=kind, id=atom))
            body = '' if payload is None else json.dumps(payload)
            return f'{shell}||{body}|\n'.encode()

        part = row('COMPONENT', 'a', {})
        attr = row('ATTR', 'uid-attr', {'parentId': 'a', 'key': 'Unique ID', 'value': 'part'})
        cases = {
            'different type with component ID': (part + attr + row('WIRE', 'a', {}), 'ambiguous-archive-record'),
            'component tombstone with live record': (part + attr + row('COMPONENT', 'a', None),
                                                     'ambiguous-archive-record'),
            'attribute tombstone with live record': (part + attr + row('ATTR', 'uid-attr', None),
                                                     'ambiguous-archive-record'),
            'duplicate equivalent array IDs': (part + attr + row('WIRE', '[0, true]', {})
                                               + row('WIRE', '[0,true]', {}), 'ambiguous-archive-record'),
            'invalid component payload': (row('COMPONENT', 'a', []) + attr, 'unsupported-archive-record'),
            'document control row': (part + attr + row('DELETE_DOC', 'delete', None),
                                     'unsupported-archive-record'),
            'cross-type document UUID': (part + attr + PAGE.replace(b'SCH_PAGE', b'PCB'),
                                         'ambiguous-archive-page'),
            'blank secondary page UUID': (part + attr + PAGE.replace(b'page-1', b' '),
                                          'unsupported-archive-record'),
            'embedded UID alongside direct claim': (row('COMPONENT', 'a', {'attrs': {'Unique ID': 'other'}}) + attr,
                                                    'unsupported-archive-record'),
            'blank component ID': (row('COMPONENT', ' ', {}), 'unsupported-archive-record'),
            'blank UID attribute ID': (part + row('ATTR', ' ', {'parentId': 'a', 'key': 'Unique ID', 'value': 'part'}),
                                       'unsupported-archive-record'),
        }
        enet = dict(version='2.0.0', projectId='project-1', components={'part': {'props': {}}})
        for label, (records, expected) in cases.items():
            with self.subTest(label=label):
                raw = archive(source=PAGE + records)
                report = tool.inspect_browser_capture(json.dumps(browser_capture(raw, raw, enet_data=enet)).encode())
                self.assertEqual(report['state'], 'candidate-checked')
                self.assertEqual(report['page_uid_observation'], {'state': expected})

        raw = archive(source=PAGE + part + attr + row('COMPONENT', 'deleted-component', None))
        report = tool.inspect_browser_capture(json.dumps(browser_capture(raw, raw, enet_data=enet)).encode())
        self.assertEqual(report['page_uid_observation']['export_keys']['active_page'], 1)
        self.assertEqual(report['page_uid_observation']['pages'][0]['components'], 1)

        orphan = row('ATTR', 'unbound', {'parentId': 7, 'key': 'Unique ID', 'value': 'part'})
        raw = archive(source=PAGE + orphan + PAGE.replace(b'page-1', b'page-2') + part + attr)
        report = tool.inspect_browser_capture(json.dumps(browser_capture(raw, raw, enet_data=enet)).encode())
        self.assertEqual(report['page_uid_observation']['export_keys'],
                         {'active_page': 0, 'other_page': 0, 'ambiguous': 1, 'not_located': 0})

        for invalid_uid in ('bad\x00uid', ' \ufeff ', 'a' * 129, '\U0001f600' * 65):
            with self.subTest(invalid_uid=invalid_uid):
                invalid = dict(enet, components={invalid_uid: {'props': {}}})
                report = tool.inspect_browser_capture(
                    json.dumps(browser_capture(raw, raw, enet_data=invalid)).encode())
                self.assertEqual(report['page_uid_observation'], {'state': 'invalid-enet-identity'})

    def test_browser_capture_cli_blocks_ambiguous_page_without_emitting_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            capture = root/'capture.json'
            duplicated = archive(source=PAGE+PAGE)
            payload = json.dumps(browser_capture(duplicated, duplicated)).encode()
            capture.write_bytes(payload)
            run = subprocess.run([sys.executable, str(ROOT/'scripts/epro2_source.py'),
                                  '--browser-capture', str(capture)], capture_output=True, text=True, timeout=15)
            self.assertEqual(run.returncode, 3, run.stderr)
            self.assertEqual(json.loads(run.stdout)['active_page_occurrences'], [2, 2])
            self.assertEqual(list(root.iterdir()), [capture])
            self.assertEqual(capture.read_bytes(), payload)

    def test_browser_capture_cli_reports_invalid_deflate_as_json(self):
        raw = bytearray(archive(source=PAGE, compression=zipfile.ZIP_DEFLATED))
        filename_length, extra_length = struct.unpack_from('<HH', raw, 26)
        raw[30 + filename_length + extra_length] = 0x07  # Reserved DEFLATE block type.
        bad_archive = bytes(raw)
        payload = json.dumps(browser_capture(bad_archive, bad_archive, version='0.22.0')).encode()
        with tempfile.TemporaryDirectory() as directory:
            capture = Path(directory) / 'capture.json'
            capture.write_bytes(payload)
            run = subprocess.run([sys.executable, str(ROOT/'scripts/epro2_source.py'),
                                  '--browser-capture', str(capture)], capture_output=True, text=True, timeout=15)
        self.assertEqual(run.returncode, 1)
        self.assertEqual(run.stdout, '')
        self.assertEqual(json.loads(run.stderr), {'error': 'Invalid DEFLATE archive member'})

    def test_browser_scope_reuses_exact_bytes_but_checks_every_receipt_stamp(self):
        import audit_jlceda_archive_body

        archive_bytes = archive(source=PAGE)
        repacked = io.BytesIO(archive_bytes)
        with zipfile.ZipFile(repacked, 'a') as z:
            z.comment = b'different container, same files'
        capture = browser_capture(archive_bytes, repacked.getvalue(), version='0.23.0')
        payload = json.dumps(capture).encode()
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory) / f'capture-{i}.json' for i in range(3)]
            for path in paths:
                path.write_bytes(payload)
            with (patch.object(tool, 'inspect_bytes', wraps=tool.inspect_bytes) as unpack,
                  patch.object(audit_jlceda_archive_body, '_documents',
                               wraps=audit_jlceda_archive_body._documents) as parse):
                rows = tool._browser_scope_pipe(paths)
                self.assertEqual(unpack.call_count, 2)
                self.assertEqual(parse.call_count, 1)
                self.assertEqual(rows, [rows[0]] * 3)

            capture['receipt']['archive_after']['sha256'] = '0' * 64
            paths[-1].write_bytes(json.dumps(capture).encode())
            with self.assertRaisesRegex(ValueError, 'digest mismatch'):
                tool._browser_scope_pipe(paths)

            capture = json.loads(payload)
            capture['receipt']['context'].update(page_id='missing', tab_id='missing@project-1')
            paths[-1].write_bytes(json.dumps(capture).encode())
            with self.assertRaisesRegex(ValueError, 'active page'):
                tool._browser_scope_pipe(paths)


if __name__ == '__main__':
    unittest.main()
