"""Archive byte provenance, rejection and output ownership; no EDA correctness claims."""
import base64
from contextlib import redirect_stderr, redirect_stdout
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
from unittest.mock import call, patch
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

    def test_browser_capture_rejects_an_explicit_project_mismatch_in_either_archive(self):
        matching = archive(source=PAGE, metadata=b'{"title":"Example","uuid":"project-1"}')
        for value in ('another-project', '', None):
            different = archive(source=PAGE, metadata=json.dumps({'title': 'Example', 'uuid': value}).encode())
            for label, before, after in (('before', different, matching), ('after', matching, different),
                                         ('both', different, different)):
                with self.subTest(value=value, side=label), self.assertRaisesRegex(
                        ValueError, '^Unexpected archive project identity$'):
                    tool.inspect_browser_capture(json.dumps(browser_capture(before, after, version='0.26.0')).encode())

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


class BrowserSavedNodeControlTests(unittest.TestCase):
    BOARD = b'{"type":"DOCHEAD"}||{"docType":"BOARD","uuid":"board-1"}|\n'
    SCH = b'{"type":"DOCHEAD"}||{"docType":"SCH","uuid":"schematic-1"}|\n'
    BOARD_META = b'{"type":"META","id":"META"}||{"board":"board-1"}|\n'
    PAGE_META = b'{"type":"META","id":"META"}||{"schematic":"schematic-1"}|\n'
    PCB = b'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"pcb-1"}|\n'
    WIRE = b'{"type":"WIRE","id":"wire-1"}||{"net":"fixture-private-net"}|\n'
    TRACE = b'{"type":"LINE","id":"trace-1"}||{"layerId":1}|\n'

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.paths = [self.root / f'capture-{i}.json' for i in range(4)]
        self.source = (self.BOARD + self.SCH + self.BOARD_META + PAGE + self.PAGE_META + self.WIRE
                       + self.PCB + self.BOARD_META + self.TRACE)
        self.node_a = archive(source=self.source)
        self.node_b = archive(source=self.source.replace(self.TRACE, self.TRACE.replace(b'1}', b'2}')))

    @staticmethod
    def repack(raw):
        container = io.BytesIO(raw)
        with zipfile.ZipFile(container, 'a') as z:
            z.comment = b'different container, same member bytes'
        return container.getvalue()

    def write_captures(self, *archives, version='0.23.0'):
        captures = [browser_capture(raw, raw, version=version) for raw in archives]
        for path, capture in zip(self.paths, captures, strict=True):
            path.write_bytes(json.dumps(capture).encode())
        return captures

    def check_control(self, project='project-1', page='page-1', pcb='pcb-1'):
        return tool._browser_saved_node_control(self.paths, project, page, pcb)

    def test_stable_reopen_and_either_expected_document_can_distinguish_nodes(self):
        repacked_a = self.repack(self.node_a)
        for changed in ('schematic', 'pcb'):
            with self.subTest(changed=changed):
                node_b = self.node_b if changed == 'pcb' else archive(
                    source=self.source.replace(b'private-net', b'alt-net'))
                self.write_captures(self.node_a, repacked_a, node_b, node_b)
                before = [path.read_bytes() for path in self.paths]
                result = self.check_control()
                self.assertEqual(result['state'], 'candidate-checked')
                self.assertEqual(result['archive_board_link'], 'matching-declarations')
                self.assertEqual(result['revision_authority'], 'unknown')
                self.assertEqual(result['fresh_readback'], 'not-verified')
                self.assertIs(result['engineering_verified'], False)
                for within in ('node_a', 'node_b'):
                    for field in ('archive_member_inventory_equal', 'schematic_payloads_equal',
                                  'pcb_payloads_equal', 'enet_bytes_equal'):
                        self.assertIs(result[within][field], True)
                between = result['between_nodes']
                self.assertIs(between['archive_member_inventory_equal'], False)
                self.assertIs(between['schematic_payloads_equal'], changed == 'pcb')
                self.assertIs(between['pcb_payloads_equal'], changed == 'schematic')
                self.assertIs(between['enet_bytes_equal'], True)
                self.assertNotIn('fixture-private-net', json.dumps(result))
                self.assertEqual([path.read_bytes() for path in self.paths], before)
                self.assertCountEqual(self.root.iterdir(), self.paths)

    def test_zip_metadata_header_or_enet_only_delta_does_not_distinguish_design(self):
        variants = {
            'zip-comment': self.repack(self.node_a),
            'project-metadata': archive(metadata=b'{"title":"Other"}', source=self.source),
            'document-header': archive(source=self.source.replace(b'page-1"}', b'page-1","version":2}')),
            'enet-only': self.node_a,
        }
        for change, node_b in variants.items():
            with self.subTest(change=change):
                self.write_captures(self.node_a, self.node_a, node_b, node_b)
                if change == 'enet-only':
                    capture = browser_capture(node_b, node_b, version='0.23.0', enet_data={
                        'projectId': 'project-1', 'components': {'other-uid': {}}})
                    for path in self.paths[2:]:
                        path.write_bytes(json.dumps(capture).encode())
                result = self.check_control()
                self.assertEqual(result['state'], 'blocked')
                between = result['between_nodes']
                self.assertIs(between['archive_member_inventory_equal'], change in ('zip-comment', 'enet-only'))
                self.assertIs(between['schematic_payloads_equal'], True)
                self.assertIs(between['pcb_payloads_equal'], True)
                self.assertIs(between['enet_bytes_equal'], change != 'enet-only')

    def test_reopen_drift_is_blocked_even_with_distinguishable_documents(self):
        self.write_captures(self.node_a, self.node_a, self.node_b, self.node_b)
        capture = browser_capture(self.node_a, self.node_a, version='0.23.0', enet_data={
            'projectId': 'project-1', 'components': {'changed-on-reopen': {}}})
        self.paths[1].write_bytes(json.dumps(capture).encode())
        result = self.check_control()
        self.assertEqual(result['state'], 'blocked')
        self.assertIs(result['node_a']['archive_member_inventory_equal'], True)
        self.assertIs(result['node_a']['enet_bytes_equal'], False)
        self.assertIs(result['node_b']['enet_bytes_equal'], True)
        self.assertIs(result['between_nodes']['pcb_payloads_equal'], False)

        self.write_captures(self.node_a, self.node_a, self.node_b, self.node_a)
        result = self.check_control()
        self.assertEqual(result['state'], 'blocked')
        self.assertIs(result['node_a']['archive_member_inventory_equal'], True)
        self.assertIs(result['node_b']['archive_member_inventory_equal'], False)
        self.assertIs(result['node_b']['pcb_payloads_equal'], False)

    def test_history_and_tombstones_do_not_establish_design_difference(self):
        original = self.source
        tombstone = b'{"type":"ATTR","id":"removed"}|||\n'
        for extra, blocker in (
            (b'{"type":"EDIT_HEAD","id":"history"}||{"ticket":10}|\n', 'unsupported-selected-design-records'),
            (b'{"type":"DELETE_DOC","id":"delete"}||{"isDelete":true}|\n', 'unsupported-selected-design-records'),
            (tombstone, 'no-selected-live-design-payload-difference'),
            (self.TRACE.replace(b'||{"layerId":1}|', b'|||'), 'unsupported-selected-design-records'),
            (b'{"type":"LINE","id":"new"}||null|\n', 'unsupported-selected-design-records'),
            (b'{"type":"LINE","id":"new"}||[]|\n', 'unsupported-selected-design-records'),
        ):
            with self.subTest(extra=extra):
                node_b = archive(source=original + extra)
                self.write_captures(self.node_a, self.node_a, node_b, node_b)
                result = self.check_control()
                self.assertEqual(result['state'], 'blocked')
                self.assertIn(blocker, result['blockers'])
                self.assertIs(result['between_nodes']['pcb_payloads_equal'], False)

        node_a = archive(source=original + tombstone)
        node_b = archive(source=original.replace(self.TRACE, self.TRACE.replace(b'1}', b'2}')) + tombstone)
        self.write_captures(node_a, node_a, node_b, node_b)
        self.assertEqual(self.check_control()['state'], 'candidate-checked')

    def test_all_captures_require_bound_ids_valid_stamps_and_one_pcb(self):
        for identities in ({'project': 'wrong-project'}, {'page': 'wrong-page'}, {'pcb': 'wrong-pcb'}):
            with self.subTest(identities=identities), self.assertRaises(ValueError):
                self.write_captures(self.node_a, self.node_a, self.node_b, self.node_b)
                self.check_control(**identities)

        complete_source = self.source
        for source in (
            PAGE + self.WIRE,
            complete_source + self.PCB,
            complete_source + self.PCB.replace(b'"PCB"', b'"SYMBOL"'),
        ):
            with self.subTest(source=source), self.assertRaises(ValueError):
                invalid = archive(source=source)
                self.write_captures(self.node_a, self.node_a, self.node_b, invalid)
                self.check_control()

        captures = self.write_captures(self.node_a, self.node_a, self.node_b, self.node_b)
        captures[-1]['receipt']['archive_after']['sha256'] = '0' * 64
        self.paths[-1].write_bytes(json.dumps(captures[-1]).encode())
        with self.assertRaisesRegex(ValueError, 'digest mismatch'):
            self.check_control()

        self.write_captures(self.node_a, self.node_a, self.node_b, self.node_b)
        duplicate = [self.paths[0], self.paths[0], *self.paths[2:]]
        with self.assertRaises(ValueError):
            tool._browser_saved_node_control(duplicate, 'project-1', 'page-1', 'pcb-1')

    def test_saved_node_control_checks_archive_project_identity_and_keeps_legacy_absence(self):
        metadata = b'{"title":"Example","uuid":"project-1"}'
        source_b = self.source.replace(self.TRACE, self.TRACE.replace(b'1}', b'2}'))
        matching_a = archive(source=self.source, metadata=metadata)
        matching_b = archive(source=source_b, metadata=metadata)
        legacy_b = archive(source=source_b)
        wrong_b = archive(source=source_b, metadata=b'{"title":"Example","uuid":"another-project"}')
        for label, b in (('matching', matching_b), ('legacy without UUID', legacy_b)):
            with self.subTest(b=label):
                self.write_captures(matching_a, matching_a, b, b, version='0.26.0')
                result = self.check_control()
                self.assertEqual(result['state'], 'candidate-checked')
                self.assertEqual(result['blockers'], [])
                self.assertFalse(result['between_nodes']['pcb_payloads_equal'])

        self.write_captures(matching_a, matching_a, wrong_b, wrong_b, version='0.26.0')
        with self.assertRaisesRegex(ValueError, '^Unexpected archive project identity$'):
            self.check_control()

    def test_mixed_extension_versions_and_netlist_apis_are_rejected(self):
        captures = self.write_captures(self.node_a, self.node_a, self.node_b, self.node_b)
        captures[-1]['receipt']['extension_version'] = '0.22.0'
        self.paths[-1].write_bytes(json.dumps(captures[-1]).encode())
        with self.assertRaisesRegex(ValueError, 'extension version'):
            self.check_control()

        captures = self.write_captures(self.node_a, self.node_a, self.node_b, self.node_b)
        for path, capture in zip(self.paths[2:], captures[2:], strict=True):
            capture['receipt']['schematic_netlist']['api'] = 'sch_Netlist.getNetlist'
            path.write_bytes(json.dumps(capture).encode())
        result = self.check_control()
        self.assertEqual(result['state'], 'blocked')
        self.assertIs(result['node_b']['enet_api_equal'], True)
        self.assertIs(result['between_nodes']['enet_api_equal'], False)

    def test_board_chain_is_required_in_every_supported_browser_version(self):
        wrong_pcb_board = self.source.replace(self.PCB + self.BOARD_META,
                                              self.PCB + self.BOARD_META.replace(b'board-1', b'board-2'))
        wrong_pcb_board += self.BOARD.replace(b'board-1', b'board-2')
        missing_page_link = self.source.replace(self.PAGE_META, b'')
        ambiguous_page_link = self.source.replace(self.PAGE_META, self.PAGE_META * 2)
        changed_board = self.source.replace(b'board-1', b'board-2')
        other_pcb = self.PCB.replace(b'pcb-1', b'unselected-pcb') + self.TRACE
        node_b = archive(source=self.source.replace(b'private-net', b'alt-net') + other_pcb)
        for version in tool.BROWSER_ARCHIVE_LIMITS:
            with self.subTest(version=version):
                self.write_captures(self.node_a, self.node_a, node_b, self.repack(node_b), version=version)
                self.assertEqual(self.check_control()['state'], 'candidate-checked')
                for source, error in (
                    (wrong_pcb_board, 'belong to different boards'),
                    (missing_page_link, 'archive board link'),
                    (ambiguous_page_link, 'archive board link'),
                    (changed_board, 'board changed between observations'),
                ):
                    with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                        invalid = archive(source=source)
                        self.write_captures(self.node_a, self.node_a, invalid, invalid, version=version)
                        self.check_control()

    def test_cli_saved_node_control_exit_states_leave_original_files_untouched(self):
        command = [
            sys.executable, str(ROOT/'scripts/epro2_source.py'), '--browser-saved-node-control',
            *map(str, self.paths), '--expected-project', 'project-1', '--expected-page', 'page-1',
            '--expected-pcb', 'pcb-1',
        ]
        for node_b, status, state in ((self.node_b, 0, 'candidate-checked'),
                                      (self.node_a, 3, 'blocked')):
            with self.subTest(state=state):
                self.write_captures(self.node_a, self.node_a, node_b, node_b)
                before = [path.read_bytes() for path in self.paths]
                run = subprocess.run(command, capture_output=True, text=True, timeout=15)
                self.assertEqual(run.returncode, status, run.stderr)
                self.assertEqual(json.loads(run.stdout)['state'], state)
                self.assertEqual(run.stderr, '')
                self.assertEqual([path.read_bytes() for path in self.paths], before)
                self.assertCountEqual(self.root.iterdir(), self.paths)

    def test_last_capture_reread_rejects_an_input_changed_during_inspection(self):
        self.write_captures(self.node_a, self.node_a, self.node_b, self.node_b)
        last_read = tool._read_browser_capture

        def read_and_change(path):
            result = last_read(path)
            if path == self.paths[-1]:
                self.paths[0].write_bytes(b'changed after the first read')
            return result

        with (patch.object(tool, '_read_browser_capture', side_effect=read_and_change),
              self.assertRaisesRegex(ValueError, 'changed during inspection')):
            self.check_control()

class NativeSavedNodeControlTests(unittest.TestCase):
    BOARD = b'{"type":"DOCHEAD"}||{"docType":"BOARD","uuid":"board-1"}|\n'
    SCH = b'{"type":"DOCHEAD"}||{"docType":"SCH","uuid":"schematic-1"}|\n'
    BOARD_META = b'{"type":"META","id":"META"}||{"board":"board-1"}|\n'
    PAGE_META = b'{"type":"META","id":"META"}||{"schematic":"schematic-1","title":"Design"}|\n'

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.paths = [self.root / f'{position}.{suffix}'
                      for position in ('a-first', 'a-reopen', 'b-first', 'b-reopen')
                      for suffix in ('epro2', 'enet')]
        self.node_a = (self.BOARD + self.SCH + self.BOARD_META + PAGE + self.PAGE_META
                       + BrowserSavedNodeControlTests.WIRE + BrowserSavedNodeControlTests.PCB + self.BOARD_META)
        trace = BrowserSavedNodeControlTests.TRACE
        self.node_b = self.node_a + trace.replace(b'1}', b'2}')
        self.node_a += trace
        self.enet = json.dumps({
            'version': '2.0.0', 'projectId': 'project-1',
            'components': {'private-part': {
                'props': {'Designator': 'R1', 'Unique ID': 'private-part'},
                'pinInfoMap': {'1': {'name': '1', 'number': '1', 'net': 'GND'}},
            }},
        }).encode()

    def write_pairs(self, archives, nets=None):
        if nets is None:
            nets = [self.enet] * 4
        for archive_path, enet_path, raw_archive, raw_enet in zip(
                self.paths[::2], self.paths[1::2], archives, nets, strict=True):
            archive_path.write_bytes(raw_archive)
            enet_path.write_bytes(raw_enet)

    def check_control(self, paths=None, project='project-1', page='page-1', pcb='pcb-1'):
        return tool._native_saved_node_control(self.paths if paths is None else paths, project, page, pcb)

    def control_cli_command(self, pcb_evidence=None, manifest=None):
        command = [str(ROOT/'scripts/epro2_source.py'), '--native-saved-node-control', *map(str, self.paths),
                   '--expected-project', 'project-1', '--expected-page', 'page-1', '--expected-pcb', 'pcb-1']
        if pcb_evidence is not None:
            command.extend(['--pcb-evidence', *map(str, pcb_evidence)])
        if manifest is not None:
            command.extend(['--native-slot-manifest', str(manifest)])
        return command

    def run_control_cli(self, pcb_evidence=None, manifest=None):
        stdout, stderr = io.StringIO(), io.StringIO()
        with (patch.object(sys, 'argv', self.control_cli_command(pcb_evidence, manifest)),
              redirect_stdout(stdout), redirect_stderr(stderr)):
            result = tool.main()
        return result, stdout.getvalue(), stderr.getvalue()

    def assert_control_cli_error(self, result, path, phase):
        code, stdout, stderr = result
        self.assertEqual(code, 1)
        self.assertEqual(stdout, '')
        error = json.loads(stderr)
        self.assertIsInstance(error['error'], str)
        self.assertTrue(error['error'])
        self.assertEqual(error['capture_slot'], path.stem)
        artifacts = {'.epro2': 'archive', '.enet': 'enet', '.ipc': 'ipc', '.json': 'typed-pads'}
        self.assertEqual(error['artifact'], artifacts[path.suffix])
        self.assertEqual(error['phase'], phase)
        self.assertNotIn(str(self.root), str(error))
        self.assertNotIn('private-part', stderr)
        return error

    def write_pcb_evidence(self, *, with_repeat=False):
        coordinates = ((0, 0), (10, 0), (0, 10))
        component = 'part-1'
        uid = 'private-part'
        pad_exports = [(str(index), f'pad-{index}', *position)
                       for index, position in enumerate(coordinates, 1)]
        if with_repeat:
            pad_exports.extend([('4', 'pad-4', 10, 10), ('1', 'pad-5', 20, 0)])
        pcb_declarations = self.row('COMPONENT', {}, id=component)
        pcb_declarations += self.row('ATTR', dict(parentId=component, key='Designator', value='R1'), id='ref-r1')
        pcb_declarations += b''.join(
            self.row('PAD_NET', {'padNet': 'GND'}, id=json.dumps(['PAD_NET', component, number, local]))
            for number, local, _, _ in pad_exports
        )
        node_a, node_b = (archive(source=source + pcb_declarations, metadata=b'{"uuid":"project-1","title":"Example"}')
                          for source in (self.node_a, self.node_b))
        enet = json.loads(self.enet)
        enet['components'][uid]['pinInfoMap'] = {
            number: dict(name=number, number=number, net='GND') for number, _, _, _ in pad_exports
        }
        self.write_pairs((node_a, node_a, node_b, node_b), [json.dumps(enet).encode()] * 4)
        context = dict(documentType='pcb', documentUuid='pcb-1', projectUuid='project-1', tabId='pcb-1@project-1')
        evidence = []
        for slot, archive_path in enumerate(self.paths[::2]):
            ipc_path, typed_path = (archive_path.with_suffix(suffix) for suffix in ('.ipc', '.json'))
            ipc_lines = [f'C  Sample {slot}', 'P  UNITS CUST 0']
            pads = []
            for pin, local, x, y in pad_exports:
                ix, iy = 100 + 10 * x, 200 + 10 * y
                ipc_lines.append(f'327{"GND":<14}   {"R1":<6}-{pin:<4}       A01X{ix:+07d}Y{iy:+07d}')
                pads.append(dict(primitiveId=component + local, padNumber=pin, net='GND', x=x, y=y))
            ipc_path.write_bytes('\n'.join([*ipc_lines, '999', '']).encode())
            coverage = dict(available=1, failed=0, geometryAvailable=len(pads), geometryUnavailable=0,
                            notRequested=0, observed=len(pads), requested=True, serialized=len(pads), unavailable=0)
            typed = dict(version='v1', type='response', ok=True, id=f'capture-{slot}', windowId=f'window-{slot}',
                         seq=slot + 1, seqAbandoned=0, mutationContextAvailable=True, context=context,
                         mutationContext=context, result=dict(count=1, partial=False, incomplete=False,
                             coverage={'pads': coverage}, components=[dict(primitiveId=component, designator='R1',
                                 uniqueId=uid, padFailures=[], pads=pads[::-1] if slot % 2 else pads)]))
            typed_path.write_bytes(json.dumps(typed).encode())
            evidence.extend((ipc_path, typed_path))
        return evidence

    def test_cli_native_slot_manifest_binds_all_originals_and_preserves_authority(self):
        evidence = self.write_pcb_evidence()
        manifest_path = self.root / 'manifest.json'
        entries = {}
        for index, (archive_path, enet_path, ipc_path, pads_path) in enumerate(
                zip(self.paths[::2], self.paths[1::2], evidence[::2], evidence[1::2])):
            artifacts = {}
            for kind, path in zip(('archive', 'enet', 'ipc', 'typed-pads'),
                                  (archive_path, enet_path, ipc_path, pads_path)):
                raw = path.read_bytes()
                artifacts[kind] = dict(bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())
            entries[archive_path.stem] = dict(node_id='A' if index < 2 else 'B', artifacts=artifacts)
        manifest = dict(schema_version=1, project_id='project-1', page_id='page-1', pcb_id='pcb-1', slots=entries)
        raw = json.dumps(manifest).encode()
        manifest_path.write_bytes(raw)
        code, stdout, stderr = self.run_control_cli(evidence, manifest_path)
        self.assertEqual(code, 0, stderr)
        report = json.loads(stdout)
        self.assertEqual(report.pop('native_slot_manifest'),
                         dict(schema_version=1, bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest()))
        self.assertEqual(report, json.loads(self.run_control_cli(evidence)[1]))
        self.assertEqual(report['revision_authority'], 'unknown')
        self.assertEqual(report['input_binding'], 'caller-supplied-files')
        for slot, entry in entries.items():
            for artifact, stamp in entry['artifacts'].items():
                with self.subTest(slot=slot, artifact=artifact):
                    original = stamp['sha256']
                    stamp['sha256'] = ('1' if original.startswith('0') else '0') + original[1:]
                    manifest_path.write_text(json.dumps(manifest), encoding='utf-8')
                    stamp['sha256'] = original
                    code, stdout, stderr = self.run_control_cli(evidence, manifest_path)
                    self.assertEqual((code, stdout), (1, ''))
                    self.assertEqual(json.loads(stderr), dict(
                        error='Native input differs from manifest artifact stamp',
                        capture_slot=slot, artifact=artifact, phase='manifest'))
        invalid_manifests = (
            raw.replace(b'"schema_version": 1', b'"schema_version": true'),
            raw.replace(b'"schema_version": 1', b'"schema_version": 1, "schema_version": 1'),
            raw.replace(b'"page-1"', b'"page-2"'),
            raw.replace(b'"node_id": "B"', b'"node_id": "A"'),
            raw.replace(b'"b-reopen"', b'"extra-slot"'),
            raw + b' ' * tool.MAX_NATIVE_SLOT_MANIFEST,
        )
        for invalid in invalid_manifests:
            with self.subTest(prefix=invalid[:100]):
                manifest_path.write_bytes(invalid)
                code, stdout, stderr = self.run_control_cli(evidence, manifest_path)
                self.assertEqual((code, stdout), (1, ''))
                self.assertEqual(json.loads(stderr)['artifact'], 'manifest')
        with self.assertRaises(SystemExit) as error:
            self.run_control_cli(manifest=manifest_path)
        self.assertEqual(error.exception.code, 2)

    def test_cli_accepts_repeat_ipc_body_and_sorted_pad_observations_from_all_four_slots(self):
        import compare_jlceda_archive_records as records

        evidence = self.write_pcb_evidence()
        originals = [*self.paths, *evidence]
        before = [path.read_bytes() for path in originals]
        with patch.object(records, 'read', wraps=records.read) as read:
            code, stdout, stderr = self.run_control_cli(evidence)
        self.assertEqual(code, 0, stderr)
        self.assertEqual(stderr, '')
        report = json.loads(stdout)
        self.assertEqual(report['state'], 'candidate-checked')
        self.assertEqual(report['blockers'], [])
        self.assertEqual(report['input_binding'], 'caller-supplied-files')
        self.assertEqual(report['revision_authority'], 'unknown')
        self.assertEqual(report['fresh_readback'], 'not-verified')
        self.assertIs(report['engineering_verified'], False)
        for group in ('node_a', 'node_b', 'between_nodes'):
            observed = report[group]
            self.assertIs(observed['ipc_bytes_equal'], False)
            self.assertIs(observed['ipc_body_equal'], True)
            self.assertIs(observed['typed_pad_bytes_equal'], False)
            self.assertIs(observed['typed_pad_observation_equal'], True)
        self.assertIs(report['between_nodes']['pcb_payloads_equal'], False)
        for capture, ipc_path, typed_path in zip(report['captures'], evidence[::2], evidence[1::2], strict=True):
            evidence_report = capture['pcb_evidence']
            self.assertEqual(evidence_report['state'], 'candidate-checked')
            self.assertEqual(evidence_report['comparison']['unique_pairs'], 3)
            self.assertEqual(evidence_report['ipc_document_binding'], 'unverified')
            self.assertEqual(evidence_report['common_revision'], 'unknown')
            for key, path in (('ipc', ipc_path), ('typed_pads', typed_path)):
                self.assertEqual(evidence_report[key]['sha256'], hashlib.sha256(path.read_bytes()).hexdigest())
            archive_evidence = capture['archive_pad_evidence']
            self.assertEqual(archive_evidence['kind'], 'jlceda-archive-pad-check')
            self.assertEqual(archive_evidence['state'], 'candidate-checked')
            self.assertEqual(archive_evidence['blockers'], [])
            self.assertEqual(archive_evidence['comparison'], {'equal_named': 3})
            self.assertEqual(archive_evidence['difference_samples'], [])
            self.assertEqual(archive_evidence['archive']['sha256'], capture['archive']['sha256'])
            self.assertEqual(archive_evidence['typed_pads']['sha256'], evidence_report['typed_pads']['sha256'])
            self.assertEqual(archive_evidence['common_revision'], 'unknown')
            self.assertIs(archive_evidence['engineering_verified'], False)
            enet_evidence = capture['enet_pad_evidence']
            self.assertEqual(enet_evidence['kind'], 'jlceda-enet-pad-check')
            self.assertEqual(enet_evidence['state'], 'candidate-checked')
            self.assertEqual(enet_evidence['blockers'], [])
            self.assertEqual(enet_evidence['comparison']['equal_named_keys'], 3)
            self.assertEqual(enet_evidence['difference_samples'], [])
            self.assertEqual(enet_evidence['common_revision'], 'unknown')
            self.assertEqual(enet_evidence['physical_mapping'], 'not-verified')
        accessed = [args[0] for args, _ in read.call_args_list]
        self.assertCountEqual(accessed, originals * 2)
        separate_process = subprocess.run([sys.executable, *self.control_cli_command(evidence)],
                                          capture_output=True, text=True, timeout=15)
        self.assertEqual(separate_process.returncode, 0, separate_process.stderr)
        self.assertEqual(separate_process.stderr, '')
        self.assertEqual(json.loads(separate_process.stdout), report)
        self.assertEqual([path.read_bytes() for path in originals], before)
        self.assertCountEqual(self.root.iterdir(), originals)

    def test_cli_blocks_valid_per_slot_evidence_when_ipc_body_or_typed_observation_drifts(self):
        for artifact in ('ipc', 'typed-pads'):
            with self.subTest(artifact=artifact):
                evidence = self.write_pcb_evidence()
                ipc, typed = evidence[2:4]
                if artifact == 'ipc':
                    original = ipc.read_bytes()
                    changed = original.replace(b'X+000200', b'X+000201')
                    self.assertNotEqual(changed, original)
                    ipc.write_bytes(changed)
                else:
                    packet = json.loads(typed.read_bytes())
                    packet['result']['components'][0]['pads'][0]['x'] += 0.1
                    typed.write_bytes(json.dumps(packet).encode())
                code, stdout, stderr = self.run_control_cli(evidence)
                self.assertEqual(code, 3, stderr)
                self.assertEqual(stderr, '')
                report = json.loads(stdout)
                self.assertEqual(report['state'], 'blocked')
                self.assertEqual(report['blockers'], ['node-a-pcb-repeat-mismatch'])
                self.assertIs(report['node_a']['ipc_body_equal'], artifact != 'ipc')
                self.assertIs(report['node_a']['typed_pad_observation_equal'], artifact != 'typed-pads')
                self.assertEqual(report['captures'][1]['pcb_evidence']['state'], 'candidate-checked')
                self.assertEqual(report['captures'][1]['archive_pad_evidence']['state'], 'candidate-checked')

    def test_cli_blocks_each_ipc_typed_conflict_even_when_node_b_reopen_is_stable(self):
        evidence = self.write_pcb_evidence()
        for path in (evidence[4], evidence[6]):
            raw = path.read_bytes()
            changed = raw.replace(b'327GND', b'327VCC')
            self.assertNotEqual(changed, raw)
            path.write_bytes(changed)
        code, stdout, stderr = self.run_control_cli(evidence)
        self.assertEqual(code, 3, stderr)
        self.assertEqual(stderr, '')
        report = json.loads(stdout)
        self.assertEqual(report['state'], 'blocked')
        self.assertEqual(report['blockers'], ['b-first-ipc-pad-comparison-blocked', 'b-reopen-ipc-pad-comparison-blocked'])
        self.assertIs(report['node_b']['ipc_body_equal'], True)
        self.assertIs(report['node_b']['typed_pad_observation_equal'], True)
        for capture in report['captures'][2:]:
            self.assertEqual(capture['pcb_evidence']['blockers'], ['conflicting_named_nets'])
            self.assertEqual(capture['archive_pad_evidence']['state'], 'candidate-checked')

    def test_cli_blocks_a_stable_ipc_and_typed_pair_that_disagrees_with_the_archive(self):
        evidence = self.write_pcb_evidence()
        foreign_net = 'PRIVATE_NET_B'
        foreign_pad = 'part-1private-other-pad'
        for enet_path, ipc_path, typed_path in zip(self.paths[5::2], evidence[4::2], evidence[5::2], strict=True):
            raw = ipc_path.read_bytes()
            changed = raw.replace(b'R1    -3', b'R1    -4', 1)
            self.assertNotEqual(changed, raw)
            with_foreign_net = changed.replace(f'327{"GND":<14}'.encode(), f'327{foreign_net:<14}'.encode(), 1)
            self.assertNotEqual(with_foreign_net, changed)
            ipc_path.write_bytes(with_foreign_net)

            packet = json.loads(typed_path.read_bytes())
            pads = {pad['padNumber']: pad for pad in packet['result']['components'][0]['pads']}
            pads['1']['net'] = foreign_net
            pads['2']['primitiveId'] = foreign_pad
            pads['3']['padNumber'] = '4'
            typed_path.write_bytes(json.dumps(packet).encode())

            netlist = json.loads(enet_path.read_bytes())
            pins = netlist['components']['private-part']['pinInfoMap']
            pins['1']['net'] = foreign_net
            pins['4'] = dict(pins.pop('3'), name='4', number='4')
            enet_path.write_bytes(json.dumps(netlist).encode())

        originals = [*self.paths, *evidence]
        before = [path.read_bytes() for path in originals]
        code, stdout, stderr = self.run_control_cli(evidence)
        self.assertEqual(code, 3, stderr)
        self.assertEqual(stderr, '')
        report = json.loads(stdout)
        self.assertEqual(report['state'], 'blocked')
        self.assertEqual(report['blockers'], [
            'b-first-archive-pad-comparison-blocked', 'b-reopen-archive-pad-comparison-blocked',
        ])
        self.assertEqual(report['revision_authority'], 'unknown')
        self.assertIs(report['node_b']['ipc_body_equal'], True)
        self.assertIs(report['node_b']['typed_pad_observation_equal'], True)
        for capture in report['captures'][:2]:
            self.assertEqual(capture['archive_pad_evidence']['state'], 'candidate-checked')
        for capture in report['captures'][2:]:
            self.assertEqual(capture['pcb_evidence']['state'], 'candidate-checked')
            self.assertEqual(capture['pcb_evidence']['comparison']['equal_named_nets'], 3)
            self.assertEqual(capture['enet_pad_evidence']['state'], 'candidate-checked')
            archive_evidence = capture['archive_pad_evidence']
            self.assertEqual(archive_evidence['state'], 'blocked')
            self.assertEqual(archive_evidence['comparison'], {
                'net_mismatch': 1, 'only_archive': 1, 'only_typed': 1, 'address_mismatch': 1,
            })
            self.assertCountEqual([sample['state'] for sample in archive_evidence['difference_samples']],
                                  archive_evidence['comparison'].keys())
            self.assertEqual(archive_evidence['common_revision'], 'unknown')
        for private_value in (foreign_net, foreign_pad, 'part-1pad-1', 'GND', str(self.root)):
            self.assertNotIn(private_value, stdout)
        self.assertEqual([path.read_bytes() for path in originals], before)
        self.assertCountEqual(self.root.iterdir(), originals)

    def test_cli_blocks_enet_net_mismatch_even_when_ipc_and_archive_agree(self):
        evidence = self.write_pcb_evidence()
        foreign_net = 'private-enet-net'
        for path in self.paths[5::2]:
            enet = json.loads(path.read_bytes())
            enet['components']['private-part']['pinInfoMap']['2']['net'] = foreign_net
            path.write_bytes(json.dumps(enet).encode())

        originals = [*self.paths, *evidence]
        before = [path.read_bytes() for path in originals]
        code, stdout, stderr = self.run_control_cli(evidence)
        self.assertEqual(code, 3, stderr)
        self.assertEqual(stderr, '')
        report = json.loads(stdout)
        self.assertEqual(report['state'], 'blocked')
        self.assertEqual(report['blockers'], ['b-first-enet-pad-comparison-blocked', 'b-reopen-enet-pad-comparison-blocked'])
        self.assertIs(report['node_b']['enet_bytes_equal'], True)
        for capture in report['captures'][2:]:
            self.assertEqual(capture['pcb_evidence']['state'], 'candidate-checked')
            self.assertEqual(capture['archive_pad_evidence']['state'], 'candidate-checked')
            observed = capture['enet_pad_evidence']
            self.assertEqual(observed['state'], 'blocked')
            self.assertEqual(observed['blockers'], ['conflicting_named_nets'])
            self.assertEqual(observed['comparison']['equal_named_keys'], 2)
            self.assertEqual(observed['comparison']['conflicting_named_nets'], 1)
            self.assertEqual(observed['difference_samples'], [dict(state='conflicting_named_nets',
                enet=dict(component_index=1, pin_index=2), typed=[dict(component_index=1, pad_index=2)])])
            self.assertEqual(observed['common_revision'], 'unknown')
        for content in (foreign_net, 'private-part', 'GND', str(self.root)):
            self.assertNotIn(content, stdout)
        self.assertEqual([path.read_bytes() for path in originals], before)
        self.assertCountEqual(self.root.iterdir(), originals)

    def test_cli_blocks_missing_or_duplicate_typed_component_uids_without_pairing(self):
        for uid_state in ('missing_typed_uids', 'duplicate_typed_uids'):
            with self.subTest(uid_state=uid_state):
                evidence = self.write_pcb_evidence()
                for archive_path, typed_path in zip(self.paths[4::2], evidence[5::2], strict=True):
                    packet = json.loads(typed_path.read_bytes())
                    result = packet['result']
                    if uid_state == 'missing_typed_uids':
                        result['components'][0].pop('uniqueId')
                    else:
                        result['components'].append(dict(primitiveId='part-2', designator='R2', uniqueId='private-part',
                                                         padFailures=[], pads=[]))
                        result['count'] = result['coverage']['pads']['available'] = 2
                        _, source = tool.inspect_bytes(archive_path.read_bytes())
                        source += self.row('COMPONENT', {}, id='part-2')
                        source += self.row('ATTR', dict(parentId='part-2', key='Designator', value='R2'), id='ref-r2')
                        archive_path.write_bytes(archive(source=source, metadata=b'{"uuid":"project-1","title":"Example"}'))
                    typed_path.write_bytes(json.dumps(packet).encode())

                code, stdout, stderr = self.run_control_cli(evidence)
                self.assertEqual(code, 3, stderr)
                self.assertEqual(stderr, '')
                report = json.loads(stdout)
                self.assertEqual(report['blockers'], [
                    'b-first-enet-pad-comparison-blocked', 'b-reopen-enet-pad-comparison-blocked',
                ])
                for capture in report['captures'][2:]:
                    self.assertEqual(capture['pcb_evidence']['state'], 'candidate-checked')
                    self.assertEqual(capture['archive_pad_evidence']['state'], 'candidate-checked')
                    observed = capture['enet_pad_evidence']
                    self.assertEqual(observed['state'], 'blocked')
                    self.assertIn(uid_state, observed['blockers'])
                    self.assertEqual(observed['comparison'][uid_state], 1)
                    self.assertEqual(observed['comparison']['equal_named_keys'], 0)
                    self.assertEqual(observed['comparison']['eligible_typed_keys'], 0)
                    indexes = (1,) if uid_state == 'missing_typed_uids' else (1, 2)
                    sample = next(sample for sample in observed['difference_samples'] if sample['state'] == uid_state)
                    self.assertEqual(sample['typed'], [dict(component_index=index) for index in indexes])
                    self.assertNotIn('enet', sample)
                self.assertNotIn('private-part', stdout)

    def test_cli_observation_v1_checks_sixteen_inputs_with_repeated_pads(self):
        evidence = self.write_pcb_evidence(with_repeat=True)
        code, stdout, stderr = self.run_control_cli(evidence)
        self.assertEqual(code, 3, stderr)
        self.assertIn('duplicate_pcb_keys', json.loads(stdout)['captures'][0]['pcb_evidence']['blockers'])
        command = [sys.executable, str(ROOT/'scripts/epro2_source.py'), '--native-saved-node-control',
                   *map(str, self.paths), '--pcb-evidence', *map(str, evidence),
                   '--expected-project', 'project-1', '--expected-page', 'page-1',
                   '--expected-pcb', 'pcb-1', '--observation-v1']
        run = subprocess.run(command, capture_output=True, text=True, timeout=15)
        self.assertEqual(run.returncode, 0, run.stderr)
        report = json.loads(run.stdout)
        self.assertEqual(report['revision_authority'], 'unknown')
        self.assertFalse(report['host_authenticated'])
        for capture in report['captures']:
            ipc = capture['pcb_evidence']
            self.assertEqual(ipc['blockers'], [])
            self.assertEqual(ipc['comparison']['unique_pairs'], 3)
            self.assertEqual(ipc['comparison']['matched_entity_pairs'], 5)
            self.assertEqual(ipc['comparison']['resolved_repeat_pairs'], 2)

    def test_cli_keeps_empty_nc_and_repeated_pad_number_as_unverified_observations(self):
        evidence = self.write_pcb_evidence(with_repeat=True)
        for path in self.paths[1::2]:
            enet = json.loads(path.read_bytes())
            pins = enet['components']['private-part']['pinInfoMap']
            pins['2']['net'], pins['3']['net'] = '', 'N/C'
            path.write_bytes(json.dumps(enet).encode())

        code, stdout, stderr = self.run_control_cli(evidence)
        self.assertEqual(code, 3, stderr)
        self.assertEqual(stderr, '')
        report = json.loads(stdout)
        self.assertEqual(report['state'], 'blocked')
        self.assertEqual(report['blockers'], [f'{path.stem}-ipc-pad-comparison-blocked' for path in self.paths[::2]])
        for capture in report['captures']:
            self.assertEqual(capture['archive_pad_evidence']['state'], 'candidate-checked')
            observed = capture['enet_pad_evidence']
            self.assertEqual(observed['state'], 'candidate-checked')
            self.assertEqual(observed['blockers'], [])
            self.assertEqual(observed['comparison']['equal_named_keys'], 2)
            self.assertEqual(observed['comparison']['unresolved_net_keys'], 2)
            self.assertEqual(observed['comparison']['repeated_typed_pad_keys'], 1)
            self.assertEqual(observed['comparison']['conflicting_named_nets'], 0)
            self.assertEqual(observed['physical_mapping'], 'not-verified')
            self.assertIs(observed['engineering_verified'], False)
            repeated = next(sample for sample in observed['difference_samples'] if sample['state'] == 'repeated_typed_pad_keys')
            self.assertEqual(len(repeated['typed']), 2)

    def test_cli_keeps_stable_one_sided_raw_pin_keys_as_partial_scope(self):
        evidence = self.write_pcb_evidence()
        for path in self.paths[5::2]:
            enet = json.loads(path.read_bytes())
            pins = enet['components']['private-part']['pinInfoMap']
            pins['02'] = dict(pins.pop('2'), name='02', number='02')
            pins['3']['net'] = ''
            path.write_bytes(json.dumps(enet).encode())

        code, stdout, stderr = self.run_control_cli(evidence)
        self.assertEqual(code, 0, stderr)
        self.assertEqual(stderr, '')
        report = json.loads(stdout)
        self.assertEqual(report['state'], 'candidate-checked')
        self.assertEqual(report['blockers'], [])
        self.assertEqual(report['revision_authority'], 'unknown')
        for capture in report['captures'][2:]:
            self.assertEqual(capture['pcb_evidence']['state'], 'candidate-checked')
            self.assertEqual(capture['archive_pad_evidence']['state'], 'candidate-checked')
            observed = capture['enet_pad_evidence']
            self.assertEqual(observed['state'], 'partial')
            self.assertEqual(observed['blockers'], [])
            self.assertCountEqual(observed['scope_gaps'], ('enet_only_keys', 'typed_only_keys'))
            self.assertEqual(observed['comparison']['observed_enet_keys'], 3)
            self.assertEqual(observed['comparison']['eligible_enet_keys'], 3)
            self.assertEqual(observed['comparison']['eligible_typed_keys'], 3)
            self.assertEqual(observed['comparison']['typed_pad_entities'], 3)
            self.assertEqual(observed['comparison']['equal_named_keys'], 1)
            self.assertEqual(observed['comparison']['enet_only_keys'], 1)
            self.assertEqual(observed['comparison']['typed_only_keys'], 1)
            self.assertEqual(observed['comparison']['unresolved_net_keys'], 1)
            self.assertCountEqual([item['state'] for item in observed['difference_samples']],
                                  ('enet_only_keys', 'typed_only_keys', 'unresolved_net_keys'))
            self.assertEqual(observed['physical_mapping'], 'not-verified')

    def test_cli_reports_typed_wrong_pcb_and_refuses_paths_reused_across_artifact_types(self):
        evidence = self.write_pcb_evidence()
        target = evidence[-1]
        packet = json.loads(target.read_bytes())
        for key in ('context', 'mutationContext'):
            packet[key].update(documentUuid='unexpected-private-board', tabId='unexpected-private-board@project-1')
        target.write_bytes(json.dumps(packet).encode())
        result = self.run_control_cli(evidence)
        self.assert_control_cli_error(result, target, 'validate')
        self.assertNotIn('unexpected-private-board', result[2])

        evidence = self.write_pcb_evidence()
        for duplicate in (self.paths[0], evidence[0]):
            with self.subTest(duplicate=duplicate.suffix):
                code, stdout, stderr = self.run_control_cli([*evidence[:-1], duplicate])
                self.assertEqual(code, 1)
                self.assertEqual(stdout, '')
                self.assertIn('Distinct native input files required', json.loads(stderr)['error'])
                self.assertNotIn(str(self.root), stderr)

    def test_cli_requires_explicit_matching_archive_project_for_pcb_evidence_only(self):
        for metadata in (b'{"title":"Example"}', b'{"uuid":"unexpected-private-project","title":"Example"}'):
            with self.subTest(uuid_present=b'uuid' in metadata):
                evidence = self.write_pcb_evidence()
                for path in self.paths[4::2]:
                    _, source = tool.inspect_bytes(path.read_bytes())
                    path.write_bytes(archive(source=source, metadata=metadata))
                result = self.run_control_cli(evidence)
                self.assert_control_cli_error(result, self.paths[4], 'validate')
                self.assertNotIn('unexpected-private-project', result[2])
                if b'uuid' not in metadata:
                    code, stdout, stderr = self.run_control_cli()
                    self.assertEqual(code, 0, stderr)
                    self.assertEqual(json.loads(stdout)['state'], 'candidate-checked')

    def test_cli_locates_reread_drift_for_each_of_the_eight_pcb_inputs(self):
        import compare_jlceda_archive_records as records

        evidence = self.write_pcb_evidence()
        originals = [*self.paths, *evidence]
        before = [path.read_bytes() for path in originals]
        read = records.read
        for target in evidence:
            with self.subTest(slot=target.stem, artifact=target.suffix):
                reads = 0

                def read_with_drift(path, limit):
                    nonlocal reads
                    raw = read(path, limit)
                    if path == target:
                        reads += 1
                        if reads == 2:
                            return raw + b' '
                    return raw

                with patch.object(records, 'read', side_effect=read_with_drift):
                    result = self.run_control_cli(evidence)
                self.assertEqual(reads, 2)
                self.assert_control_cli_error(result, target, 'reread')
        self.assertEqual([path.read_bytes() for path in originals], before)
        self.assertCountEqual(self.root.iterdir(), originals)

    @staticmethod
    def large_archive(source):
        return archive(entries=[('project2.json', b'{"title":"Example"}'), ('design.epru', source),
                                ('IMAGE/fill.bin', b'x' * (tool.MAX_BROWSER_ARCHIVE + 1))])

    def test_repacked_archives_reuse_exact_source_parsing_only_within_one_call(self):
        import audit_jlceda_archive_body as body

        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        repack = BrowserSavedNodeControlTests.repack
        archives = (node_a, repack(node_a), node_b, repack(node_b))
        self.assertEqual(len(set(archives)), 4)
        self.write_pairs(archives)

        with (patch.object(tool, 'inspect_bytes', wraps=tool.inspect_bytes) as inspect_archive,
              patch.object(body, '_documents', wraps=body._documents) as parse_documents):
            first = self.check_control()
            self.assertEqual(first['state'], 'candidate-checked')
            self.assertEqual(inspect_archive.call_args_list, [call(raw) for raw in archives])
            self.assertEqual(parse_documents.call_args_list, [call(self.node_a), call(self.node_b)])

            self.assertEqual(self.check_control(), first)
            self.assertEqual(inspect_archive.call_args_list, [call(raw) for raw in archives] * 2)
            self.assertEqual(parse_documents.call_args_list, [call(self.node_a), call(self.node_b)] * 2)

    def test_byte_identical_files_reuse_work_and_reread_each_path_per_call(self):
        import compare_jlceda_archive_records as records

        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        archives = (node_a, node_a, node_b, node_b)
        self.write_pairs(archives)

        reads_per_call = [call(path, limit) for path, limit in zip(
            self.paths, (tool.MAX_ARCHIVE, tool.MAX_NATIVE_ENET) * 4, strict=True)] * 2
        with (patch.object(records, 'read', wraps=records.read) as read,
              patch.object(tool, 'inspect_bytes', wraps=tool.inspect_bytes) as inspect_archive,
              patch.object(tool, '_native_enet_document', wraps=tool._native_enet_document) as parse_enet):
            first = self.check_control()
            self.assertEqual(first['state'], 'candidate-checked')
            self.assertEqual(inspect_archive.call_args_list, [call(node_a), call(node_b)])
            self.assertEqual(parse_enet.call_args_list, [call(self.enet, 'project-1')])
            self.assertEqual(read.call_args_list, reads_per_call)

            self.assertEqual(self.check_control(), first)
            self.assertEqual(inspect_archive.call_args_list, [call(node_a), call(node_b)] * 2)
            self.assertEqual(parse_enet.call_args_list, [call(self.enet, 'project-1')] * 2)
            self.assertEqual(read.call_args_list, reads_per_call * 2)

        for capture, archive_raw in zip(first['captures'], archives, strict=True):
            for artifact, raw in (('archive', archive_raw), ('enet', self.enet)):
                self.assertEqual(capture[artifact], dict(bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest()))

    def test_byte_identical_reopen_reports_reread_io_failure_for_the_exact_slot(self):
        import compare_jlceda_archive_records as records

        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        self.write_pairs((node_a, node_a, node_b, node_b))
        read = records.read
        for target in self.paths[2:4]:
            with self.subTest(artifact=target.suffix):
                reads = 0

                def fail_reread(path, limit):
                    nonlocal reads
                    if path == target:
                        reads += 1
                        if reads == 2:
                            raise OSError(f'Cannot reread {target}')
                    return read(path, limit)

                with patch.object(records, 'read', side_effect=fail_reread):
                    result = self.run_control_cli()
                self.assertEqual(reads, 2)
                error = self.assert_control_cli_error(result, target, 'reread')
                self.assertEqual(error['error'], 'Cannot access native input file')

    def test_same_length_enet_with_different_bytes_is_parsed_separately(self):
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        changed_enet = self.enet.replace(b'"GND"', b'"VCC"')
        self.assertNotEqual(changed_enet, self.enet)
        self.assertEqual(len(changed_enet), len(self.enet))
        self.write_pairs((node_a, node_a, node_b, node_b), (self.enet, changed_enet, self.enet, self.enet))

        with patch.object(tool, '_native_enet_document', wraps=tool._native_enet_document) as parse_enet:
            result = self.check_control()
        self.assertEqual(parse_enet.call_args_list,
                         [call(raw, 'project-1') for raw in (self.enet, changed_enet, self.enet)])
        self.assertEqual(result['state'], 'blocked')
        self.assertEqual(result['blockers'], ['node-a-repeat-mismatch'])
        self.assertIs(result['node_a']['enet_bytes_equal'], False)
        for capture, raw in zip(result['captures'], (self.enet, changed_enet, self.enet, self.enet), strict=True):
            self.assertEqual(capture['enet'], dict(bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest()))

    def test_observation_fingerprint_retains_exact_original_record_history(self):
        def document(kind, uuid, body, client='0123456789abcdef'):
            head = json.dumps(dict(docType=kind, uuid=uuid, client=client))
            return ('{"type":"DOCHEAD"}||' + head + '|\n' + body).encode()

        digest = tool._full_source_repeat_digest
        old = document('PCB', 'p', '{"type":"LAYER","ticket":1}||{"unknown":0.10000000000000001}|\n')
        new = document('PCB', 'p', '{"type":"LAYER","ticket":2}||{"unknown":0.2}|\n')
        font = document('FONT', 'f', '{"type":"META"}||{}|\n')
        blob = document('BLOB', 'b', '{"type":"META"}||{}|\n')
        source = old + new + font + blob
        drift = (blob + old + new + font).replace(b'0123456789abcdef', b'fedcba9876543210')
        self.assertEqual(digest(source), digest(drift))
        for change in (
            new + old + font + blob,
            source.replace(b'0.10000000000000001', b'0.1'),
            source.replace(b'0.10000000000000001', b'"0.10000000000000001"'),
            source.replace(b'0.10000000000000001', b'["number-token","0.10000000000000001"]'),
            source.replace(b'"ticket":1', b'"ticket":3'),
            source.replace(b'"unknown"', b'"changed"'),
            source.replace(b'"uuid": "p"', b'"uuid": "q"'),
            source.replace(b', "client": "0123456789abcdef"', b''),
        ):
            self.assertNotEqual(digest(source), digest(change))
        with self.assertRaisesRegex(ValueError, 'Invalid DOCHEAD client'):
            digest(source.replace(b'0123456789abcdef', b'0123456789ABCDEZ'))

    def test_observation_repeat_cache_revalidates_client_and_commits_after_success(self):
        def document(client):
            return (json.dumps(dict(type='DOCHEAD')) + '||' +
                    json.dumps(dict(docType='PCB', uuid='p', client=client)) + '|\n' +
                    '{"type":"LAYER"}||{}|\n').encode()

        cache = {}
        digest = tool._full_source_repeat_digest
        first = document('0123456789abcdef')
        first_digest = digest(first, cache)
        cached_rows = cache['rows']
        self.assertTrue(cached_rows)
        self.assertEqual(digest(first, cache), first_digest)
        self.assertIs(cache['rows'][next(iter(cached_rows))], cached_rows[next(iter(cached_rows))])
        with self.assertRaisesRegex(ValueError, 'Invalid DOCHEAD client'):
            digest(document('0123456789ABCDEZ'), cache)
        self.assertEqual(cache['rows'], cached_rows)

    def test_observation_repeat_cache_preserves_order_occurrences_and_exact_payloads(self):
        head = lambda kind, uuid: (b'{"type":"DOCHEAD"}||' +
            json.dumps({'docType': kind, 'uuid': uuid, 'client': '0123456789abcdef'}).encode() + b'|\n')
        rows = (b'{"type":"ROW","id":1}||{"n":0.10,"u":"x","nested":{"v":true}}|\n'
                b'{"type":"ROW","id":1}|||\n'
                b'{"type":"ROW","id":2}||{"n":-0.0,"u":"y"}|\n')
        source = head('PCB', 'p') + rows + head('PCB', 'q') + rows
        cache = {}
        fresh = tool._full_source_repeat_digest(source)
        cached = tool._full_source_repeat_digest(source, cache)
        self.assertEqual(cached, fresh)
        self.assertEqual(tool._full_source_repeat_digest(source, cache), fresh)
        self.assertEqual(len(cache['rows']), 3)
        self.assertEqual(list(cache['rows'].values())[0],
                         (('object', [('id', ('scalar', 1)), ('type', ('scalar', 'ROW'))]),
                          'payload', ('object', [('n', ('number-token', '0.10')),
                                                 ('nested', ('object', [('v', ('scalar', True))])),
                                                 ('u', ('scalar', 'x'))])))
        self.assertEqual(list(cache['rows'].values())[1][1:], ('tombstone', None))
        reordered_rows = rows.splitlines(keepends=True)[::-1]
        reordered = head('PCB', 'p') + b''.join(reordered_rows) + head('PCB', 'q') + rows
        self.assertNotEqual(fresh, tool._full_source_repeat_digest(reordered))
        self.assertEqual(source.count(b'{"type":"ROW","id":1}||'), 4)

    def test_observation_repeat_nested_shared_rows_preserve_golden_digest_and_failure_atomicity(self):
        def head(uid):
            return ('{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"' + uid +
                    '","client":"0123456789abcdef"}|\n').encode()

        row = (b'{"type":"ROW","id":1}||{"nested":[{"unicode":"\\u4e2d\\u6587","n":0.10},'
               b'[true,null,-0.0,1,1.0,"number-token"]]}|\n')
        source = head('p') + row * 2 + head('q') + row
        expected = '7cd97ef3ec093ad990d9c0ea598a127e3aa20f3b887985374e159b0f623a725c'
        cache = {}
        self.assertEqual(tool._full_source_repeat_digest(source), expected)
        self.assertEqual(tool._full_source_repeat_digest(source, cache), expected)
        before = cache['rows']
        self.assertEqual(tool._full_source_repeat_digest(source, cache), expected)
        self.assertIs(cache['rows'][row.rstrip(b'\n')], before[row.rstrip(b'\n')])
        before = cache['rows']
        with self.assertRaisesRegex(ValueError, 'nonfinite JSON constant'):
            tool._full_source_repeat_digest(source + row.replace(b'0.10', b'NaN'), cache)
        self.assertIs(cache['rows'], before)
        for changed in (source.replace(b'0.10', b'0.1'), source.replace(b'[true,null', b'[null,true')):
            self.assertNotEqual(tool._full_source_repeat_digest(changed, cache), expected)

    def test_observation_repeat_cached_body_rechecks_position_and_strict_failures(self):
        head = b'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"p","client":"0123456789abcdef"}|\r\n'
        row = b'\xef\xbb\xbf{"type":"ROW"}||{"v":0.10}'
        cache = {}
        digest = tool._full_source_repeat_digest(head + row, cache)
        self.assertEqual(tool._full_source_repeat_digest(head + row, cache), digest)
        self.assertIn(row, cache['rows'])
        before = cache['rows']
        for source, message in (
            (head + row + b'\n' + head, 'missing native row terminator'),
            (row + b'|\n' + head, 'native row preceding document header'),
            (head + row.replace(b'0.10', b'0.10,"v":1'), 'duplicate JSON key'),
            (head + row.replace(b'0.10', b'NaN'), 'nonfinite JSON constant'),
        ):
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                tool._full_source_repeat_digest(source, cache)
            self.assertIs(cache['rows'], before)
        terminated = row + b'|'
        tool._full_source_repeat_digest(head + terminated, cache)
        before = cache['rows']
        self.assertIn(terminated, before)
        with self.assertRaisesRegex(ValueError, 'native row preceding document header'):
            tool._full_source_repeat_digest(terminated + b'\n' + head, cache)
        self.assertIs(cache['rows'], before)

    def test_observation_repeat_cache_omits_heads_and_respects_byte_budget(self):
        head = b'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"p"}|\n'
        row = b'{"type":"ROW"}||{"v":[0.10,{"x":true}]}|'
        source = head + row
        cache = {}
        expected = tool._full_source_repeat_digest(source, cache)
        self.assertEqual(list(cache['rows']), [row])
        with patch.object(tool, 'MAX_REPEAT_CACHE_BYTES', len(source) - 1, create=True):
            self.assertEqual(tool._full_source_repeat_digest(source, cache), expected)
        self.assertEqual(cache['rows'], {})
        self.assertEqual(tool._full_source_repeat_digest(source, cache), expected)
        with patch.object(tool, 'MAX_REPEAT_CACHE_ROWS', 0):
            self.assertEqual(tool._full_source_repeat_digest(source, cache), expected)
        self.assertEqual(cache['rows'], {})
        self.assertEqual(tool._full_source_repeat_digest(source, cache), expected)
        before = cache['rows'][row]
        self.assertNotEqual(tool._full_source_repeat_digest(source.replace(b'true', b'false'), cache), expected)
        self.assertIsNot(cache['rows'].get(row), before)
        self.assertEqual(tool._full_source_repeat_digest(source, cache), expected)

    def test_observation_repeat_cache_retention_at_budget_boundaries(self):
        head = b'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"p"}|\n'
        first = b'{"type":"ROW"}||{"v":1}|'
        second = b'{"type":"ROW"}||{"v":2}|'
        source = head + b'\n'.join((first, first, second))
        expected = tool._full_source_repeat_digest(source)
        for byte_limit, key_limit, retained in (
            (len(source), 2, {first, second}),
            (len(source) - 1, 2, set()),
            (len(source), 1, set()),
        ):
            with self.subTest(byte_limit=byte_limit, key_limit=key_limit):
                cache = {}
                tool._full_source_repeat_digest(head + first, cache)
                self.assertEqual(set(cache['rows']), {first})
                with patch.object(tool, 'MAX_REPEAT_CACHE_BYTES', byte_limit):
                    with patch.object(tool, 'MAX_REPEAT_CACHE_ROWS', key_limit):
                        self.assertEqual(tool._full_source_repeat_digest(source, cache), expected)
                self.assertEqual(set(cache['rows']), retained)

    def test_observation_repeat_cache_late_multidocument_failure_is_atomic(self):
        good = (b'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"p","client":"0123456789abcdef"}|\n'
                b'{"type":"ROW"}||{"v":1}|\n')
        cache = {}
        tool._full_source_repeat_digest(good, cache)
        before = dict(cache['rows'])
        bad = good + (b'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"q","client":"0123456789abcdef"}|\n'
                      b'{"type":"ROW"}||\xef\xbb\xbf{}|\n')
        with self.assertRaises(Exception):
            tool._full_source_repeat_digest(bad, cache)
        self.assertEqual(cache['rows'], before)

    def test_observation_repeat_cache_late_normalization_failure_keeps_prior_rows_and_identity(self):
        first = (b'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"p","client":"0123456789abcdef"}|\n'
                 b'{"type":"ROW","id":1}||{"v":1}|\n')
        cache = {}
        tool._full_source_repeat_digest(first, cache)
        before = cache['rows']
        snapshot = dict(before)
        new_row = b'{"type":"ROW","id":2}||{"v":2}|\n'
        second = (b'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"q","client":"INVALID"}|\n'
                  b'{"type":"ROW","id":3}||{"v":3}|\n')
        with self.assertRaisesRegex(ValueError, 'Invalid DOCHEAD client'):
            tool._full_source_repeat_digest(first + new_row + second, cache)
        self.assertIs(cache['rows'], before)
        self.assertEqual(cache['rows'], snapshot)
        for line, value in snapshot.items():
            self.assertIs(cache['rows'][line], value)
        repaired = first + new_row + second.replace(b'INVALID', b'fedcba9876543210')
        self.assertEqual(tool._full_source_repeat_digest(repaired, cache),
                         tool._full_source_repeat_digest(repaired))
        self.assertEqual(len(cache['rows']), 3)

    def test_observation_repeat_cache_isolated_between_control_invocations(self):
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        self.write_pairs((node_a, node_a, node_b, node_b))
        calls = []
        original_digest = tool._full_source_repeat_digest

        def capture(source, cache):
            calls.append((cache, len(cache.get('rows', {}))))
            return original_digest(source, cache)

        with patch.object(tool, '_full_source_repeat_digest', side_effect=capture):
            first = tool._native_saved_node_control(self.paths, 'project-1', 'page-1', 'pcb-1',
                                                    observation_v1=True)
            split = len(calls)
            second = tool._native_saved_node_control(self.paths, 'project-1', 'page-1', 'pcb-1',
                                                     observation_v1=True)
        self.assertEqual(first, second)
        self.assertGreaterEqual(split, 2)
        self.assertEqual(len(calls), split * 2)
        first_cache, first_initial_size = calls[0]
        second_cache, second_initial_size = calls[split]
        self.assertEqual((first_initial_size, second_initial_size), (0, 0))
        self.assertIsNot(first_cache, second_cache)
        self.assertTrue(all(cache is first_cache and size > 0 for cache, size in calls[1:split]))
        self.assertTrue(all(cache is second_cache and size > 0 for cache, size in calls[split + 1:]))

    def test_cli_observation_v1_exposes_normalized_repeat_without_changing_strict_default(self):
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        repack = BrowserSavedNodeControlTests.repack
        self.write_pairs((node_a, repack(node_a), node_b, repack(node_b)))
        command = [sys.executable, str(ROOT/'scripts/epro2_source.py'), '--native-saved-node-control',
                   *map(str, self.paths), '--expected-project', 'project-1', '--expected-page', 'page-1',
                   '--expected-pcb', 'pcb-1', '--observation-v1']
        run = subprocess.run(command, capture_output=True, text=True, timeout=15)
        self.assertEqual(run.returncode, 0, run.stderr)
        result = json.loads(run.stdout)
        self.assertEqual(result['observation_policy'], 'observation-v1')
        self.assertTrue(result['node_a']['normalized_repeat_equal'])
        self.assertTrue(result['node_b']['normalized_repeat_equal'])

    def test_cli_compares_large_originals_with_repacked_reopens(self):
        node_a, node_b = (self.large_archive(source) for source in (self.node_a, self.node_b))
        repack = BrowserSavedNodeControlTests.repack
        self.write_pairs((node_a, repack(node_a), node_b, repack(node_b)))
        before = [path.read_bytes() for path in self.paths]
        command = [sys.executable, str(ROOT/'scripts/epro2_source.py'), '--native-saved-node-control',
                   *map(str, self.paths), '--expected-project', 'project-1', '--expected-page', 'page-1',
                   '--expected-pcb', 'pcb-1']
        run = subprocess.run(command, capture_output=True, text=True, timeout=15)
        self.assertEqual(run.returncode, 0, run.stderr)
        result = json.loads(run.stdout)
        self.assertEqual(result['kind'], 'jlceda-native-saved-node-control')
        self.assertEqual(result['input_binding'], 'caller-supplied-files')
        self.assertEqual(result['archive_board_link'], 'matching-declarations')
        self.assertEqual(result['archive_enet_binding'], 'unverified')
        self.assertEqual(result['state'], 'candidate-checked')
        self.assertEqual(result['revision_authority'], 'unknown')
        self.assertEqual(result['fresh_readback'], 'not-verified')
        self.assertIs(result['host_authenticated'], False)
        self.assertEqual(result['design_wide_coverage'], 'unverified')
        self.assertIs(result['engineering_verified'], False)
        for group in ('node_a', 'node_b'):
            self.assertIs(result[group]['archive_container_bytes_equal'], False)
            self.assertIs(result[group]['archive_member_inventory_equal'], True)
            self.assertIs(result[group]['enet_bytes_equal'], True)
            self.assertNotIn('enet_api_equal', result[group])
        self.assertIs(result['between_nodes']['schematic_payloads_equal'], True)
        self.assertIs(result['between_nodes']['pcb_payloads_equal'], False)
        for raw_archive, raw_enet, observed in zip(before[::2], before[1::2], result['captures'], strict=True):
            self.assertGreater(len(raw_archive), tool.MAX_BROWSER_ARCHIVE)
            for kind, raw in (('archive', raw_archive), ('enet', raw_enet)):
                self.assertEqual(observed[kind]['bytes'], len(raw))
                self.assertEqual(observed[kind]['sha256'], hashlib.sha256(raw).hexdigest())
            for key in ('archive_inventory_sha256', 'schematic_payload_sha256', 'pcb_payload_sha256'):
                self.assertRegex(observed[key], r'^[0-9a-f]{64}$')
            for key in ('archive_before', 'archive_after', 'extension_version', 'enet_api', 'active_page', 'capture_sha256',
                        'archive_projection'):
                self.assertNotIn(key, observed)
        self.assertNotIn('private-part', run.stdout)
        self.assertEqual(run.stderr, '')
        self.assertEqual([path.read_bytes() for path in self.paths], before)
        self.assertCountEqual(self.root.iterdir(), self.paths)

    def test_reopen_enet_byte_drift_and_enet_only_difference_are_blocked(self):
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        same_metadata_changed_bytes = self.enet + b'\n'
        self.write_pairs((node_a, node_a, node_b, node_b),
                         (self.enet, same_metadata_changed_bytes, self.enet, self.enet))
        result = self.check_control()
        self.assertEqual(result['state'], 'blocked')
        self.assertIn('node-a-repeat-mismatch', result['blockers'])
        self.assertIs(result['node_a']['archive_member_inventory_equal'], True)
        self.assertIs(result['node_a']['enet_bytes_equal'], False)

        self.write_pairs((node_a,) * 4, (self.enet,) * 2 + (same_metadata_changed_bytes,) * 2)
        result = self.check_control()
        self.assertEqual(result['state'], 'blocked')
        self.assertIn('no-selected-design-payload-difference', result['blockers'])
        self.assertIs(result['between_nodes']['enet_bytes_equal'], False)

    def test_reused_native_archive_matches_each_enet_uid_set_independently(self):
        def row(kind, atom, payload):
            shell = json.dumps(dict(type=kind, id=atom))
            return f'{shell}||{json.dumps(payload)}|\n'.encode()

        def component(atom, uid):
            return (row('COMPONENT', atom, {})
                    + row('ATTR', 'attr-' + atom, {'parentId': atom, 'key': 'Unique ID', 'value': uid}))

        def enet_with_keys(*uids):
            data = json.loads(self.enet)
            exemplar = data['components']['private-part']
            data['components'] = {uid: dict(exemplar, props={'Unique ID': uid}) for uid in uids}
            return json.dumps(data).encode()

        active = (component('a', 'multi') + component('b', 'multi') + component('c', 'cross')
                  + row('COMPONENT', 'unbound', {}))
        other = component('a', 'cross') + component('b', 'other')
        pcb_head = BrowserSavedNodeControlTests.PCB
        schematic = active + PAGE.replace(b'page-1', b'page-2') + self.PAGE_META + other
        node_a, node_b = (archive(source=source.replace(pcb_head, schematic + pcb_head))
                          for source in (self.node_a, self.node_b))
        first_enet = enet_with_keys('multi', 'cross')
        reopened_enet = enet_with_keys('other', 'missing')
        self.write_pairs((node_a, node_a, node_b, node_b), (first_enet, reopened_enet, first_enet, first_enet))

        result = self.check_control()
        first, reopened, node_b_first, node_b_reopened = [
            capture['page_uid_observation'] for capture in result['captures']
        ]
        self.assertEqual(first['state'], 'exact-uid-key-census')
        self.assertEqual(first['export_keys'], dict(active_page=1, other_page=0, ambiguous=1, not_located=0))
        self.assertEqual(first['pages'][0], dict(active=True, components=4, without_direct_uid=1,
                                               with_ambiguous_uid=0, direct_uid_keys=2, keys_missing_in_export=0))
        self.assertEqual(reopened['state'], 'exact-uid-key-census')
        self.assertEqual(reopened['export_keys'], dict(active_page=0, other_page=1, ambiguous=0, not_located=1))
        self.assertEqual(reopened['pages'][0], dict(first['pages'][0], keys_missing_in_export=2))
        self.assertEqual(node_b_first, first)
        self.assertEqual(node_b_reopened, first)
        self.assertEqual(result['state'], 'blocked')
        self.assertEqual(result['blockers'], ['node-a-repeat-mismatch'])
        self.assertIs(result['node_a']['archive_member_inventory_equal'], True)
        self.assertIs(result['node_a']['enet_bytes_equal'], False)
        self.assertEqual(result['archive_enet_binding'], 'unverified')

    def test_expected_ids_paths_and_enet_shape_are_validated(self):
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        self.write_pairs((node_a, node_a, node_b, node_b))
        for expected in ({'project': 'wrong-project'}, {'page': 'wrong-page'}, {'pcb': 'wrong-pcb'}, {'page': ''}):
            with self.subTest(expected=expected), self.assertRaises(ValueError):
                self.check_control(**expected)
        for replacement in ('', self.paths[1], self.root/'missing.enet'):
            with self.subTest(replacement=replacement), self.assertRaises((ValueError, OSError)):
                self.check_control(paths=[*self.paths[:-1], replacement])
        for fields in ({'version': '1.0.0'}, {'projectId': None}, {'components': []}, {'components': {}}):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                body = json.loads(self.enet)
                body.update(fields)
                self.paths[-1].write_bytes(json.dumps(body).encode())
                self.check_control()

    def test_expected_document_id_cannot_recur_under_another_type(self):
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        for head in (PAGE, BrowserSavedNodeControlTests.PCB):
            with self.subTest(head=head), self.assertRaises(ValueError):
                alternate = head.replace(b'SCH_PAGE', b'SYMBOL').replace(b'"PCB"', b'"FOOTPRINT"')
                self.write_pairs((node_a, node_a, node_b, archive(source=self.node_b + alternate)))
                self.check_control()

    def test_native_enet_rejects_unstructured_components_or_pins(self):
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        self.write_pairs((node_a, node_a, node_b, node_b))
        valid = json.loads(self.enet)['components']['private-part']
        for component in (
            False, {}, dict(valid, props=[]), dict(valid, pinInfoMap={}),
            dict(valid, pinInfoMap={'1': False}),
            dict(valid, pinInfoMap={'1': {'name': 1, 'number': '1', 'net': 'GND'}}),
            dict(valid, pinInfoMap={'1': {'name': '1', 'number': 1, 'net': 'GND'}}),
            dict(valid, pinInfoMap={'1': {'name': '1', 'number': '2', 'net': 'GND'}}),
            dict(valid, pinInfoMap={'1': {'name': '1', 'number': '1', 'net': None}}),
        ):
            with self.subTest(component=component), self.assertRaises(ValueError):
                body = json.loads(self.enet)
                body['components']['private-part'] = component
                self.paths[-1].write_bytes(json.dumps(body).encode())
                self.check_control()

    def test_wrong_board_or_missing_schematic_parent_is_rejected(self):
        node_a = archive(source=self.node_a)
        bad_pcb_board = self.node_b.replace(BrowserSavedNodeControlTests.PCB + self.BOARD_META,
                                            BrowserSavedNodeControlTests.PCB + self.BOARD_META.replace(b'board-1', b'board-2'))
        for source in (self.node_b.replace(self.PAGE_META, b''),
                       self.node_b.replace(self.PAGE_META, self.PAGE_META.replace(b'schematic-1', b'schematic-2')),
                       bad_pcb_board, self.node_b.replace(b'board-1', b'board-2')):
            with self.subTest(source=source), self.assertRaises(ValueError):
                node_b = archive(source=source)
                self.write_pairs((node_a, node_a, node_b, node_b))
                self.check_control()

    def test_history_delete_records_on_either_parent_are_rejected(self):
        node_a = archive(source=self.node_a)
        delete = b'{"type":"DELETE_DOC","id":"remove"}||{"isDelete":true}|\n'
        for parent in (self.BOARD, self.SCH + self.BOARD_META):
            with self.subTest(parent=parent), self.assertRaises(ValueError):
                node_b = archive(source=self.node_b.replace(parent, parent + delete, 1))
                self.write_pairs((node_a, node_a, node_b, node_b))
                self.check_control()

    def test_only_renaming_selected_document_does_not_distinguish_design(self):
        renamed = self.node_a.replace(self.PAGE_META, self.PAGE_META.replace(b'Design', b'Renamed'), 1)
        node_a, node_b = (archive(source=source) for source in (self.node_a, renamed))
        self.write_pairs((node_a, node_a, node_b, node_b))
        result = self.check_control()
        self.assertEqual(result['state'], 'blocked')
        self.assertIn('no-selected-live-design-payload-difference', result['blockers'])

    def test_only_reordering_live_records_does_not_distinguish_design(self):
        trace = BrowserSavedNodeControlTests.TRACE
        other = trace.replace(b'trace-1', b'trace-2').replace(b'1}', b'2}')
        node_a = self.node_a + other
        node_b = self.node_a.removesuffix(trace) + other + trace
        node_a, node_b = (archive(source=source) for source in (node_a, node_b))
        self.write_pairs((node_a, node_a, node_b, node_b))
        result = self.check_control()
        self.assertEqual(result['state'], 'blocked')
        self.assertIn('no-selected-live-design-payload-difference', result['blockers'])

    def test_only_appending_tombstone_does_not_distinguish_design(self):
        tombstone = b'{"type":"LINE","id":"unrelated-deleted"}|||\n'
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_a + tombstone))
        self.write_pairs((node_a, node_a, node_b, node_b))
        result = self.check_control()
        self.assertEqual(result['state'], 'blocked')
        self.assertIn('no-selected-live-design-payload-difference', result['blockers'])

    def test_mutating_an_original_after_its_first_read_is_rejected(self):
        import compare_jlceda_archive_records as records

        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        self.write_pairs((node_a, node_a, node_b, node_b))
        read = records.read

        def mutate_after_read(path, limit):
            raw = read(path, limit)
            if path == self.paths[-1]:
                self.paths[0].write_bytes(b'changed after initial read')
            return raw

        with (patch.object(records, 'read', side_effect=mutate_after_read),
              self.assertRaisesRegex(ValueError, 'changed during inspection')):
            self.check_control()

    def test_cli_locates_late_read_drift_for_every_original(self):
        import compare_jlceda_archive_records as records

        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        self.write_pairs((node_a, node_a, node_b, node_b))
        originals = [path.read_bytes() for path in self.paths]
        read = records.read
        for target in self.paths:
            with self.subTest(slot=target.stem, extension=target.suffix):
                reads = 0

                def read_with_drift(path, limit):
                    nonlocal reads
                    raw = read(path, limit)
                    if path == target:
                        reads += 1
                        if reads == 2:
                            return raw + b' '
                    return raw

                with patch.object(records, 'read', side_effect=read_with_drift):
                    result = self.run_control_cli()
                self.assertEqual(reads, 2)
                self.assert_control_cli_error(result, target, 'reread')
                self.assertEqual([path.read_bytes() for path in self.paths], originals)
                self.assertCountEqual(self.root.iterdir(), self.paths)

    def test_cli_locates_corrupt_archive_and_enet_identity_validation(self):
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        for path, corrupt in (
            (self.paths[2], b'not a ZIP archive'),
            (self.paths[4], archive(source=self.node_b + b'\xff')),
            (self.paths[7], self.enet.replace(b'"project-1"', b'"unexpected-private-project"')),
        ):
            with self.subTest(slot=path.stem, extension=path.suffix):
                self.write_pairs((node_a, node_a, node_b, node_b))
                path.write_bytes(corrupt)
                originals = [item.read_bytes() for item in self.paths]
                result = self.run_control_cli()
                self.assert_control_cli_error(result, path, 'validate')
                self.assertNotIn('unexpected-private-project', result[2])
                if path == self.paths[4]:
                    self.assertEqual(json.loads(result[2])['error'], 'Invalid native input text encoding')
                self.assertEqual([item.read_bytes() for item in self.paths], originals)
                self.assertCountEqual(self.root.iterdir(), self.paths)

    def test_cli_locates_missing_original_without_leaking_path(self):
        node_a, node_b = (archive(source=source) for source in (self.node_a, self.node_b))
        self.write_pairs((node_a, node_a, node_b, node_b))
        missing = self.paths[5]
        others = [path for path in self.paths if path != missing]
        originals = [path.read_bytes() for path in others]
        missing.unlink()
        code, stdout, stderr = self.run_control_cli()
        self.assert_control_cli_error((code, stdout, stderr), missing, 'read')
        self.assertNotIn(missing.name, stderr)
        self.assertEqual([path.read_bytes() for path in others], originals)
        self.assertCountEqual(self.root.iterdir(), others)

    @staticmethod
    def row(kind, payload=None, **fields):
        shell = json.dumps(dict(type=kind, **fields), separators=(',', ':'))
        body = '' if payload is None else json.dumps(payload, separators=(',', ':'))
        return f'{shell}||{body}|\n'.encode()

    def source(self, *, stale_name='old-layer-name', trace_layer=1):
        row = self.row

        def header(kind, uuid):
            return dict(client='metadata-client', docType=kind, editVersion='4.1.148',
                        updateTime=100, uuid=uuid, version='100')

        def segments(kind, uuid, ticket, links, body=b'', intervening=b''):
            head = header(kind, uuid)
            prefix = (row('DOCHEAD', head, ticket=ticket) + row('DOCHEAD', head, ticket=ticket+1)
                      + row('META', links, id='META', ticket=ticket+2))
            return prefix + intervening + row('DOCHEAD', dict(head, client='content-client')) + body if body else prefix

        layer_id = '["LAYER",1]'
        return (row('DOCHEAD', header('BOARD', 'board-1'), ticket=2)
                + row('META', {'title': 'Example', 'zIndex': 0}, id='META', ticket=1)
                + segments('SCH', 'schematic-1', 3, {'board': 'board-1'})
                + segments('SCH_PAGE', 'page-1', 10, {'schematic': 'schematic-1'},
                           row('CANVAS', {}, id='CANVAS', ticket=1)
                           + row('WIRE', {'net': 'GND'}, id='wire-1', ticket=2))
                + segments('PCB', 'pcb-1', 13, {'board': 'board-1'},
                           row('CANVAS', {}, id='CANVAS', ticket=1)
                           + row('LAYER', {'layerName': stale_name}, id=layer_id, ticket=2)
                           + row('LAYER', {'layerName': 'selected-layer-name'}, id='["LAYER", 1]', ticket=3)
                           + row('LINE', {'layerId': trace_layer}, id='trace-1', ticket=4),
                           intervening=row('DOCHEAD', header('FONT', 'font-1'))
                           + row('FONT', {}, id='font-1', ticket=1)))

    @staticmethod
    def saved_archive(source, project='project-1'):
        return archive(source=source, metadata=json.dumps({'title': 'Example', 'uuid': project}).encode())

    def inspect_archive(self, raw):
        path = self.paths[0]
        path.write_bytes(raw)
        command = [sys.executable, str(ROOT/'scripts/epro2_source.py'), '--inspect-saved-archive', str(path),
                   '--expected-project', 'project-1', '--expected-page', 'page-1', '--expected-pcb', 'pcb-1']
        result = subprocess.run(command, capture_output=True, text=True, timeout=15)
        self.assertEqual(path.read_bytes(), raw)
        self.assertCountEqual(self.root.iterdir(), self.paths[:1])
        return result

    def test_segmented_archive_inspection_and_native_control_share_candidate_projection(self):
        first = self.saved_archive(self.source())
        result = self.inspect_archive(first)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report['kind'], 'jlceda-saved-archive-inspection')
        self.assertEqual(report['state'], 'candidate-checked')
        projection = report['archive_projection']
        self.assertEqual(projection['documents'], {'SCH': 2, 'SCH_PAGE': 3, 'PCB': 3})
        old_layer = self.row('LAYER', {'layerName': 'old-layer-name'}, id='["LAYER",1]', ticket=2)
        selected_layer = self.row('LAYER', {'layerName': 'selected-layer-name'}, id='["LAYER", 1]', ticket=3)
        self.assertEqual(projection['superseded_pcb_layers'], [{
            'superseded_ticket': 2, 'selected_ticket': 3,
            'superseded_row_sha256': hashlib.sha256(old_layer.removesuffix(b'\n')).hexdigest(),
            'selected_row_sha256': hashlib.sha256(selected_layer.removesuffix(b'\n')).hexdigest(),
        }])
        self.assertNotIn('old-layer-name', result.stdout)
        self.assertNotIn('metadata-client', result.stdout)

        repack = BrowserSavedNodeControlTests.repack
        changed = self.saved_archive(self.source(trace_layer=2))
        self.write_pairs((first, repack(first), changed, repack(changed)))
        control = self.check_control()
        self.assertEqual(control['state'], 'candidate-checked')
        self.assertEqual(control['archive_enet_binding'], 'unverified')
        self.assertEqual(control['revision_authority'], 'unknown')
        self.assertTrue(control['node_a']['archive_member_inventory_equal'])
        self.assertFalse(control['node_a']['archive_container_bytes_equal'])
        self.assertTrue(control['between_nodes']['schematic_payloads_equal'])
        self.assertFalse(control['between_nodes']['pcb_payloads_equal'])
        for capture in control['captures'][:2]:
            self.assertEqual(capture['archive_projection'], projection)

        old_layer_only = self.saved_archive(self.source(stale_name='other-superseded-name'))
        self.write_pairs((first, first, old_layer_only, old_layer_only))
        control = self.check_control()
        self.assertEqual(control['state'], 'blocked')
        self.assertTrue(control['between_nodes']['pcb_payloads_equal'])

    def test_segmented_archive_requires_exact_project_and_unambiguous_records(self):
        source = self.source()
        row = self.row
        layer = row('LAYER', {'layerName': 'selected-layer-name'}, id='["LAYER", 1]', ticket=3)
        marker = row('DOCHEAD', dict(client='metadata-client', docType='PCB', editVersion='4.1.148',
                                    updateTime=100, uuid='pcb-1', version='100'), ticket=14)
        intervening = row('DOCHEAD', {'docType': 'FONT', 'uuid': 'separate-font'})
        reference = self.saved_archive(source)
        invalid = {
            'wrong_project': self.saved_archive(source, project='another-project'),
            'missing_project': archive(source=source),
            'equal_ticket': self.saved_archive(source.replace(layer, layer.replace(b'"ticket":3', b'"ticket":2'))),
            'non_layer_duplicate': self.saved_archive(source + row('LINE', {'layerId': 2}, id='trace-1', ticket=5)),
            'cross_type_duplicate': self.saved_archive(source + row('LAYER', {'layerName': 'extra'},
                                                                       id='trace-1', ticket=5)),
            'invalid_layer_id': self.saved_archive(source.replace(b'\\"LAYER\\",1]', b'\\"LAYER\\",true]')
                                                    .replace(b'\\"LAYER\\", 1]', b'\\"LAYER\\", true]')),
            'unsafe_layer_id': self.saved_archive(source.replace(b'\\"LAYER\\",1]', b'\\"LAYER\\",9007199254740992]')
                                                   .replace(b'\\"LAYER\\", 1]', b'\\"LAYER\\", 9007199254740992]')),
            'third_layer_record': self.saved_archive(source + layer.replace(b'"ticket":3', b'"ticket":5')),
            'history_control': self.saved_archive(source + row('DELETE_DOC', {}, id='delete', ticket=5)),
            'tombstone': self.saved_archive(source + row('LINE', id='deleted', ticket=5)),
            'changed_head': self.saved_archive(source.replace(b'"client":"content-client","docType":"PCB","editVersion":"4.1.148","updateTime":100',
                                                              b'"client":"content-client","docType":"PCB","editVersion":"4.1.148","updateTime":101')),
            'writer_outside_profile': self.saved_archive(source.replace(b'"4.1.148"', b'"3.2.135"')),
            'nonconsecutive_declaration': self.saved_archive(source.replace(marker, intervening + marker)),
            'extra_document_segment': self.saved_archive(source + BrowserSavedNodeControlTests.PCB),
        }
        for label, raw in invalid.items():
            with self.subTest(label=label):
                self.assertNotEqual(raw, reference)
                result = self.inspect_archive(raw)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertEqual(result.stdout, '')
                self.assertIn('error', json.loads(result.stderr))

    def test_native_control_checks_explicit_project_uuid_on_legacy_archive(self):
        split = self.saved_archive(self.source())
        legacy = self.saved_archive(self.node_b)
        self.write_pairs((split, split, legacy, legacy))
        self.assertEqual(self.check_control()['state'], 'candidate-checked')

        wrong_project = self.saved_archive(self.node_b, project='another-project')
        self.write_pairs((split, split, wrong_project, wrong_project))
        with self.assertRaisesRegex(ValueError, 'Unexpected archive project identity'):
            self.check_control()

    def test_split_pcb_keeps_legacy_schematic_record_checks(self):
        pcb_marker = b'"docType":"PCB"'
        split = self.source()
        pcb_start = split.rfind(b'\n', 0, split.index(pcb_marker)) + 1
        legacy_prefix = self.node_a.split(BrowserSavedNodeControlTests.PCB, 1)[0]
        pcb = split[pcb_start:]
        good = self.inspect_archive(self.saved_archive(legacy_prefix + pcb))
        self.assertEqual(good.returncode, 0, good.stderr)
        self.assertEqual(json.loads(good.stdout)['archive_projection']['documents'], {'PCB': 3})

        duplicate = BrowserSavedNodeControlTests.WIRE
        blocked = self.inspect_archive(self.saved_archive(legacy_prefix + duplicate + pcb))
        self.assertEqual(blocked.returncode, 3, blocked.stderr)
        self.assertEqual(json.loads(blocked.stdout)['state'], 'blocked')

    def test_split_body_still_rejects_nonfinite_canonical_payload(self):
        source = self.source()
        malformed = source.replace(b'"layerId":1', b'"layerId":1e999')
        self.assertNotEqual(source, malformed)
        rejected = self.inspect_archive(self.saved_archive(malformed))
        self.assertEqual(rejected.returncode, 1, rejected.stdout)
        self.assertEqual(rejected.stdout, '')
        self.assertIn('Out of range float values', json.loads(rejected.stderr)['error'])


if __name__ == '__main__':
    unittest.main()
