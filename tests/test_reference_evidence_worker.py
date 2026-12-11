"""Store-backed reference source uses the existing lease/archive/replay protocol."""
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import pymupdf

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import evidence_base as eb
import kb
import reference_circuit as ref
import schematic_evidence_store as store
from test_reference_schematic_source import fixture


class ReferenceWorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name);self.assertEqual(self.folder.drive.upper(),'D:')
        self.root=self.folder/'store'
        p=fixture();pdf=self.folder/'source.pdf'
        with pymupdf.open() as doc:
            doc.new_page(width=300,height=300);doc.save(pdf)
        self.sid=kb.add(self.root,pdf,'test://reference-pdf',kind='document',license='test-license')
        p['candidate']['region']['source_record_id']=self.sid
        source=self.folder/'candidate.json';source.write_bytes(eb.encode(p['candidate']))
        self.cid=ref.ingest(self.root,source,'test://reference-candidate')['record_id']
        p.pop('candidate');p['candidate_record_id']=self.cid;p['kind']='jlceda-evidence-reference-source'
        self.request=dict(schema_version=1,kind='jlceda-evidence-schematic-request',license_policy='require-declared',plan=p)

    def test_formal_cli_generates_archives_and_restores_reference_dependencies(self):
        request=self.folder/'request.json';request.write_bytes(eb.encode(self.request))
        output=self.folder/'GeneratedSchematic'
        done=subprocess.run(['node',str(ROOT/'adapters/jlceda/build/evidence-schematic-cli.js'),
            '--input',str(request),'--output-dir',str(output),'--root',str(self.root),'--python',str(ROOT/'.venv/Scripts/python.exe')],
            cwd=ROOT,capture_output=True,text=True,encoding='utf-8',timeout=60)
        self.assertEqual(done.returncode,0,done.stderr)
        result=json.loads(done.stdout)
        self.assertEqual(result['source_freshness'],'store-lock-held-through-archive')
        self.assertEqual(result['generation']['reference_source']['source_authentication'],'not-performed')
        source=result['provenance']['sources'][0]
        self.assertEqual(source['candidate_record_id'],self.cid)
        self.assertEqual(source['design_use'],'not-authorized')
        receipt=result['evidence']['receipt_record_id']
        chain=store.replay_receipt(self.root,receipt)
        self.assertEqual(chain['state'],'replayed-archive-chain')
        eb.backup(self.root,self.folder/'backup.zip')
        eb.restore(self.folder/'backup.zip',self.folder/'restored')
        self.assertEqual(chain,store.replay_receipt(self.folder/'restored',receipt))
        replacement=self.folder/'new.pdf';replacement.write_bytes(b'revised source')
        kb.add(self.root,replacement,'test://reference-pdf',kind='document',supersedes=[self.sid])
        with self.assertRaisesRegex(ValueError,'Inactive|superseded'):
            store.replay_receipt(self.root,receipt)
        self.assertTrue(store.replay_receipt(self.root,receipt,require_active=False)['historical_access'])

    def test_inline_candidate_and_stale_source_refused_before_ready(self):
        bad=json.loads(json.dumps(self.request));bad['plan']['candidate']=fixture()['candidate']
        with self.assertRaises(ValueError):store.resolve_request(self.root,eb.encode(bad))
        replacement=self.folder/'new.pdf';replacement.write_bytes(b'revised source')
        kb.add(self.root,replacement,'test://reference-pdf',kind='document',supersedes=[self.sid])
        stdout=io.BytesIO()
        with self.assertRaisesRegex(ValueError,'Inactive|superseded'):
            store.run_worker(self.root,eb.encode(self.request),self.folder/'GeneratedSchematic',io.BytesIO(),stdout)
        self.assertEqual(stdout.getvalue(),b'')
        self.assertFalse((self.folder/'GeneratedSchematic').exists())

    def test_request_drawing_schema_matches_canonical_contract(self):
        canonical=json.loads((ROOT/'contracts/reference-schematic-source-v1.schema.json').read_text('utf-8'))
        actual=store.schema(store.SCHEMA).schema['$defs']
        self.assertEqual(set(actual['referenceSource']['properties']),set(canonical['properties'])-{'candidate'})
        def restore(v):
            if isinstance(v,dict):return {k:(x.replace('#/$defs/referenceDrawing_','#/$defs/') if k=='$ref' else restore(x)) for k,x in v.items()}
            if isinstance(v,list):return [restore(x) for x in v]
            return v
        for key,value in canonical['$defs'].items():
            self.assertEqual(restore(actual['referenceDrawing_'+key]),value)
        for key,value in canonical['properties'].items():
            if key not in {'candidate','kind'}:
                self.assertEqual(restore(actual['referenceSource']['properties'][key]),value)


if __name__=='__main__':unittest.main()
