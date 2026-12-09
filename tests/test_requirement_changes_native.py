"""Native pin review survives explicit requirement checkpoint upgrades and replay."""
from copy import deepcopy
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import component_screen as cs
import evidence_base as eb
import kb
import module_evidence as me
import requirement_changes as changes
import test_component_screen_native as native
from test_component_screen import requirements
from test_requirement_changes import change_kernel_path


class NativeCheckpointTests(unittest.TestCase):
    def setUp(self):
        self.f = native.NativeScreenTests('test_unknown_native_identity_is_preserved')
        self.f.setUp()
        self.addCleanup(self.f.doCleanups)
        self.root, self.base = self.f.root, self.f.base
        self.range, self.change = self.f.kernel, change_kernel_path()
        self.rid, self.spec = self.f.requirements_id, requirements()

    def save(self, change_id, previous=None, spec=None, locks=(), version=2):
        return changes.import_current(self.root, 'native-power', change_id, self.rid, previous,
            eb.encode(self.spec if spec is None else spec), list(locks), self.range, self.change,
            version=version)['record_id']

    def resolve(self, rid, active=True):
        return changes.resolve_checkpoint(self.root, rid, self.range, self.change, require_active=active)['result']

    def candidate(self, value):
        return next(c for c in value['candidates'] if c['packet_record_id'] == self.f.packet_id)

    def append_preference(self):
        value = deepcopy(self.spec)
        value['items'].append(dict(id='note', priority='preference',
            origin=dict(kind='system-assumption', text='Synthetic revision experiment'),
            criterion=dict(kind='unimplemented', domain='other', description='Synthetic optional constraint')))
        return value

    def forge(self, value, role='requirement-checkpoint-v2'):
        path = self.base / 'forged.json'
        path.write_bytes(eb.encode(value))
        previous = value['plan']['previous_checkpoint_record_id']
        return kb.add(self.root, path, 'requirement-checkpoint://' + value['plan']['project_id'], kind='pipeline-run',
            derived_from=self.rid, supersedes=[] if previous is None else [previous],
            license=me.COMPOSITE_LICENSE, metadata={'role': role})

    def test_revision_keeps_native_reasons_and_requirement_locks(self):
        first = self.save('init', locks=['vin'])
        second = self.save('append', first, self.append_preference(), locks=['vin'])
        a, b = self.resolve(first, False), self.resolve(second)
        self.assertEqual((a['schema_version'], b['revision']), (2, 2))
        self.assertEqual(b['inherited_lock_ids'], ['vin'])
        ca, cb = self.candidate(a), self.candidate(b)
        self.assertEqual(ca['native_evidence'], cb['native_evidence'])
        self.assertEqual(cb['range_decision_state'], 'range-covered')
        self.assertEqual(cb['decision_state'], 'needs-native-review')
        self.assertNotIn(dict(packet_record_id=self.f.packet_id, component_id='core'), b['shortlist'])
        raw = deepcopy(self.spec)
        raw['items'][0]['criterion']['requested']['upper']['value'] = '8'
        count = len(eb.verified_records(self.root))
        with self.assertRaisesRegex(ValueError, 'Locked requirement conflict'):
            self.save('locked-bad', second, raw, locks=['vin'])
        self.assertEqual(len(eb.verified_records(self.root)), count)

    def test_explicit_upgrade_preserves_ancestor_and_cannot_downgrade(self):
        first = self.save('legacy', locks=['vin'], version=1)
        old = self.resolve(first)
        second = self.save('upgrade', first, locks=['vin'])
        new = self.resolve(second)
        self.assertEqual(self.resolve(first, False), old)
        self.assertEqual(new['plan']['previous_checkpoint_record_id'], first)
        self.assertEqual(new['inherited_lock_ids'], ['vin'])
        self.assertEqual(self.candidate(new)['decision_state'], 'needs-native-review')
        count = len(eb.verified_records(self.root))
        with self.assertRaisesRegex(ValueError, 'downgrade'):
            self.save('downgrade', second, locks=['vin'], version=1)
        self.assertEqual(len(eb.verified_records(self.root)), count)

    def test_historical_retry_uses_frozen_version_and_pool(self):
        first = self.save('init')
        self.save('append', first, self.append_preference())
        with patch.object(cs, '_discover', side_effect=AssertionError('Rediscovered retry')):
            response = changes.import_current(self.root, 'native-power', 'init', self.rid, None,
                eb.encode(self.spec), [], self.range, self.change, version=2)
        self.assertEqual(response, dict(record_id=first, idempotent=True, active=False))
        with self.assertRaisesRegex(ValueError, 'different intent'):
            self.save('init', version=1)

    def test_rehashed_native_reason_and_role_forgery_are_rejected(self):
        first = self.save('init')
        value = self.resolve(first)
        value['plan']['project_id'] = 'forged-native-reasons'
        self.candidate(value)['native_evidence'][0]['reason_codes'] = ['applicability-not-evaluated']
        forged = self.forge(value)
        with self.assertRaisesRegex(ValueError, 'recomputation'):
            self.resolve(forged, False)
        value['plan']['change_id'] = 'wrong-role'
        value['plan']['project_id'] = 'forged-native-role'
        wrong_role = self.forge(value, role='requirement-checkpoint-v1')
        with self.assertRaisesRegex(ValueError, 'role'):
            self.resolve(wrong_role, False)

    def test_cross_version_hidden_branch_is_rejected(self):
        first = self.save('legacy', version=1)
        second = self.save('upgrade', first)
        branch = self.resolve(second)
        branch['plan']['change_id'] = 'hidden-sibling'
        forged = self.forge(branch)
        with self.assertRaisesRegex(ValueError, 'branch'):
            self.resolve(forged, False)

    def test_cli_backup_restore_and_expired_native_ancestor(self):
        proposed = self.base / 'proposed.json'
        proposed.write_bytes(eb.encode(self.spec))
        command = [sys.executable, str(ROOT / 'scripts/requirement_changes.py'), '--root', str(self.root),
            '--range-kernel', str(self.range), '--change-kernel', str(self.change), '--checkpoint-version', '2',
            'import-current', '--project-id', 'native-power', '--change-id', 'cli-init',
            '--requirements', self.rid, '--proposed', str(proposed)]
        response = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(response.returncode, 0, response.stdout + response.stderr)
        rid = kb.read_json_from_bytes(response.stdout.encode())['record_id']
        before = self.resolve(rid)
        eb.backup(self.root, self.base / 'backup.zip')
        restored = self.base / 'restored'
        eb.restore(self.base / 'backup.zip', restored)
        after = changes.resolve_checkpoint(restored, rid, self.range, self.change)['result']
        self.assertEqual(before, after)
        eb.build_index(restored)
        self.assertTrue(eb.doctor(restored)['ok'])
        self.assertFalse(any(u.get('record_id') == rid for u in eb.evaluation_snapshot(restored)['units']))
        # Upstream native providers currently refuse inactive sources even during
        # historical replay. Expose that limitation rather than skipping ancestry.
        kb.add(restored, self.f.fixture.path, 'test://new-native-source', kind='datasheet',
               supersedes=[self.f.fixture.source])
        for active in (True, False):
            with self.assertRaisesRegex(ValueError, 'superseded|inactive'):
                changes.resolve_checkpoint(restored, rid, self.range, self.change, require_active=active)

    def test_native_range_failure_remains_visible_after_unlocked_revision(self):
        first = self.save('init')
        value = deepcopy(self.spec)
        value['items'][0]['origin'] = dict(kind='system-assumption', text='Synthetic outside-range revision')
        value['items'][0]['criterion']['requested']['upper']['value'] = '8'
        second = self.save('outside', first, value)
        candidate = self.candidate(self.resolve(second))
        self.assertEqual(candidate['decision_state'], 'ruled-out-by-range')
        self.assertEqual(candidate['range_decision_state'], 'ruled-out-by-range')
        self.assertTrue(candidate['native_evidence'])

    def test_v2_embedded_contracts_and_strict_version(self):
        plan = deepcopy(me.schema('requirement-change-plan-v2.schema.json').schema)
        result = me.schema('requirement-checkpoint-v2.schema.json').schema
        plan.pop('$schema'); plan.pop('$id')
        self.assertEqual(result['properties']['plan'], plan)
        self.assertEqual(result['properties']['candidates'],
            me.schema('component-screen-result-v2.schema.json').schema['properties']['candidates'])
        for version in (True, 2.0, 3, '2'):
            with self.assertRaisesRegex(ValueError, 'Unsupported checkpoint version'):
                self.save('invalid', version=version)


if __name__ == '__main__':
    unittest.main()
