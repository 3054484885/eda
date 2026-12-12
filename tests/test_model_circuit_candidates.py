import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import sys

from scripts import llm_provider as lp
from scripts import model_circuit_candidates as candidate
from scripts import visual_evidence as visual
from tests.test_visual_evidence import pdf_bytes


def output():
    evidence = [{"page_ref": "P0001", "bbox": [10, 10, 190, 90]}]
    return {"status": "candidates", "unresolved": [], "circuits": [{
        "id": "circuit1", "title": None, "evidence": evidence, "unresolved": ["Local diagram only"],
        "components": [{"id": "symbol1", "refdes": None, "kind": "resistor", "value": None,
            "evidence": evidence, "pins": [
                {"id": "terminalA", "number": None, "name": None,
                 "connection_state": "connected", "evidence": evidence},
                {"id": "terminalB", "number": None, "name": None,
                 "connection_state": "unknown", "evidence": evidence}]}],
        "nets": [{"id": "net1", "name": None, "evidence": evidence,
                  "members": [{"component_id": "symbol1", "pin_id": "terminalA"}]}]}]}


class ModelCircuitCandidateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pdf = pdf_bytes()
        _, cls.manifest = visual.build_visual_messages(cls.pdf, [1], task="extract")
        cls.schema = json.loads(candidate.SCHEMA_PATH.read_text(encoding="utf-8"))

    def check(self, content):
        candidate.validate_graph(content, self.manifest, self.schema)

    def test_propose_sends_actual_pixels_and_preserves_unknown_physical_identity(self):
        response = output()
        captured = []
        def provider(request):
            captured.append(request)
            return lp.ChatCompletionResult(response, "fixture-no-model", None, "fixture1")
        result = candidate.propose(self.pdf, [1], endpoint="http://localhost/v1", model="fixture",
                                   provider=provider)
        self.assertEqual(result["assessment"], "extracted")
        self.assertFalse(result["engineering_verified"])
        self.assertEqual(result["coverage"], "partial-unverified")
        self.assertEqual(result["run"]["execution"], "injected-provider")
        self.assertIsNone(result["proposal"]["circuits"][0]["components"][0]["pins"][0]["number"])
        self.assertIn("image_url", captured[0].messages[0]["content"][2])
        response["circuits"].clear()
        self.assertEqual(len(result["proposal"]["circuits"]), 1)

    def test_unknown_and_unsupported_have_no_invented_empty_success(self):
        for status in ("unknown", "unsupported"):
            self.check({"status": status, "circuits": [], "unresolved": ["Unreadable image"]})
            with self.assertRaises(ValueError):
                self.check({"status": status, "circuits": [], "unresolved": []})
        with self.assertRaises(ValueError):
            self.check({"status": "candidates", "circuits": [], "unresolved": []})

    def test_missing_and_multiple_net_membership_rejected(self):
        for mutation in ("missing", "duplicate", "othernet", "wrongpin", "wrongcomponent"):
            content = output()
            nets = content["circuits"][0]["nets"]
            if mutation == "missing":
                nets.clear()
            elif mutation == "duplicate":
                nets[0]["members"].append(copy.deepcopy(nets[0]["members"][0]))
            elif mutation == "othernet":
                nets.append({**copy.deepcopy(nets[0]), "id": "net2"})
            elif mutation == "wrongpin":
                nets[0]["members"][0]["pin_id"] = "absent"
            else:
                nets[0]["members"][0]["component_id"] = "absent"
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                self.check(content)

    def test_unknown_nc_unconnected_never_silently_join_net(self):
        for state in ("unknown", "nc", "unconnected"):
            content = output()
            content["circuits"][0]["components"][0]["pins"][0]["connection_state"] = state
            with self.subTest(state=state), self.assertRaises(ValueError):
                self.check(content)

    def test_duplicate_graph_identities_rejected(self):
        for level in ("circuit", "component", "pin", "net", "refdes", "number"):
            content = output()
            circuit = content["circuits"][0]
            component = circuit["components"][0]
            if level == "circuit":
                content["circuits"].append(copy.deepcopy(circuit))
            elif level == "component":
                circuit["components"].append(copy.deepcopy(component))
            elif level == "pin":
                component["pins"].append(copy.deepcopy(component["pins"][0]))
            elif level == "net":
                circuit["nets"].append(copy.deepcopy(circuit["nets"][0]))
            elif level == "refdes":
                component["refdes"] = "R1"
                circuit["components"].append({**copy.deepcopy(component), "id": "symbol2"})
            else:
                for pin in component["pins"]:
                    pin["number"] = "1"
            with self.subTest(level=level), self.assertRaises(ValueError):
                self.check(content)

    def test_bad_pages_regions_and_nonfinite_coordinates_rejected(self):
        for box in ([10, 10, 5, 20], [0, 0, 301, 200], [0, 0, 0, 0], [0, 0, float("nan"), 10]):
            content = output()
            content["circuits"][0]["evidence"] = [{"page_ref": "P0001", "bbox": box}]
            with self.subTest(box=box), self.assertRaises(ValueError):
                self.check(content)
        content = output()
        content["circuits"][0]["evidence"] = [{"page_ref": "P0002", "bbox": [1, 1, 5, 5]}]
        with self.assertRaises(ValueError):
            self.check(content)

    def test_fake_review_and_library_fields_rejected_by_authoritative_schema(self):
        from jsonschema import ValidationError
        for key in ("reviewer", "engineering_verified", "libraryUuid"):
            content = output()
            content[key] = "invented"
            with self.subTest(key=key), self.assertRaises(ValidationError):
                self.check(content)

    def test_blank_observed_values_are_not_valid_identity(self):
        content = output()
        content["circuits"][0]["components"][0]["refdes"] = " "
        with self.assertRaises(ValueError):
            self.check(content)

    def test_injected_provider_still_requires_valid_configuration_and_result(self):
        calls = []
        def provider(request):
            calls.append(request)
            return output()
        with self.assertRaises(lp.ProviderConfigurationError):
            candidate.propose(self.pdf, [1], endpoint="https://remote.example", model="x", provider=provider)
        self.assertEqual(calls, [])
        with self.assertRaises(ValueError):
            candidate.propose(self.pdf, [1], endpoint="http://localhost", model="x", provider=provider)

    def test_cli_creates_private_proposal_and_never_repeats_existing_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.pdf"
            source.write_bytes(self.pdf)
            # CLI deliberately limits publication-sensitive output to .runtime.
            run = Path(candidate.__file__).resolve().parents[1] / ".runtime" / (Path(directory).name + "-circuit-cli")
            argv = ["model_circuit_candidates", "--pdf", str(source), "--pages", "1",
                    "--endpoint", "http://localhost/v1", "--model", "fixture", "--run-dir", str(run)]
            try:
                with patch.object(sys, "argv", argv), patch.object(candidate.lp, "complete_json") as service:
                    service.return_value = lp.ChatCompletionResult(output(), "fixture", None, None)
                    self.assertEqual(candidate.main(), 0)
                    self.assertEqual(service.call_count, 1)
                    proposal = json.loads((run / "proposal.json").read_text(encoding="utf-8"))
                    self.assertEqual(proposal["run"]["execution"], "compatible-service")
                    self.assertFalse(proposal["engineering_verified"])
                    with self.assertRaises(SystemExit):
                        candidate.main()
                    self.assertEqual(service.call_count, 1)
            finally:
                if run.exists():
                    for item in run.iterdir():
                        item.unlink()
                    run.rmdir()

    def test_cli_failure_retains_safe_receipt_without_candidate_success(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.pdf"
            source.write_bytes(self.pdf)
            run = Path(candidate.__file__).resolve().parents[1] / ".runtime" / (Path(directory).name + "-circuit-failure")
            argv = ["model_circuit_candidates", "--pdf", str(source), "--pages", "1",
                    "--endpoint", "http://localhost/v1", "--model", "fixture", "--run-dir", str(run)]
            try:
                with patch.object(sys, "argv", argv), patch.object(candidate.lp, "complete_json") as service:
                    service.side_effect = lp.ProviderTransportError("private-prompt-and-key")
                    self.assertEqual(candidate.main(), 1)
                    receipt = (run / "receipt.json").read_text(encoding="utf-8")
                    self.assertNotIn("private-prompt-and-key", receipt)
                    self.assertFalse(json.loads(receipt)["ok"])
                    self.assertFalse((run / "proposal.json").exists())
                    self.assertEqual(service.call_count, 1)
            finally:
                if run.exists():
                    for item in run.iterdir():
                        item.unlink()
                    run.rmdir()


if __name__ == "__main__":
    unittest.main()
