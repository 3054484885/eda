"""Public failure cases only. The registered capture stays outside the repository."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import evidence_base as eb
import kb
import module_replay_store as store


class ModuleReplayRejectionTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory(dir=ROOT / '.runtime', prefix='PrivatePath-')
        self.addCleanup(work.cleanup)
        self.root = Path(work.name) / 'store'
        self.path = Path(work.name) / 'PrivateInput.json'
        payload = dict(schema_version=1, kind='m41-n2-blocked-replay',
                       result=dict(state='blocked', candidate=None, engineering_verified=False),
                       inputs=dict(source='PrivateReplay'))
        self.path.write_bytes(eb.encode(dict(payload, record_sha256=eb.identity(payload))) + b'\n')
        self.reference = b'{"kind":"module-reference","project_id":"PrivateReference"}\n'

    def authority(self):
        return {p.relative_to(self.root): p.read_bytes() for area in ('records', 'objects')
                for p in (self.root / area).rglob('*') if p.is_file()}

    def rejected(self, *args, data=b''):
        proc = subprocess.run([sys.executable, '-O', str(ROOT / 'scripts/module_replay_store.py'),
                               '--root', str(self.root), *args], input=data, capture_output=True, timeout=30)
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(proc.stdout, b'')
        self.assertNotIn(b'Private', proc.stderr)
        self.assertEqual(json.loads(proc.stderr)['state'], 'rejected')

    def test_self_hashed_unknown_replay_and_bad_lines_leave_no_objects(self):
        for raw in (self.reference, b'', self.reference * 2, b'\xff\n'):
            with self.subTest(size=len(raw)), self.assertRaises(ValueError):
                store.freeze(self.root, self.path, raw)
            self.assertEqual(self.authority(), {})

    def test_freeze_forbidden_inside_read_verification(self):
        with eb.verification_scope(self.root), self.assertRaisesRegex(ValueError, 'mutation'):
            store.freeze(self.root, self.path, self.reference)
        self.assertEqual(self.authority(), {})

    def test_registration_requires_exact_bytes_of_both_lines_and_verified_body(self):
        raw = self.path.read_bytes()
        # Exercise the two pins separately without registering a production capture.
        with patch.object(store, 'REFERENCE', store.digest(self.reference[:-1])):
            with self.assertRaises(ValueError):
                store.freeze(self.root, self.path, self.reference)
            with patch.object(store, 'REPLAY', store.digest(raw)):
                for changed in (self.reference[:-1], self.reference + b'\n', self.reference[:-1] + b' \n'):
                    with self.assertRaises(ValueError):
                        store.freeze(self.root, self.path, changed)
            invalid = raw.replace(b'PrivateReplay', b'PrivateChange')
            self.path.write_bytes(invalid)
            with patch.object(store, 'REPLAY', store.digest(invalid)), self.assertRaisesRegex(ValueError, 'body'):
                store.freeze(self.root, self.path, self.reference)
        self.assertEqual(self.authority(), {})

    def test_freeze_cli_rejects_unregistered_pair_and_redacts_missing_path(self):
        self.rejected('resolve', '--record', 'PrivateId', '--emit', 'PrivateBadFlag')
        self.rejected('freeze', '--replay', str(self.path), 'PrivateExtra')
        for path in (self.path, self.path.with_name('PrivateMissing.json')):
            self.rejected('freeze', '--replay', str(path), data=self.reference)
            self.assertEqual(self.authority(), {})

    def test_wrong_pipeline_role_cannot_emit_either_payload(self):
        rid = kb.add(self.root, self.path, 'synthetic://PrivateReplay', kind='pipeline-run',
                     metadata={'role': 'enet-export-evidence-v1'})
        before = self.authority()
        with self.assertRaises(ValueError):
            store.resolve(self.root, rid)
        for output in ('reference', 'replay'):
            self.rejected('resolve', '--record', rid, '--emit', output)
        self.assertEqual(self.authority(), before)
