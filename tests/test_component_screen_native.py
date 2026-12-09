"""Screen v2 keeps numeric coverage separate from native applicability review."""
import copy
import json
from pathlib import Path
import subprocess
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import component_screen as cs
import evidence_base as eb
import kb
import module_evidence as me
import test_pinout_scope as scope_fixtures
from test_component_screen import add_packet, requirements
from test_range_constraints import kernel_path


class NativeScreenTests(unittest.TestCase):
    def setUp(self):
        self.fixture = scope_fixtures.ScopeTests('test_ordinary_ground_and_exposed_pad_stay_separate')
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.root, self.base = self.fixture.root, self.fixture.base
        self.scope_id = self.fixture.derive()
        self.range = add_packet(self.base / 'numeric', self.root, 'TEST-SCREEN', '3.6', 'native-screen')
        self.plan = copy.deepcopy(self.range['packet_plan'])
        self.plan.update(schema_version=4, binding_id='native-screen-v4', native_pinouts=[dict(
            component_id='core', scope_record_id=self.scope_id,
            identity_properties=dict(mpn='MPN', package='Package'))])
        self.packet_id = self.archive_packet()
        self.kernel = kernel_path()
        path = self.base / 'requirements.json'
        path.write_bytes(eb.encode(requirements()))
        self.requirements_id = cs.import_requirements(self.root, path, self.kernel)['record_id']

    def archive_packet(self):
        path = self.base / 'native-plan.json'
        path.write_bytes(eb.encode(self.plan))
        return me.import_packet(self.root, path)['packet_record_id']

    def build(self, version=2, packet_id=None):
        plan = dict(schema_version=version, kind='component-screen-plan', screen_id='native-screen',
                    requirements_record_id=self.requirements_id,
                    packet_record_ids=[packet_id or self.packet_id])
        return cs.screen_frozen(self.root, eb.encode(plan), self.kernel)

    def test_covered_ranges_cannot_hide_native_identity_pin_and_pad_gaps(self):
        result = self.build()
        candidate = result['candidates'][0]
        self.assertEqual(candidate['range_decision_state'], 'range-covered')
        self.assertEqual(candidate['counts']['required_covered'], 1)
        self.assertEqual(candidate['decision_state'], 'needs-native-review')
        self.assertEqual(candidate['native_review_state'], 'required')
        self.assertEqual(result['shortlist'], [])
        native = candidate['native_evidence'][0]
        self.assertEqual(native['scope_record_id'], self.scope_id)
        self.assertEqual(native['packet_association_index'], 0)
        self.assertTrue({'identity-literal-difference', 'pin-literal-difference',
                         'source-pins-unrepresented', 'applicability-not-evaluated'} <= set(native['reason_codes']))
        self.assertEqual(native['pin_comparisons'][0]['export_name'], 'VIN')
        native['reason_codes'].clear()
        self.assertTrue(self.build()['candidates'][0]['native_evidence'][0]['reason_codes'])

    def test_v1_stays_explicit_and_v2_discovers_both_supported_roles(self):
        self.assertEqual(cs.discover_packets(self.root)['packet_record_ids'], [self.range['packet_id']])
        self.assertEqual(set(cs.discover_packets(self.root, version=2)['packet_record_ids']),
                         {self.range['packet_id'], self.packet_id})
        with self.assertRaisesRegex(ValueError, 'explicitly supported screening'):
            self.build(version=1)
        old = self.build(version=1, packet_id=self.range['packet_id'])
        self.assertNotIn('native_review_state', old['candidates'][0])
        v2 = self.build(packet_id=self.range['packet_id'])['candidates'][0]
        self.assertEqual(v2['native_review_state'], 'not-supplied')
        self.assertEqual(v2['native_evidence'], [])
        self.assertEqual(v2['decision_state'], 'range-covered')

    def test_outside_and_missing_ranges_keep_numeric_failure_and_native_observations(self):
        spec = requirements()
        spec['items'][0]['criterion']['requested']['upper']['value'] = '8'
        path = self.base / 'outside-requirements.json'
        path.write_bytes(eb.encode(spec))
        self.requirements_id = cs.import_requirements(self.root, path, self.kernel)['record_id']
        c = self.build()['candidates'][0]
        self.assertEqual(c['decision_state'], 'ruled-out-by-range')
        self.assertEqual(c['range_decision_state'], 'ruled-out-by-range')
        self.assertTrue(c['native_evidence'])
        self.plan['links'] = []
        self.packet_id = self.archive_packet()
        c = self.build()['candidates'][0]
        self.assertEqual(c['decision_state'], 'needs-evidence')
        self.assertEqual(c['native_review_state'], 'required')
        self.assertTrue(c['native_evidence'])

    def test_unknown_native_identity_is_preserved(self):
        self.plan['native_pinouts'][0]['identity_properties'] = dict(mpn=None, package=None)
        self.packet_id = self.archive_packet()
        native = self.build()['candidates'][0]['native_evidence'][0]
        self.assertIn('identity-unknown', native['reason_codes'])
        self.assertNotIn('identity-literal-difference', native['reason_codes'])
        self.assertEqual(native['identity_comparison']['mpn']['state'], 'unknown')

    def test_cli_archive_forgery_replay_restore_and_source_invalidation(self):
        cmd = [sys.executable, str(Path(__file__).resolve().parents[1] / 'scripts/component_screen.py')]
        args = cmd + ['--root', str(self.root), '--kernel', str(self.kernel), '--screen-version', '2',
                      'import', '--requirements', self.requirements_id, '--screen-id', 'native-archived']
        result = subprocess.run(args, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        rid = json.loads(result.stdout)['record_id']
        before = cs.resolve_screen(self.root, rid, self.kernel)
        eb.backup(self.root, self.base / 'screen-backup.zip')
        restored = self.base / 'restored-screen'
        eb.restore(self.base / 'screen-backup.zip', restored)
        self.assertEqual(before['result'], cs.resolve_screen(restored, rid, self.kernel)['result'])
        forged = copy.deepcopy(before['result'])
        candidate = next(c for c in forged['candidates'] if c['packet_record_id'] == self.packet_id)
        candidate['native_evidence'][0]['reason_codes'] = ['applicability-not-evaluated']
        path = self.base / 'forged-screen.json'
        path.write_bytes(eb.encode(forged))
        fid = kb.add(self.root, path, 'component-screen://native-archived', kind='pipeline-run',
                     license=me.COMPOSITE_LICENSE, derived_from=self.requirements_id,
                     metadata={'role': 'component-screen-result-v2'})
        with self.assertRaisesRegex(ValueError, 'frozen evidence recomputation'):
            cs.resolve_screen(self.root, fid, self.kernel)
        eb.build_index(restored)
        self.assertTrue(eb.doctor(restored)['ok'])
        self.assertFalse(any(u.get('record_id') in (rid, fid) for u in eb.evaluation_snapshot(restored)['units']))
        kb.add(restored, self.fixture.path, 'test://new-native-screen-source', kind='datasheet',
               supersedes=[self.fixture.source])
        for active in (True, False):
            with self.assertRaisesRegex(ValueError, 'superseded|inactive'):
                cs.resolve_screen(restored, rid, self.kernel, require_active=active)
        with self.assertRaisesRegex(ValueError, 'inactive'):
            cs.discover_packets(restored, version=2)

    def test_canonical_comparison_contracts_are_shared(self):
        screen = me.schema('component-screen-result-v2.schema.json').schema
        module = me.schema('module-evidence-packet-v4.schema.json').schema
        a = screen['properties']['candidates']['items']['properties']['native_evidence']['items']['properties']
        b = module['properties']['native_pinout_associations']['items']['properties']
        for field in ('identity_comparison', 'pin_comparisons', 'unrepresented_inventory_indices'):
            self.assertEqual(a[field], b[field])


if __name__ == '__main__':
    unittest.main()
