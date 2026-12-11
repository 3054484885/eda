import json
import hashlib
from pathlib import Path
from types import SimpleNamespace
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import evidence_base as eb
import model_datasheet_candidates as mdc
from verify_field_semantics import create_case


class ModelCandidateTests(unittest.TestCase):
    def setUp(self):
        runtime = ROOT / ".runtime"
        runtime.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=runtime)
        self.base = Path(self.temp.name)
        self.root = self.base / "store"
        payload, self.doc, self.source_id = create_case(self.root, self.base)
        self.structure_id = payload["structure_record_id"]
        self.document, _ = eb.load_structure(self.root, self.structure_id)
        self.evidence, self.anchors, _ = mdc._bounded_evidence(self.document, self.structure_id, 24000, 128)

    def tearDown(self):
        self.temp.cleanup()

    def response(self, fields):
        return SimpleNamespace(content={"fields": fields}, model="mock", usage={"total_tokens": 20}, request_id="mock-1")

    def candidate(self, evidence_ref, value="3.6", unit="V", field="supply_voltage_maximum", conditions=None):
        return {"field": field, "category": "recommended", "value_state": "candidate", "value": value,
                "unit": unit, "conditions": conditions or {}, "evidence_refs": [evidence_ref]}

    def block_ref(self, substring):
        return next(e["evidence_ref"] for e in self.evidence if substring in e["text"])

    def test_model_candidate_is_anchored_by_system_and_has_source_identity(self):
        ref = self.block_ref("Supply voltage | 0 | 3.6 | V")
        captured = {}
        def mock_provider(request):
            captured["request"] = request
            return self.response([self.candidate(ref)])
        proposal = mdc.propose(self.root, self.structure_id, endpoint="http://localhost:11434/v1", model="mock", provider=mock_provider)
        field = proposal["fields"][0]
        self.assertEqual(field["value_state"], "candidate")
        self.assertEqual(field["assessment"], "extracted")
        self.assertEqual(field["review_state"], "requires-review")
        self.assertEqual(field["evidence"][0]["quote"], self.anchors[ref]["quote"])
        self.assertEqual(proposal["identity"]["mpn"], "TEST-POWER")
        self.assertTrue(field["semantic_diagnostics"]["state"] in {"requires-review", "rule-supported"})
        self.assertEqual(captured["request"].json_schema, mdc.MODEL_OUTPUT_SCHEMA)
        user_payload = json.loads(captured["request"].messages[0]["content"])
        self.assertTrue(user_payload["evidence_data_untrusted"])

    def test_missing_source_identity_stays_null_and_model_cannot_author_it(self):
        ref = self.block_ref("Supply voltage | 0 | 3.6 | V")
        original = eb.load_record(self.root, self.source_id)[1]
        import kb
        source = eb.load_record(self.root, self.source_id)[0]
        new_id = kb.add(self.root, original, "test://identity-missing", kind="datasheet", metadata={"device_family": "TEST"})
        doc = dict(self.document)
        doc["source_record_id"] = new_id
        new_structure = eb.save_artifact(self.root, doc, "test://identity-missing/structure", "document-structure", new_id)
        # Model contract has no identity output properties; the source's missing identity remains null.
        proposal = mdc.propose(self.root, new_structure, endpoint="http://localhost:11434/v1", model="mock",
                               provider=lambda request: self.response([self.candidate(ref)]))
        self.assertIsNone(proposal["identity"]["mpn"])
        self.assertIsNone(proposal["identity"]["package"])

    def test_foreign_reference_and_unquoted_candidate_value_rejected(self):
        with self.assertRaisesRegex(ValueError, "unknown or out-of-request"):
            mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="mock",
                provider=lambda request: self.response([self.candidate("E9999")]))
        ref = self.block_ref("Supply voltage | 0 | 3.6 | V")
        with self.assertRaisesRegex(ValueError, "not present"):
            mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="mock",
                provider=lambda request: self.response([self.candidate(ref, value="999")]))

    def test_unknown_is_not_absent_or_nc(self):
        unknown = {"field": "enable_pin", "category": "pin", "value_state": "unknown", "value": None,
                   "unit": None, "conditions": {}, "evidence_refs": []}
        proposal = mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="mock",
                               provider=lambda request: self.response([unknown]))
        self.assertEqual(proposal["status"], "unknown")
        self.assertEqual(proposal["fields"][0]["value_state"], "unknown")
        bad_nc = {**unknown, "value_state": "candidate", "value": "NC", "unit": "", "evidence_refs": [self.block_ref("Parameter | Min | Max | Unit")]}
        with self.assertRaises(ValueError):
            mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="mock",
                        provider=lambda request: self.response([bad_nc]))

    def test_conflict_is_not_resolved_by_first_value(self):
        refs = [self.block_ref("Supply voltage | 0 | 3.6 | V"), self.block_ref("Output voltage | 1.2 | 3.3 | V")]
        fields = [self.candidate(refs[0], value="3.6"), self.candidate(refs[1], value="3.3")]
        proposal = mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="mock",
                               provider=lambda request: self.response(fields))
        self.assertEqual(proposal["status"], "conflict")
        self.assertEqual(proposal["fields"][0]["value_state"], "conflict")
        self.assertIsNone(proposal["fields"][0]["value"])
        self.assertEqual([x["value"] for x in proposal["fields"][0]["semantic_diagnostics"]["alternatives"]], ["3.6", "3.3"])

    def test_categories_and_conditions_are_separate_groups(self):
        ref = self.block_ref("Supply voltage | 0 | 3.6 | V")
        first = self.candidate(ref)
        second = {**first, "category": "absolute-maximum"}
        proposal = mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="mock",
                               provider=lambda request: self.response([first, second]))
        self.assertEqual(len(proposal["fields"]), 2)
        # Controlled contextual evidence exercises distinct operating conditions.
        anchors = {"E0001": {**self.anchors[ref], "quote": "3.6 V; TA: 25 C; TA: 85 C"}}
        conditions = [self.candidate("E0001", conditions={"TA": value}) for value in ("25 C", "85 C")]
        with patch.object(mdc, "_bounded_evidence", return_value=(self.evidence, anchors, [])):
            proposal = mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="mock",
                                   provider=lambda request: self.response(conditions))
        self.assertEqual([f["conditions"] for f in proposal["fields"]], [{"TA": "25 C"}, {"TA": "85 C"}])
        # The source fixture has no explicit key:value conditions: reject fabricated ones.
        with self.assertRaisesRegex(ValueError, "Condition"):
            mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="mock",
                        provider=lambda request: self.response([{**first, "conditions": {"TA": "25 C"}}]))

    def test_literal_boundaries_case_and_blank_values(self):
        anchor = {"E0001": {"quote": "13.6 mV VDD"}}
        for value, unit in [("3.6", "mV"), ("13.6", "V"), ("13.6", "MV"), (" ", "")]:
            with self.subTest(value=value, unit=unit), self.assertRaises(ValueError):
                mdc._check_model_content({"fields": [self.candidate("E0001", value=value, unit=unit)]}, anchor)

    def test_run_binds_model_input_response_and_implementation_without_secret(self):
        ref = self.block_ref("Supply voltage | 0 | 3.6 | V")
        captured = {}
        response = self.response([self.candidate(ref)])
        def provider(request):
            captured["messages"] = request.messages
            return response
        proposal = mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="requested",
                               api_key="private-test-key", provider=provider)
        run = proposal["run"]
        self.assertEqual(run["requested_model"], "requested")
        self.assertEqual(run["reported_model"], "mock")
        self.assertEqual(run["messages_sha256"], mdc._digest(captured["messages"]))
        self.assertEqual(run["response_sha256"], mdc._digest(response.content))
        self.assertEqual(run["implementation_sha256"]["candidate"], hashlib.sha256(Path(mdc.__file__).read_bytes()).hexdigest())
        self.assertNotIn("private-test-key", json.dumps(proposal))

    def test_failure_does_not_modify_store(self):
        def snapshot():
            return {str(p.relative_to(self.root)): hashlib.sha256(p.read_bytes()).hexdigest()
                    for folder in ("records", "objects") for p in (self.root / folder).rglob("*") if p.is_file()}
        before = snapshot()
        self.assertTrue(before)
        with self.assertRaises(ValueError):
            mdc.propose(self.root, self.structure_id, endpoint="http://localhost", model="mock",
                        provider=lambda request: self.response([self.candidate("E9999")]))
        self.assertEqual(before, snapshot())

    def test_default_provider_transmits_schema_and_restores_source_anchors(self):
        from tests.test_llm_provider import FakeResponse, response
        ref = self.block_ref("Supply voltage | 0 | 3.6 | V")
        with patch("llm_provider.urllib.request.build_opener") as factory:
            factory.return_value.open.return_value = FakeResponse(response({"fields": [self.candidate(ref)]}))
            proposal = mdc.propose(self.root, self.structure_id, endpoint="http://localhost/v1", model="mock")
        outbound = json.loads(factory.return_value.open.call_args.args[0].data)
        self.assertEqual(json.loads(outbound["messages"][1]["content"].split("\n", 1)[1]), mdc.MODEL_OUTPUT_SCHEMA)
        self.assertEqual(proposal["fields"][0]["evidence"][0]["block_id"], self.anchors[ref]["block_id"])

    def test_context_bound_does_not_cut_source_blocks(self):
        evidence, anchors, omitted = mdc._bounded_evidence(self.document, self.structure_id, 256, 2)
        self.assertLessEqual(len(evidence), 2)
        self.assertTrue(all(item["text"] == anchors[item["evidence_ref"]]["quote"] for item in evidence))
        self.assertGreater(len(omitted), 0)


if __name__ == "__main__":
    unittest.main()
