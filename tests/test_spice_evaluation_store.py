"""Reconstructed raw evidence, isolation and failure behavior for metric records."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import evidence_base as eb
import kb
from module_evidence import COMPOSITE_LICENSE
import spice_evaluation_store as store
import spice_model_runner as mr
import spice_runner as sr
from test_spice_model_runner import prepare


class EvaluationStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT/'.runtime')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.fixture, self.model, self.request = prepare(self.folder)
        self.root = self.fixture['root']
        self.path = self.folder/'request.json'
        self.path.write_bytes(eb.encode(self.request))
        self.solver = self.folder/'bin/solver.exe'
        self.solver.parent.mkdir()
        self.solver.write_bytes(b'Explicit fake solver for unit tests')
        self.run = self.folder/'run'
        self.report = mr.simulate_model(self.root, self.path, self.solver, self.run, only_d=False, runner=self.fake)
        self.plan = dict(schema_version=1, kind='spice-numerical-evaluation-plan', evaluation_id='window',
            scope='numerical-testbench-only', report_sha256=sr.digest((self.run/'report.json').read_bytes()),
            threshold_basis=dict(kind='developer-testbench', reason='Explicit synthetic divider comparison'),
            metrics=[dict(id='output', node='OUT', statistic='operating-point', window=None,
                          bounds=dict(lower_v='7', upper_v='9'))])
        self.plan_file = self.folder/'metric.json'
        self.plan_file.write_bytes(eb.encode(self.plan))

    def fake(self, args, directory, environment, timeout):
        (directory/'waveform.raw').write_bytes(b'Title: synthetic\nDate: fixed\nCommand: fixture\n'
            b'Plotname: Operating Point\nFlags: real\nNo. Variables: 2\nNo. Points: 1\n'
            b'Variables:\n0 v(n1) voltage\n1 v(n2) voltage\nValues:\n0 12\n8\n')
        (directory/'solver.log').write_bytes(b'No. of Data Rows : 1\n')
        return dict(transport='completed', exit_code=0, error=None, duration_ms=1, stdout_bytes=b'', stderr_bytes=b'')

    def import_result(self):
        return store.import_evaluation(self.root, self.run, self.plan_file)

    def save_report(self, report):
        (self.run/'report.json').write_bytes(eb.encode(report))
        self.plan['report_sha256'] = sr.digest((self.run/'report.json').read_bytes())
        self.plan_file.write_bytes(eb.encode(self.plan))

    def test_archive_reconstruct_is_idempotent_and_does_not_pollute_search(self):
        eb.build_index(self.root)
        before = eb.evaluation_snapshot(self.root)['units']
        archived = self.import_result()
        resolved = store.resolve_evaluation(self.root, archived['evaluation_record_id'])
        self.assertTrue(resolved['reconstructed'])
        self.assertEqual(resolved['result']['evaluation'], archived['evaluation'])
        self.assertEqual(resolved['result']['provenance']['execution_authentication'], 'caller-supplied-unverified')
        count = len(eb.verified_records(self.root))
        self.assertEqual(self.import_result()['evaluation_record_id'], archived['evaluation_record_id'])
        self.assertEqual(len(eb.verified_records(self.root)), count)
        eb.build_index(self.root)
        self.assertEqual(eb.evaluation_snapshot(self.root)['units'], before)
        self.assertIn(archived['evaluation_record_id'], kb.evaluation_record_ids(eb.verified_records(self.root)))

    def test_raw_mapping_schema_and_startup_forgery_rejected_before_writes(self):
        original_files = store.read_run(self.run)
        count = len(eb.verified_records(self.root))
        for change in ('raw', 'mapping', 'schema', 'startup', 'state'):
            for name, data in original_files.items():
                (self.run/name).write_bytes(data)
            report = copy.deepcopy(self.report)
            if change == 'raw':
                report['numerical_result']['node_voltages_v']['OUT'] = [9.0]
            elif change == 'mapping':
                report['mapping']['nodes']['OUT'] = 'n1'
            elif change == 'schema':
                report['request_schema_sha256'] = '0'*64
            elif change == 'startup':
                data = b'.include external.lib\n'
                (self.run/'empty-scripts/spinit').write_bytes(data)
                report['files']['empty-scripts/spinit'].update(bytes=len(data), sha256=sr.digest(data))
            else:
                report['summary']['electrical_acceptance'] = 'passed'
            self.save_report(report)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.import_result()
            self.assertEqual(len(eb.verified_records(self.root)), count)

    def test_wrong_hash_duplicate_plan_and_unexpected_file_never_write(self):
        count = len(eb.verified_records(self.root))
        self.plan['report_sha256'] = '0'*64
        self.plan_file.write_bytes(eb.encode(self.plan))
        with self.assertRaisesRegex(ValueError, 'exact report'):
            self.import_result()
        self.plan_file.write_bytes(b'{"schema_version":1,"schema_version":1}')
        with self.assertRaises(ValueError):
            self.import_result()
        (self.run/'extra.txt').write_bytes(b'Unexpected artifact')
        with self.assertRaisesRegex(ValueError, 'Unexpected run files'):
            self.import_result()
        self.assertEqual(len(eb.verified_records(self.root)), count)

    def test_failed_report_archives_unknown_not_an_engineering_pass(self):
        failed = self.folder/'failed'
        def fail(args, directory, environment, timeout):
            return dict(transport='completed', exit_code=1, error=None, duration_ms=1,
                        stdout_bytes=b'', stderr_bytes=b'Explicit synthetic failure')
        mr.simulate_model(self.root, self.path, self.solver, failed, only_d=False, runner=fail)
        self.run = failed
        self.plan['report_sha256'] = sr.digest((failed/'report.json').read_bytes())
        self.plan_file.write_bytes(eb.encode(self.plan))
        saved = self.import_result()
        self.assertEqual(store.resolve_evaluation(self.root, saved['evaluation_record_id'])['result']['provenance']['numerical_reconstruction'], 'not-available')

    def test_source_revision_needs_explicit_history_after_archive(self):
        saved = self.import_result()
        self.model.write_bytes(self.model.read_bytes()+b'* new revision\n')
        kb.add(self.root, self.model, 'synthetic://r17/model', kind='pipeline-run')
        with self.assertRaisesRegex(ValueError, 'superseded'):
            store.resolve_evaluation(self.root, saved['evaluation_record_id'])
        historical = store.resolve_evaluation(self.root, saved['evaluation_record_id'], require_active=False)
        self.assertTrue(historical['provenance']['historical_access'])
        self.assertFalse(historical['provenance']['active'])

    def test_new_threshold_revision_is_separate_and_old_needs_history(self):
        first = self.import_result()
        self.plan['metrics'][0]['bounds'] = dict(lower_v='8.1', upper_v='9')
        self.plan_file.write_bytes(eb.encode(self.plan))
        second = self.import_result()
        self.assertEqual(first['bundle_record_id'], second['bundle_record_id'])
        self.assertNotEqual(first['evaluation_record_id'], second['evaluation_record_id'])
        self.assertEqual(second['evaluation']['summary']['state'], 'fail')
        with self.assertRaisesRegex(ValueError, 'superseded'):
            store.resolve_evaluation(self.root, first['evaluation_record_id'])
        self.assertFalse(store.resolve_evaluation(self.root, first['evaluation_record_id'], require_active=False)['provenance']['active'])
        self.assertTrue(store.resolve_evaluation(self.root, second['evaluation_record_id'])['provenance']['active'])

    def test_rehashed_result_forgery_is_not_self_authenticated(self):
        saved = self.import_result()
        record, path = eb.load_record(self.root, saved['evaluation_record_id'])
        payload = json.loads(path.read_text('utf-8'))
        payload['provenance']['execution_authentication'] = 'verified'
        file = self.folder/'forged.json'
        file.write_bytes(eb.encode(payload))
        forged = kb.add(self.root, file, 'synthetic://r18/forged', kind='evaluation-report',
                        derived_from=record['derived_from'], license=COMPOSITE_LICENSE,
                        metadata={'role': store.RESULT_ROLE})
        with self.assertRaisesRegex(ValueError, 'reconstruction'):
            store.resolve_evaluation(self.root, forged)

    def test_reparented_bundle_does_not_switch_model_provenance(self):
        saved = self.import_result()
        bundle, path = eb.load_record(self.root, saved['bundle_record_id'])
        manifest = json.loads(path.read_text('utf-8'))
        # A valid record ID is not sufficient to become the source packet.
        other = self.fixture['model_plan']['model_record_id']
        manifest['packet_record_id'] = other
        for entry in manifest['files']:
            record, data_path = eb.load_record(self.root, entry['record_id'])
            entry['record_id'] = kb.add(self.root, data_path, 'synthetic://wrong-parent/'+entry['name'],
                kind='pipeline-run', derived_from=other, license=COMPOSITE_LICENSE,
                metadata={'role':store.ARTIFACT_ROLE, 'name':entry['name']})
        file = self.folder/'reparented.json'
        file.write_bytes(eb.encode(manifest))
        wrong_bundle = kb.add(self.root,file,'synthetic://wrong-bundle',kind='pipeline-run',derived_from=other,
                              license=COMPOSITE_LICENSE,metadata={'role':store.BUNDLE_ROLE})
        _, plan_path = eb.load_record(self.root,saved['plan_record_id'])
        plan = kb.add(self.root,plan_path,'synthetic://wrong-plan',kind='evaluation-report',derived_from=wrong_bundle,
                      license=COMPOSITE_LICENSE,metadata={'role':store.PLAN_ROLE})
        record,path = eb.load_record(self.root,saved['evaluation_record_id'])
        payload = json.loads(path.read_text('utf-8'))
        payload['bundle_record_id'] = wrong_bundle
        file.write_bytes(eb.encode(payload))
        target = kb.add(self.root,file,'synthetic://wrong-result',kind='evaluation-report',derived_from=plan,
                        license=COMPOSITE_LICENSE,metadata={'role':store.RESULT_ROLE})
        with self.assertRaisesRegex(ValueError, 'parent differs'):
            store.resolve_evaluation(self.root,target)


if __name__ == '__main__':
    unittest.main()
