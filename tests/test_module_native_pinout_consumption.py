"""Module v4 consumes replayed native scope evidence, never approves design reuse."""
import copy
import json
from pathlib import Path
import subprocess
import sys
import unittest
from jsonschema import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import evidence_base as eb
import kb
import module_evidence as me
import pinout_scope as scope
from enet_module_store import import_candidate
from verify_jlceda_enet import normalize_source
import test_pinout_scope as scope_fixtures


def module_candidate(root, folder, *, mpn='DEV', package='MS', pins=None):
    """Explicitly synthetic ENET bytes; not a captured EDA project."""
    if pins is None:
        pins = {'1': 'GND', '2': 'FB', '3': 'GND', '4': 'NC', '01': 'GND'}
    component = dict(props={'MPN': mpn, 'Package': package},
        pinInfoMap={n: dict(name=name, number=n, net='', props={}) for n, name in pins.items()})
    raw = dict(version='2.0.0', components={'core': component, 'unlinked': component},
               designRule={}, differentialPair={}, netClass={}, equalLengthNetGroup={})
    report = folder / 'synthetic-module.json'
    report.write_bytes(eb.encode(normalize_source(json.dumps(raw))))
    return import_candidate(root, report, ['core', 'unlinked'],
                            'synthetic://native-module/export', 'test-only')['candidate_record_id']


class NativeModuleConsumptionTests(unittest.TestCase):
    def setUp(self):
        self.fixture = scope_fixtures.ScopeTests('test_ordinary_ground_and_exposed_pad_stay_separate')
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.root, self.base = self.fixture.root, self.fixture.base
        self.rid = self.fixture.derive()
        self.cid = module_candidate(self.root, self.base)
        self.plan = dict(schema_version=4, kind='module-evidence-plan', binding_id='native-module-v4',
            candidate_record_id=self.cid, links=[], native_pinouts=[dict(component_id='core',
                scope_record_id=self.rid, identity_properties=dict(mpn='MPN', package='Package'))])

    def build(self):
        return me.build_packet(self.root, eb.encode(self.plan))

    def test_full_provider_report_roles_dependencies_and_coverage(self):
        packet = self.build()
        a = packet['native_pinout_associations'][0]
        self.assertEqual(a['report'], scope.resolve(self.root, self.rid))
        self.assertEqual([r['role'] for r in a['report']['scope']['inventory']],
                         ['side-lead', 'side-lead', 'exposed-pad'])
        self.assertEqual(a['identity_comparison']['mpn']['state'], 'literal-match')
        self.assertEqual(a['identity_comparison']['package']['state'], 'literal-match')
        states = {p['export_number']: p['state'] for p in a['pin_comparisons']}
        self.assertEqual(states['1'], 'literal-match')
        self.assertEqual(states['3'], 'literal-match')
        self.assertEqual(states['01'], 'number-not-observed')
        self.assertEqual(states['4'], 'number-not-observed')
        self.assertEqual(a['unrepresented_inventory_indices'], [])
        deps = {d['record_id'] for d in packet['dependencies']}
        self.assertTrue({self.rid, self.fixture.pid, self.fixture.sid, self.fixture.source} <= deps)
        self.assertEqual(packet['coverage']['unlinked_component_ids'], ['unlinked'])
        self.assertEqual(a['design_use'], 'not-authorized')
        self.assertEqual(a['applicability'], 'not-evaluated')
        self.assertEqual(packet['physical_pin_verification'], 'not-run')
        a['report']['scope']['inventory'].clear()
        self.assertEqual(len(self.build()['native_pinout_associations'][0]['report']['scope']['inventory']), 3)

    def test_suffix_and_missing_identity_are_not_repaired(self):
        self.plan['native_pinouts'][0]['identity_properties']['mpn'] = 'Package'
        a = self.build()['native_pinout_associations'][0]
        self.assertEqual(a['identity_comparison']['mpn']['state'], 'literal-difference')
        self.plan['native_pinouts'][0]['identity_properties']['mpn'] = None
        self.assertEqual(self.build()['native_pinout_associations'][0]['identity_comparison']['mpn']['state'], 'unknown')
        self.plan['native_pinouts'][0]['identity_properties']['mpn'] = 'MPN'
        self.plan['candidate_record_id'] = module_candidate(self.root, self.base, mpn='DEV#PBF', package='MSE16')
        a = self.build()['native_pinout_associations'][0]
        self.assertEqual(a['identity_comparison']['mpn']['state'], 'literal-difference')
        self.assertEqual(a['identity_comparison']['package']['state'], 'literal-difference')

    def test_name_difference_missing_pad_and_unknown_caption_remain_visible(self):
        self.plan['candidate_record_id'] = module_candidate(self.root, self.base, pins={'1': 'GND', '2': 'VOUT'})
        a = self.build()['native_pinout_associations'][0]
        self.assertEqual(a['pin_comparisons'][1]['state'], 'name-difference')
        self.assertEqual(a['unrepresented_inventory_indices'], [2])
        request = dict(self.fixture.request, device_block_id=None, package_block_id=None, pad_statement_block_id=None)
        path = self.base / 'unknown-request.json'
        path.write_bytes(eb.encode(request))
        self.plan['native_pinouts'][0]['scope_record_id'] = scope.derive(self.root, self.fixture.pid, path)['record_id']
        a = self.build()['native_pinout_associations'][0]
        self.assertEqual(a['identity_comparison']['mpn']['state'], 'unknown')
        self.assertEqual(a['report']['scope']['exposed_pad']['state'], 'unresolved')
        self.assertEqual(a['report']['scope']['completeness'], 'not-proven')

    def test_wrong_report_forgery_and_unselected_component_rejected(self):
        link = self.plan['native_pinouts'][0]
        link['component_id'] = 'absent'
        with self.assertRaisesRegex(ValueError, 'selected module component'):
            self.build()
        link['component_id'] = 'core'
        link['scope_record_id'] = self.fixture.pid
        with self.assertRaises(ValidationError):
            self.build()
        original = scope.resolve(self.root, self.rid)
        original['scope']['inventory'][0]['name'] = 'NC'
        link['scope_record_id'] = eb.save_artifact(self.root, original, 'test://module-forged', 'pipeline-run', self.fixture.pid)
        with self.assertRaisesRegex(ValueError, 'full current replay'):
            self.build()

    def test_duplicate_and_empty_native_bindings_rejected(self):
        self.plan['native_pinouts'].append(copy.deepcopy(self.plan['native_pinouts'][0]))
        self.plan['native_pinouts'][1]['identity_properties']['mpn'] = None
        with self.assertRaisesRegex(ValueError, 'Duplicate native'):
            self.build()
        self.plan['native_pinouts'] = []
        with self.assertRaises(ValidationError):
            self.build()

    def test_archive_cli_forgery_restore_and_source_supersession(self):
        path = self.base / 'plan.json'
        path.write_bytes(eb.encode(self.plan))
        cmd = [sys.executable, str(scope.ROOT / 'scripts/module_evidence.py'), '--root', str(self.root)]
        result = subprocess.run(cmd + ['import', '--plan', str(path)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        archived = json.loads(result.stdout)
        before = me.resolve_packet(self.root, archived['packet_record_id'])
        packet = copy.deepcopy(before['packet'])
        packet['native_pinout_associations'][0]['pin_comparisons'][0]['state'] = 'name-difference'
        forged_path = self.base / 'forged-packet.json'
        forged_path.write_bytes(eb.encode(packet))
        forged = kb.add(self.root, forged_path, 'test://forged-native-packet', kind='pipeline-run',
                        derived_from=archived['plan_record_id'], license=me.COMPOSITE_LICENSE,
                        metadata={'role': 'module-evidence-packet-v4'})
        with self.assertRaisesRegex(ValueError, 'authoritative evidence reconstruction'):
            me.resolve_packet(self.root, forged)
        eb.build_index(self.root)
        self.assertTrue(eb.doctor(self.root)['ok'])
        self.assertFalse(any(u.get('record_id') == archived['packet_record_id']
                             for u in eb.evaluation_snapshot(self.root)['units']))
        eb.backup(self.root, self.base / 'backup.zip')
        restored = self.base / 'restored'
        eb.restore(self.base / 'backup.zip', restored)
        eb.build_index(restored)
        self.assertEqual(before, me.resolve_packet(restored, archived['packet_record_id']))
        self.assertTrue(eb.doctor(restored)['ok'])
        kb.add(self.root, self.fixture.path, 'test://module-new-native-source', kind='datasheet',
               supersedes=[self.fixture.source])
        for active in (True, False):
            with self.assertRaisesRegex(ValueError, 'superseded|inactive'):
                me.resolve_packet(self.root, archived['packet_record_id'], require_active=active)


if __name__ == '__main__':
    unittest.main()
