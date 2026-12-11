import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import evidence_base as eb
import kb
import llm_provider as lp
import model_candidate_runs as runs
from verify_field_semantics import create_case


class ModelRunTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT / ".runtime")
        self.base = Path(self.temp.name)
        self.root = self.base / "store"
        assertions, _, self.source_id = create_case(self.root, self.base)
        self.structure_id = assertions["structure_record_id"]

    def tearDown(self):
        self.temp.cleanup()

    @staticmethod
    def reply(messages):
        payload = json.loads(messages[0]["content"])["evidence_data_untrusted"][0]
        ref = next(e["evidence_ref"] for e in payload["evidence"] if "Supply voltage | 0 | 3.6 | V" in e["text"])
        return {"fields": [{"field": "supply_voltage_maximum", "category": "recommended", "value_state": "candidate",
                            "value": "3.6", "unit": "V", "conditions": {}, "evidence_refs": [ref]}]}

    def generate(self):
        return runs.generate(self.root, self.structure_id, endpoint="http://localhost/v1", model="fixture",
            api_key="do-not-store-key", provider=lambda req: lp.ChatCompletionResult(self.reply(req.messages), "fixture", None, "fixture-1"))

    def test_archive_reconstruct_restore_and_no_index_pollution(self):
        eb.build_index(self.root)
        kb.rebuild(self.root)
        corpus_before = eb.corpus_id(eb.verified_records(self.root))
        fields_before = eb.fields(self.root)
        bundle = self.generate()
        self.assertNotIn("do-not-store-key", json.dumps(bundle))
        result = runs.archive(self.root, bundle)
        again = runs.archive(self.root, bundle)
        self.assertEqual(result["run_record_id"], again["run_record_id"])
        loaded = runs.show(self.root, result["run_record_id"])
        self.assertTrue(loaded["reconstructed"])
        self.assertFalse(loaded["engineering_verified"])
        self.assertEqual(bundle, loaded["bundle"])
        self.assertEqual(corpus_before, eb.corpus_id(eb.verified_records(self.root)))
        eb.build_index(self.root)
        kb.rebuild(self.root)
        self.assertEqual(fields_before, eb.fields(self.root))
        self.assertTrue(eb.doctor(self.root)["ok"])
        archive = self.base / "backup.zip"
        eb.backup(self.root, archive)
        restored = self.base / "restored"
        eb.restore(archive, restored)
        self.assertEqual(bundle, runs.show(restored, result["run_record_id"])["bundle"])

    def test_rehashed_response_and_proposal_tampering_rejected_without_writes(self):
        bundle = self.generate()
        before = len(kb.read_records(self.root))
        for target in ("response", "proposal", "messages", "schema"):
            bad = copy.deepcopy(bundle)
            if target == "response":
                bad["exchange"]["response"]["content"]["fields"][0]["value"] = "999"
                bad["proposal"]["run"]["response_sha256"] = runs.candidates._digest(bad["exchange"]["response"]["content"])
            elif target == "proposal":
                bad["proposal"]["fields"][0]["value"] = "999"
            elif target == "messages":
                bad["exchange"]["messages"][0]["content"] = "changed"
                bad["proposal"]["run"]["messages_sha256"] = runs.candidates._digest(bad["exchange"]["messages"])
            else:
                bad["exchange"]["json_schema"] = {}
                bad["proposal"]["run"]["output_schema_sha256"] = runs.candidates._digest({})
            with self.subTest(target=target), self.assertRaises(ValueError):
                runs.archive(self.root, bad)
            self.assertEqual(before, len(kb.read_records(self.root)))

    def test_stale_source_requires_explicit_historical_readback(self):
        result = runs.archive(self.root, self.generate())
        source, path = eb.load_record(self.root, self.source_id)
        kb.add(self.root, path, source["source_uri"], kind="datasheet", metadata={**source["metadata"], "revision": "B"}, supersedes=[self.source_id])
        with self.assertRaisesRegex(ValueError, "active"):
            runs.show(self.root, result["run_record_id"])
        self.assertTrue(runs.show(self.root, result["run_record_id"], allow_historical=True)["historical"])

    def test_wrong_parent_and_license_rejected(self):
        bundle = self.generate()
        path = self.base / "run.json"
        path.write_bytes(eb.encode(bundle))
        wrong = kb.add(self.root, path, "test://wrong-parent", kind="pipeline-run", derived_from=self.source_id,
                       metadata={"adapter": runs.ADAPTER})
        with self.assertRaisesRegex(ValueError, "parent or license"):
            runs.show(self.root, wrong)
        wrong_license = kb.add(self.root, path, "test://wrong-license", kind="pipeline-run", derived_from=self.structure_id,
                               license="wrong-license", metadata={"adapter": runs.ADAPTER})
        with self.assertRaisesRegex(ValueError, "parent or license"):
            runs.show(self.root, wrong_license)

    def test_evaluation_ancestor_rejected_even_for_historical_replay(self):
        bundle = self.generate()
        source, path = eb.load_record(self.root, self.source_id)
        evaluation = eb.save_artifact(self.root, {"label": "must-not-feed-model"}, "test://eval", "evaluation-report", self.source_id)
        derived = kb.add(self.root, path, "test://evaluation-descendant", kind="datasheet", derived_from=evaluation, metadata=source["metadata"])
        document, _ = eb.load_structure(self.root, self.structure_id)
        document["source_record_id"] = derived
        structure_id = eb.save_artifact(self.root, document, "test://eval-structure", "document-structure", derived)
        with self.assertRaisesRegex(ValueError, "Evaluation"):
            runs.generate(self.root, structure_id, endpoint="http://localhost", model="fixture",
                          provider=lambda req: self.fail("Evaluation reached model"))
        with self.assertRaisesRegex(ValueError, "Evaluation"):
            runs._eligible(self.root, structure_id, allow_historical=True)

    def test_failed_provider_does_not_archive_a_success(self):
        before = len(kb.read_records(self.root))
        def failed(_request):
            raise lp.ProviderTransportError("fixture transport failure")
        with self.assertRaises(lp.ProviderTransportError):
            runs.generate(self.root, self.structure_id, endpoint="http://localhost", model="fixture", provider=failed)
        self.assertEqual(before, len(kb.read_records(self.root)))

    def test_cli_with_loopback_http_fixture(self):
        captured = []
        reply = self.reply
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                captured.append(body)
                content = reply([body["messages"][-1]])
                data = json.dumps({"id": "loopback-1", "model": "http-fixture", "choices": [{"message": {"content": json.dumps(content)}}]}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            def log_message(self, *_):
                pass
        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                process = subprocess.run([sys.executable, str(ROOT / "scripts/model_candidate_runs.py"), "--root", str(self.root),
                    "generate", self.structure_id, "--endpoint", f"http://127.0.0.1:{server.server_port}/v1", "--model", "http-fixture"],
                    capture_output=True, encoding="utf-8", timeout=30)
            finally:
                server.shutdown()
                thread.join(timeout=5)
        self.assertEqual(process.returncode, 0, process.stdout + process.stderr)
        result = json.loads(process.stdout)
        self.assertTrue(runs.show(self.root, result["run_record_id"])["reconstructed"])
        self.assertEqual(len(captured), 1)
        self.assertIn("Required output JSON Schema", captured[0]["messages"][1]["content"])


if __name__ == "__main__":
    unittest.main()
