import hashlib, importlib.util, json, subprocess, sys, tempfile, unittest
from contextlib import contextmanager
from unittest.mock import patch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_e5_candidate_receipt.py"

class E5CandidateReceiptTests(unittest.TestCase):
    def test_legacy_v1_checksum_remains_readable_without_claiming_authority(self):
        with tempfile.TemporaryDirectory(dir=ROOT / '.runtime') as temporary:
            path = Path(temporary) / 'legacy.json'
            value = {'schema_version': 1, 'state': 'candidate', 'engineering_verified': False}
            value['receipt_sha256'] = hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                                               separators=(',', ':')).encode()).hexdigest()
            path.write_text(json.dumps(value), encoding='utf-8')
            result = subprocess.run([sys.executable, str(SCRIPT), '--verify', str(path)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout)
            checked = json.loads(result.stdout)
            self.assertTrue(checked['valid'])
            self.assertEqual(checked['verification_scope'], 'receipt-checksum-only')
            self.assertFalse(checked['engineering_verified'])

    def test_self_verification_rejects_tampering(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            p=Path(td)/"receipt.json"; p.write_text(json.dumps({"state":"candidate","receipt_sha256":"bad"}))
            result=subprocess.run([sys.executable,str(SCRIPT),"--verify",str(p)],capture_output=True,text=True)
            self.assertEqual(result.returncode,2); self.assertIn("\"valid\": false",result.stdout)
    def test_rejects_duplicate_pid(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            root=Path(td); writer=root/"writer"; reader=root/"reader"
            for d in (writer, reader): d.mkdir()
            launch={"supervisor_run_id":"run-1","pid":42,"inventory_sha256":"a"*64,"started_utc":"2026-01-01T00:00:00Z"}
            (writer/"launch.json").write_text(json.dumps(launch)); (reader/"launch.json").write_text(json.dumps(launch))
            life={"exited":True,"exit_code":0,"possible_residual_pids":[],"observed_utc":"2026-01-01T00:01:00Z"}
            for d in (writer,reader): (d/"lifecycle-observation.json").write_text(json.dumps(life))
            (writer/"supervisor-result.json").write_text(json.dumps({"status":"e5-save-close-host-candidate"}))
            (reader/"supervisor-result.json").write_text(json.dumps({"status":"e5-tab-baseline-candidate","project_bytes_unchanged":True}))
            seal=root/"seal.json"; seal.write_text(json.dumps({"kind":"e5-complete-project-snapshot","state":"byte-snapshot-sealed-candidate","snapshot_id":"s","source_run_id":"run-1","root_sha256":"a"*64,"inventory_sha256":"a"*64,"created_at":"2026-01-01T00:02:00Z"}))
            out=root/"out.json"; p=subprocess.run([sys.executable,str(SCRIPT),"--writer",str(writer/"supervisor-result.json"),"--reader",str(reader/"supervisor-result.json"),"--seal",str(seal),"--output",str(out)],capture_output=True,text=True)
            self.assertEqual(p.returncode,2); self.assertIn("process-identities-not-distinct",p.stdout)

    def test_rejects_snapshot_from_other_writer(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            root=Path(td); writer=root/"writer"; reader=root/"reader"
            for d in (writer, reader): d.mkdir()
            for d,pid,run in ((writer,42,"run-w"),(reader,43,"run-r")):
                (d/"launch.json").write_text(json.dumps({"supervisor_run_id":run,"pid":pid,"inventory_sha256":"a"*64,"started_utc":"2026-01-01T00:00:00Z"}))
                (d/"lifecycle-observation.json").write_text(json.dumps({"exited":True,"exit_code":0,"possible_residual_pids":[],"observed_utc":"2026-01-01T00:01:00Z"}))
            (writer/"supervisor-result.json").write_text(json.dumps({"status":"e5-save-close-host-candidate"}))
            (reader/"supervisor-result.json").write_text(json.dumps({"status":"e5-tab-baseline-candidate","project_bytes_unchanged":True}))
            seal=root/"seal.json"; seal.write_text(json.dumps({"kind":"e5-complete-project-snapshot","state":"byte-snapshot-sealed-candidate","snapshot_id":"s","source_run_id":"other","root_sha256":"a"*64,"inventory_sha256":"a"*64,"created_at":"2026-01-01T00:02:00Z"}))
            out=root/"out.json"; p=subprocess.run([sys.executable,str(SCRIPT),"--writer",str(writer/"supervisor-result.json"),"--reader",str(reader/"supervisor-result.json"),"--seal",str(seal),"--output",str(out)],capture_output=True,text=True)
            self.assertEqual(p.returncode,2); self.assertIn("snapshot-writer-lineage-mismatch",p.stdout)

    def test_rejects_reader_inventory_mismatch(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            root=Path(td); writer=root/"writer"; reader=root/"reader"
            for d,pid,run,inv in ((writer,42,"run-w","a"*64),(reader,43,"run-r","b"*64)):
                d.mkdir(); (d/"launch.json").write_text(json.dumps({"supervisor_run_id":run,"pid":pid,"inventory_sha256":inv,"started_utc":"2026-01-01T00:00:00Z"})); (d/"lifecycle-observation.json").write_text(json.dumps({"exited":True,"exit_code":0,"possible_residual_pids":[],"observed_utc":"2026-01-01T00:01:00Z"}))
            (writer/"supervisor-result.json").write_text(json.dumps({"status":"e5-save-close-host-candidate"})); (reader/"supervisor-result.json").write_text(json.dumps({"status":"e5-tab-baseline-candidate","project_bytes_unchanged":True}))
            seal=root/"seal.json"; seal.write_text(json.dumps({"kind":"e5-complete-project-snapshot","state":"byte-snapshot-sealed-candidate","snapshot_id":"s","source_run_id":"run-w","root_sha256":"a"*64,"inventory_sha256":"a"*64,"created_at":"2026-01-01T00:02:00Z"}))
            out=root/"out.json"; p=subprocess.run([sys.executable,str(SCRIPT),"--writer",str(writer/"supervisor-result.json"),"--reader",str(reader/"supervisor-result.json"),"--seal",str(seal),"--output",str(out)],capture_output=True,text=True)
            self.assertEqual(p.returncode,2); self.assertIn("reader-snapshot-inventory-mismatch",p.stdout)


class E5CandidateLifecycleV2Tests(unittest.TestCase):
    @staticmethod
    def rows(files):
        return [{'path': name, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
                for name, raw in sorted(files.items(), key=lambda item: item[0].encode('utf-16-be'))]

    @staticmethod
    def digest(rows):
        return hashlib.sha256(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()

    @staticmethod
    def save(path, value):
        path.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')

    @contextmanager
    def fixture(self, *, changed=True):
        with tempfile.TemporaryDirectory(dir=ROOT / '.runtime') as temporary:
            root = Path(temporary)
            writer, reader, sealed = (root / name for name in ('writer', 'reader', 'saved'))
            before = {'design.eprj3': b'manifest', 'sch/page.esch2': b'before'}
            after = {**before, 'sch/page.esch2': b'saved'} if changed else before.copy()
            for project in (writer / 'input/project', reader / 'input/project', sealed / 'project'):
                project.mkdir(parents=True)
                for name, raw in after.items():
                    target = project / name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(raw)
            a, b = self.rows(before), self.rows(after)
            ah, bh = self.digest(a), self.digest(b)
            for directory, pid, run, launch_time, exit_time, inv, mode, design_write, status in (
                (writer, 42, 'a1', '2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z', ah,
                 'e5-writer', 'save-close-host-candidate', 'e5-save-close-host-candidate'),
                (reader, 43, 'b2', '2026-01-01T00:03:00Z', '2026-01-01T00:04:00Z', bh,
                 'project-export', 'not-run', 'e5-reader-host-candidate'),
            ):
                identity = {'pid': pid, 'supervisor_run_id': run}
                self.save(directory / 'launch.json', {**identity, 'exe': 'D:\\tools\\lceda-pro.exe',
                                                      'started_utc': launch_time, 'inventory_sha256': inv})
                self.save(directory / 'lifecycle-observation.json', {**identity, 'exited': True, 'exit_code': 0,
                    'possible_residual_pids': [], 'census_error': None, 'observed_utc': exit_time})
                self.save(directory / 'supervisor-result.json', {**identity, 'status': status,
                    'project_bytes_unchanged': not changed if directory == writer else True, 'engineering_verified': False})
                self.save(directory / 'probe-result.json', {**identity, 'status': 'probe-operations-returned',
                    'host_started': True, 'mode': mode, 'design_write': design_write,
                    'project_bytes_unchanged': not changed if directory == writer else True,
                    'project_files': {'before': a if directory == writer else b, 'after': b}})
            self.save(sealed / 'snapshot-seal.json', {'schema_version': 1, 'kind': 'e5-complete-project-snapshot',
                'state': 'byte-snapshot-sealed-candidate', 'snapshot_id': 'saved-snapshot-1', 'source_run_id': 'a1',
                'project_manifest': 'design.eprj3', 'project_root': 'project', 'inventory': b,
                'inventory_sha256': bh, 'root_sha256': bh, 'created_at': '2026-01-01T00:02:00Z'})
            self.save(writer / 'final-project-inventory.json', {'schema_version': 1, 'kind': 'e5-writer-final-inventory',
                'state': 'post-exit-byte-observation-candidate', 'run_id': 'a1', 'pid': 42, 'project_root': 'input/project',
                'input_inventory_sha256': ah, 'inventory': b, 'inventory_sha256': bh,
                'writer_exit_observed_at': '2026-01-01T00:01:00Z', 'observed_at': '2026-01-01T00:01:01Z'})
            yield {'root': root, 'writer': writer, 'reader': reader, 'sealed': sealed, 'a': a, 'b': b, 'ah': ah, 'bh': bh}

    def run_cli(self, fixture, *, output='receipt.json'):
        return subprocess.run([sys.executable, str(SCRIPT), '--writer', str(fixture['writer'] / 'supervisor-result.json'),
            '--reader', str(fixture['reader'] / 'supervisor-result.json'), '--seal', str(fixture['sealed'] / 'snapshot-seal.json'),
            '--writer-final-inventory', str(fixture['writer'] / 'final-project-inventory.json'),
            '--output', str(fixture['root'] / output)], capture_output=True, text=True)

    def mutate(self, path, update):
        value = json.loads(path.read_text(encoding='utf-8'))
        update(value)
        self.save(path, value)

    def test_real_saved_A_to_B_and_unchanged_save_both_form_only_candidates(self):
        for changed in (True, False):
            with self.subTest(changed=changed), self.fixture(changed=changed) as f:
                result = self.run_cli(f)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                receipt = json.loads((f['root'] / 'receipt.json').read_text())
                self.assertEqual(receipt['schema_version'], 2)
                self.assertEqual(receipt['state'], 'candidate')
                self.assertEqual(receipt['writer_input_inventory_sha256'], f['ah'])
                self.assertEqual(receipt['writer_saved_inventory_sha256'], f['bh'])
                self.assertEqual(f['ah'] != f['bh'], changed)
                self.assertFalse(receipt['engineering_verified'])
                self.assertFalse(receipt['producer_authenticated'])
                self.assertEqual(receipt['process_exit_authority'], 'unverified')

    def test_launch_input_inventory_cannot_masquerade_as_saved_inventory(self):
        with self.fixture() as f:
            self.mutate(f['writer'] / 'final-project-inventory.json', lambda v: v.update(inventory=f['a'], inventory_sha256=f['ah']))
            result = self.run_cli(f)
            self.assertEqual(result.returncode, 2)
            self.assertIn('writer-final-inventory-mismatch', result.stdout)

    def test_final_inventory_wrong_writer_or_exit_identity_is_rejected(self):
        for update in ({'run_id': 'c3'}, {'pid': 99}, {'writer_exit_observed_at': '2026-01-01T00:00:59Z'}):
            with self.subTest(update=update), self.fixture() as f:
                self.mutate(f['writer'] / 'final-project-inventory.json', lambda v: v.update(update))
                result = self.run_cli(f)
                self.assertEqual(result.returncode, 2)
                self.assertIn('writer-final-run-or-exit-mismatch', result.stdout)

    def test_all_sidecars_must_bind_exact_run_and_pid(self):
        for role, name in (('writer', 'probe-result.json'), ('reader', 'lifecycle-observation.json'), ('reader', 'supervisor-result.json')):
            with self.subTest(role=role, name=name), self.fixture() as f:
                self.mutate(f[role] / name, lambda v: v.update(supervisor_run_id='foreign'))
                result = self.run_cli(f)
                self.assertEqual(result.returncode, 2)
                self.assertIn(role + '-sidecar-run-identity-mismatch', result.stdout)

    def test_seal_wrong_writer_or_saved_root_is_rejected(self):
        for update in ({'source_run_id': 'c3'}, {'root_sha256': 'f' * 64}):
            with self.subTest(update=update), self.fixture() as f:
                self.mutate(f['sealed'] / 'snapshot-seal.json', lambda v: v.update(update))
                result = self.run_cli(f)
                self.assertEqual(result.returncode, 2)
                self.assertIn('mismatch', result.stdout)

    def test_changed_missing_and_extra_project_bytes_do_not_pass_self_consistent_sidecars(self):
        for role in ('writer', 'reader', 'sealed'):
            for operation in ('change', 'remove', 'extra'):
                with self.subTest(role=role, operation=operation), self.fixture() as f:
                    project = f[role] / ('project' if role == 'sealed' else 'input/project')
                    if operation == 'change':
                        (project / 'sch/page.esch2').write_bytes(b'tampered')
                    elif operation == 'remove':
                        (project / 'sch/page.esch2').unlink()
                    else:
                        (project / 'extra.bin').write_bytes(b'extra')
                    result = self.run_cli(f)
                    self.assertEqual(result.returncode, 2)
                    self.assertIn('blocked', result.stdout)

    def test_reader_launch_must_name_saved_B_and_reader_must_be_read_only(self):
        with self.fixture() as f:
            self.mutate(f['reader'] / 'launch.json', lambda v: v.update(inventory_sha256=f['ah']))
            result = self.run_cli(f)
            self.assertEqual(result.returncode, 2)
            self.assertIn('reader-snapshot-inventory-mismatch', result.stdout)
        with self.fixture() as f:
            self.mutate(f['reader'] / 'probe-result.json', lambda v: v.update(design_write='save-close-host-candidate'))
            result = self.run_cli(f)
            self.assertEqual(result.returncode, 2)
            self.assertIn('reader-state', result.stdout)

    def test_wrong_or_missing_writer_change_flag_is_not_success(self):
        with self.fixture() as f:
            self.mutate(f['writer'] / 'supervisor-result.json', lambda v: v.update(project_bytes_unchanged=True))
            result = self.run_cli(f)
            self.assertEqual(result.returncode, 2)
            self.assertIn('writer-change-flag-mismatch', result.stdout)

    def test_missing_or_nonobject_host_inventory_is_rejected_without_traceback(self):
        for value in (None, [], 1, 'not-an-inventory'):
            with self.subTest(value=value), self.fixture() as f:
                self.mutate(f['writer'] / 'probe-result.json', lambda v: v.update(project_files=value))
                result = self.run_cli(f)
                self.assertEqual(result.returncode, 2)
                self.assertIn('host-project-inventory-missing', result.stdout)
                self.assertFalse((f['root'] / 'receipt.json').exists())

    def test_bool_or_unsafe_integer_launch_identity_cannot_be_candidate(self):
        for value in (True, 9007199254740992):
            with self.subTest(value=value), self.fixture() as f:
                self.mutate(f['reader'] / 'launch.json', lambda v: v.update(pid=value))
                result = self.run_cli(f)
                self.assertEqual(result.returncode, 2)
                self.assertIn('reader-pid-invalid', result.stdout)

    def test_timezones_and_post_exit_seal_reader_order_are_required(self):
        for value in ('2026-01-01T00:00:30Z', '2026-01-01T00:04:30Z', '2026-01-01T00:01:01'):
            with self.subTest(value=value), self.fixture() as f:
                self.mutate(f['writer'] / 'final-project-inventory.json', lambda v: v.update(observed_at=value))
                result = self.run_cli(f)
                self.assertEqual(result.returncode, 2)

    def test_duplicate_escaped_JSON_members_BOM_invalid_UTF8_are_rejected(self):
        for raw in (b'{"pid":42,"p\\u0069d":42}', b'\xef\xbb\xbf{}', b'{"a":"\xff"}'):
            with self.subTest(raw=raw), self.fixture() as f:
                (f['writer'] / 'supervisor-result.json').write_bytes(raw)
                result = self.run_cli(f)
                self.assertEqual(result.returncode, 2)
                self.assertFalse((f['root'] / 'receipt.json').exists())

    def test_final_inventory_forbids_unknown_fields_bool_integer_unsafe_paths_and_duplicates(self):
        for mutate in (lambda v: v.update(verified=True), lambda v: v.update(pid=True),
                       lambda v: v['inventory'][0].update(path='../secret'),
                       lambda v: v['inventory'][0].update(bytes=True),
                       lambda v: v['inventory'].append(v['inventory'][0].copy()),
                       lambda v: v['inventory'].reverse()):
            with self.subTest(mutate=mutate), self.fixture() as f:
                self.mutate(f['writer'] / 'final-project-inventory.json', mutate)
                result = self.run_cli(f)
                self.assertEqual(result.returncode, 2)
                self.assertFalse((f['root'] / 'receipt.json').exists())

    def test_hardlinked_original_project_bytes_are_rejected(self):
        with self.fixture() as f:
            target = f['writer'] / 'input/project/sch/page.esch2'
            (f['root'] / 'linked.bin').hardlink_to(target)
            result = self.run_cli(f)
            self.assertEqual(result.returncode, 2)
            self.assertFalse((f['root'] / 'receipt.json').exists())

    def test_output_never_overwrites_existing_receipt(self):
        with self.fixture() as f:
            output = f['root'] / 'receipt.json'
            output.write_bytes(b'existing')
            result = self.run_cli(f)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(output.read_bytes(), b'existing')

    def test_output_rejects_Windows_stream_and_ambiguous_names(self):
        for name in ('receipt.json:stream', 'receipt.json.', 'CON.json'):
            with self.subTest(name=name), self.fixture() as f:
                result = self.run_cli(f, output=name)
                self.assertEqual(result.returncode, 2)
                self.assertIn('unsafe-evidence-path', result.stdout)

    @staticmethod
    def receipt_module():
        specification = importlib.util.spec_from_file_location('e5_candidate_receipt_under_test', SCRIPT)
        module = importlib.util.module_from_spec(specification)
        specification.loader.exec_module(module)
        return module

    def test_read_bytes_requests_observed_size_plus_one_and_rejects_size_changes(self):
        module = self.receipt_module()
        with tempfile.TemporaryDirectory(dir=ROOT / '.runtime') as temporary:
            path = Path(temporary) / 'evidence.bin'
            path.write_bytes(b'abc')
            with self.assertRaisesRegex(ValueError, 'invalid-evidence-file-boundary'):
                module.read_bytes(path, 2)
            for initial, replacement in ((b'', None), (b'abc', None), (b'abc', b'abcdef'), (b'abc', b'a')):
                with self.subTest(initial=initial, replacement=replacement):
                    path.write_bytes(initial)
                    with path.open('rb') as handle, patch.object(Path, 'open', return_value=handle):
                        read = handle.read

                        def read_during_change(size):
                            if replacement is not None:
                                with open(path, 'wb') as other:
                                    other.write(replacement)
                            return read(size)

                        with patch.object(handle, 'read', side_effect=read_during_change) as request:
                            if replacement is None:
                                self.assertEqual(module.read_bytes(path, 16 * 1024 * 1024), initial)
                            else:
                                with self.assertRaisesRegex(ValueError, 'evidence-file-changed-during-read'):
                                    module.read_bytes(path, 16 * 1024 * 1024)
                            request.assert_called_once_with(len(initial) + 1)

    def test_inventory_rejects_a_handle_for_a_different_file(self):
        module = self.receipt_module()
        with tempfile.TemporaryDirectory(dir=ROOT / '.runtime') as temporary:
            root = Path(temporary) / 'project'
            root.mkdir()
            (root / 'evidence.bin').write_bytes(b'abc')
            replacement = root.parent / 'replacement.bin'
            replacement.write_bytes(b'def')
            with replacement.open('rb') as handle, patch.object(Path, 'open', return_value=handle):
                with self.assertRaisesRegex(ValueError, 'evidence-file-changed-during-read'):
                    module.actual_inventory(root)

    def test_sidecar_change_after_initial_read_is_detected_at_verification_end(self):
        module = self.receipt_module()
        with self.fixture() as f:
            original = module.actual_inventory
            calls = []
            def observed(root):
                result = original(root)
                if not calls:
                    self.mutate(f['writer'] / 'supervisor-result.json', lambda v: v.update(extra='changed after read'))
                calls.append(root)
                return result
            with patch.object(module, 'actual_inventory', side_effect=observed):
                with self.assertRaisesRegex(ValueError, 'sidecar-changed-during-verification'):
                    module.build_v2(f['writer'] / 'supervisor-result.json', f['reader'] / 'supervisor-result.json',
                                    f['sealed'] / 'snapshot-seal.json', f['writer'] / 'final-project-inventory.json')

    def test_v2_self_verification_is_explicitly_checksum_only(self):
        with self.fixture() as f:
            result = self.run_cli(f)
            self.assertEqual(result.returncode, 0, result.stdout)
            (f['sealed'] / 'project/sch/page.esch2').write_bytes(b'changed after receipt')
            result = subprocess.run([sys.executable, str(SCRIPT), '--verify', str(f['root'] / 'receipt.json')],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout)
            checked = json.loads(result.stdout)
            self.assertTrue(checked['valid'])
            self.assertEqual(checked['verification_scope'], 'receipt-checksum-only')
            self.assertFalse(checked['producer_authenticated'])
            rerun = self.run_cli(f, output='new-receipt.json')
            self.assertEqual(rerun.returncode, 2)
