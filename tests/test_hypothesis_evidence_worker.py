"""Automatic hypotheses use the existing locked worker; synthetic OCR is not accuracy evidence."""
from copy import deepcopy
import io
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

import numpy as np
import pymupdf

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import evidence_base as eb
import kb
import ocr_candidates as ocr
import reference_strokes as strokes
import reference_capacitor_bodies as caps
import reference_passive_bodies_v3 as resistors
import reference_port_graph as graphs
import reference_circuit_hypotheses as circuits
import schematic_evidence_store as store
import test_reference_lead_contacts as contact_fixtures
import test_reference_capacitor_bodies as capacitor_fixtures
import test_schematic_evidence_store as worker_fixtures


class HypothesisWorkerTests(unittest.TestCase):
    item = contact_fixtures.ContactStoreTests.item
    store = contact_fixtures.ContactStoreTests.store

    def setUp(self):
        contact_fixtures.ContactStoreTests.setUp(self)
        self.assertEqual(self.folder.drive.upper(), 'D:')
        # Two source-rendered capacitors joined by two buses. No supplied net labels.
        left, items = capacitor_fixtures.CapacitorTests().scene()
        gray = np.concatenate([left, left], axis=1)
        gray[25, 70:251] = 0
        gray[104, 70:251] = 0
        items[0]['id'] = 'c1'
        other = deepcopy(items[0])
        other.update(id='c2', text='C13', bbox=[v + (90 if i % 2 == 0 else 0) for i, v in enumerate(other['bbox'])])
        items.append(other)
        width, height = gray.shape[1] / 2, gray.shape[0] / 2
        image = pymupdf.Pixmap(pymupdf.csGRAY, gray.shape[1], gray.shape[0], gray.tobytes(), False)
        pdf = self.folder / 'parallel.pdf'
        with pymupdf.open() as doc:
            page = doc.new_page(width=width, height=height)
            page.insert_image(page.rect, stream=image.tobytes('png'))
            doc.save(pdf)
        self.sid = kb.add(self.root, pdf, 'test://parallel-caps', kind='datasheet', license='test-license')
        structure = eb.parse_pdf(self.root, self.sid)['structure_record_id']
        sr, _ = eb.load_record(self.root, structure)
        source, _ = eb.load_record(self.root, self.sid)
        png = self.folder / 'parallel.png'
        with pymupdf.open(pdf) as doc:
            png.write_bytes(doc[0].get_pixmap(dpi=72).tobytes('png'))
        preview = kb.add(self.root, png, 'test://parallel-preview', kind='pdf-page-preview', derived_from=self.sid, license='test-license')
        payload = deepcopy(self.payload)
        payload['source'] = dict(record_id=self.sid, sha256=source['sha256'])
        payload['structure'] = dict(record_id=structure, sha256=sr['sha256'])
        page = payload['pages'][0]
        page.update(preview_record_id=preview, rendered_image_sha256=kb.file_digest(png), pixel_size=[int(width), int(height)], pdf_size_points=[width, height])
        for item in items:
            a, b, c, d = item['bbox']
            item.update(pixel_quad=[[a,b],[c,b],[c,d],[a,d]], confidence=.2, assessment='candidate-unreviewed')
        page['items'] = items
        payload['summary']['candidate_lines'] = len(items)
        oid = ocr.import_candidate_payload(self.root, payload)[0]
        stroke = strokes.derive(self.root, self.sid, 1, [0,0,width,height])['record_id']
        cap = caps.derive(self.root, stroke, oid)['record_id']
        resistor = resistors.derive(self.root, stroke, oid)['record_id']
        self.gid = graphs.derive(self.root, resistor, cap)['record_id']
        self.cid = circuits.derive(self.root, self.gid)['record_id']
        self.candidate = circuits.resolve(self.root, self.cid)
        self.assertEqual(self.candidate['coverage']['components'], 2)
        island = self.candidate['islands'][0]
        self.assertEqual(len(island['net_hypotheses']), 2)
        drawing = json.loads((ROOT / 'examples/jlceda/schematic-source-v1.json').read_text('utf-8'))
        bindings = []
        port_targets = {}
        for index, component in enumerate(self.candidate['components']):
            target = drawing['components'][index]
            # Assign the two logical ports to the existing drawing's two terminals.
            pins = []
            for port_index, port in enumerate(component['ports']):
                pin = str(port_index + 1 if index == 0 else 2 - port_index)
                pins.append(dict(source_port=port['id'], symbol_pin=pin))
                port_targets[port['id']] = (target['id'], pin)
            bindings.append(dict(source_component=component['id'], target_component=target['id'],
                **{k:target[k] for k in ('symbol','designator','value','x','y','rotation')}, pins=pins))
        routes = []
        for net in island['net_hypotheses']:
            members = {port_targets[p] for p in net['port_ids']}
            route = next(n for n in drawing['nets'] if {(p['component'],p['pin']) for p in n['pins']} == members)
            routes.append(dict(net=net['id'], paths=route['paths']))
        plan = dict(schema_version=1, kind='jlceda-evidence-hypothesis-source',
            **{k:drawing[k] for k in ('namespace','title','unit','y_axis','symbols')},
            candidate_record_id=self.cid, island_id=island['id'], bindings=bindings, routes=routes)
        self.request = dict(schema_version=1, kind='jlceda-evidence-schematic-request', license_policy='require-declared', plan=plan)

    def test_formal_cli_archives_source_chain_and_restores(self):
        request = self.folder / 'request.json'
        request.write_bytes(eb.encode(self.request))
        output = self.folder / 'GeneratedSchematic'
        done = subprocess.run(['node',str(ROOT/'adapters/jlceda/build/evidence-schematic-cli.js'),
            '--input',str(request),'--output-dir',str(output),'--root',str(self.root),'--python',sys.executable],
            cwd=ROOT, capture_output=True, text=True, encoding='utf-8', timeout=90)
        self.assertEqual(done.returncode, 0, done.stderr)
        result = json.loads(done.stdout)
        self.assertEqual(result['source_freshness'], 'store-lock-held-through-archive')
        self.assertEqual(result['generation']['hypothesis_source']['source_authentication'], 'not-performed')
        self.assertEqual(result['provenance']['sources'][0]['graph_record_id'], self.gid)
        self.assertIn(self.sid, result['provenance']['dependency_record_ids'])
        receipt = result['evidence']['receipt_record_id']
        expected = store.replay_receipt(self.root, receipt)
        eb.build_index(self.root)
        self.assertTrue(eb.doctor(self.root)['ok'])
        eb.backup(self.root, self.folder/'backup.zip')
        eb.restore(self.folder/'backup.zip', self.folder/'restored')
        self.assertEqual(expected, store.replay_receipt(self.folder/'restored', receipt))
        self.revise_source()
        # Historical OCR/geometry replay is not yet supported, even if requested.
        for active in (True, False):
            with self.assertRaisesRegex(ValueError, 'Inactive|superseded'):
                store.replay_receipt(self.root, receipt, require_active=active)

    def revise_source(self):
        source, pdf = eb.load_record(self.root, self.sid)
        replacement = self.folder/'revision.pdf'
        replacement.write_bytes(pdf.read_bytes() + b'%revision')
        kb.add(self.root, replacement, source['source_uri'], kind=source['kind'], license=source['license'])

    def test_competing_writer_refused_during_ready_and_commit(self):
        stdout = io.BytesIO()
        output = self.folder/'GeneratedSchematic'
        checks = []
        def check_locked():
            code = ('import sys;sys.path.insert(0,sys.argv[1]);import kb;'
                    '\ntry:\n with kb.store_lock(__import__("pathlib").Path(sys.argv[2]),timeout=.05): pass'
                    '\nexcept TimeoutError: sys.exit(0)\nelse: sys.exit(7)')
            result = subprocess.run([sys.executable,'-c',code,str(ROOT/'scripts'),str(self.root)],
                cwd=ROOT,capture_output=True,text=True,timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            checks.append(True)
        def response():
            ready = json.loads(stdout.getvalue().splitlines()[0])
            check_locked()
            for name in store.FIXED_FILES:
                path = output/name
                path.parent.mkdir(parents=True,exist_ok=True)
                path.write_bytes(('synthetic-lock-test:'+name).encode())
            return eb.encode(dict(schema_version=1,kind='jlceda-evidence-schematic-finish',
                lease_id=ready['lease_id'],receipt={'state':'candidate','host_verification':'not-run'},
                files=[dict(path=n,sha256=kb.file_digest(output/n),byte_length=(output/n).stat().st_size)
                       for n in store.FIXED_FILES])) + b'\n'
        commit = store._commit
        def checked_commit(*args):
            check_locked()
            result = commit(*args)
            check_locked()
            return result
        with patch.object(store,'_commit',side_effect=checked_commit):
            result = store.run_worker(self.root,eb.encode(self.request),output,
                worker_fixtures.FinishInput(response),stdout)
        self.assertEqual(len(checks),3)
        self.assertEqual(store.replay_receipt(self.root,result['receipt_record_id'])['state'],'replayed-archive-chain')
        with kb.store_lock(self.root,timeout=.1):
            pass

    def test_inline_wrong_island_forged_and_evaluation_sources_refused_before_ready(self):
        requests = []
        inline = deepcopy(self.request)
        inline['plan']['candidate'] = self.candidate
        requests.append(inline)
        wrong = deepcopy(self.request)
        wrong['plan']['island_id'] = '0'*64
        requests.append(wrong)
        forged = deepcopy(self.candidate)
        forged['components'][0]['value'] = '10uF'
        fid = eb.save_artifact(self.root, forged, 'test://forged-hypothesis', 'pipeline-run', self.gid, metadata={'role':circuits.ROLE})
        evaluation = eb.save_artifact(self.root, self.candidate, 'test://evaluation-hypothesis', 'evaluation-report', self.gid)
        poisoned = eb.save_artifact(self.root, self.candidate, 'test://poisoned-hypothesis', 'pipeline-run', evaluation, metadata={'role':circuits.ROLE})
        for rid in (fid, poisoned):
            bad = deepcopy(self.request)
            bad['plan']['candidate_record_id'] = rid
            requests.append(bad)
        for bad in requests:
            stdout = io.BytesIO()
            with self.assertRaises(ValueError):
                store.run_worker(self.root, eb.encode(bad), self.folder/'GeneratedSchematic', io.BytesIO(), stdout)
            self.assertEqual(stdout.getvalue(), b'')
            self.assertFalse((self.folder/'GeneratedSchematic').exists())
        self.revise_source()
        with self.assertRaisesRegex(ValueError, 'Inactive|superseded'):
            store.resolve_request(self.root, eb.encode(self.request))

    def test_request_drawing_matches_canonical_contract(self):
        canonical = json.loads((ROOT/'contracts/hypothesis-schematic-source-v1.schema.json').read_text('utf-8'))
        actual = store.schema(store.SCHEMA).schema['$defs']
        self.assertEqual(set(actual['hypothesisSource']['properties']), set(canonical['properties']) - {'candidate'})
        def restore(value):
            if isinstance(value, dict):
                return {k:(v.replace('#/$defs/hypothesisDrawing_', '#/$defs/') if k=='$ref' else restore(v)) for k,v in value.items()}
            if isinstance(value, list):
                return [restore(v) for v in value]
            return value
        for key, value in canonical['$defs'].items():
            self.assertEqual(restore(actual['hypothesisDrawing_'+key]), value)
        for key, value in canonical['properties'].items():
            if key not in {'candidate','kind'}:
                self.assertEqual(restore(actual['hypothesisSource']['properties'][key]), value)


if __name__ == '__main__':
    unittest.main()
