import copy
import unittest

from scripts.validate_e5_independent_readback import validate


def receipt():
    artifacts = [
        {"kind": kind, "state": "equal", "original_sha256": "a" * 64, "reopened_sha256": "a" * 64, "locator": f"{kind}.json", "evidence_id": f"a-{kind}", "run_id": "run-1", "snapshot_id": "snap-1", "project_uuid": "project-1", "root_sha256": "b" * 64}
        for kind in ("manifest", "inventory", "schematic_page", "pcb_page", "enet")
    ]
    return {
        "schema_version": 2,
        "run_id": "run-1",
        "snapshot_id": "snap-1",
        "project_uuid": "project-1",
        "root_sha256": "b" * 64,
        "save_close": {"save": "saved", "close": "closed"},
        "independent_reopen": {
            "result": "reopened",
            "independent": True,
            "original_process_identity": {"instance_key": "key-1", "pid": 41, "started_at": "2026-12-23T00:00:00Z"},
            "process_identity": {"instance_key": "key-2", "pid": 42, "started_at": "2026-12-23T00:00:00Z"},
        },
        "artifact_comparisons": artifacts,
        "coverage_matrix": [
            {"kind": kind, "expected_count": 1, "observed_count": 1, "state": "complete", "coverage": "complete", "scope_basis": "frozen manifest inventory", "evidence_id": f"c-{kind}", "run_id": "run-1", "snapshot_id": "snap-1", "project_uuid": "project-1", "root_sha256": "b" * 64}
            for kind in ("manifest", "inventory", "schematic_page", "pcb_page", "enet")
        ],
        "revision_witness": {"verification_state": "verified", "authority": "project-revision", "verified_by": "trusted-verifier", "evidence_id": "w-1", "locator": "project/revision", "observed_value": "rev-1", "run_id": "run-1", "snapshot_id": "snap-1", "project_uuid": "project-1", "root_sha256": "b" * 64},
        "checks": {name: {"state": "passed", "evidence_id": f"e-{name}"} for name in ("pin_net", "pin_pad", "drc")},
    }


class E5IndependentReadbackContractTests(unittest.TestCase):
    def test_complete_shape_is_contract_accepted_only(self):
        result = validate(receipt())
        self.assertEqual(result["state"], "accepted")
        self.assertFalse(result["engineering_verified"])

    def test_missing_reopen_and_checks_fail_closed(self):
        value = receipt()
        value["independent_reopen"]["independent"] = False
        value["checks"]["drc"] = {"state": "not-executed", "evidence_id": "e-drc"}
        result = validate(value)
        self.assertEqual(result["state"], "blocked")
        self.assertIn("reopen-not-independent", result["blockers"])
        self.assertIn("drc-not-observed-pass", result["blockers"])

    def test_partial_active_board_does_not_satisfy_full_coverage(self):
        value = receipt()
        value["artifact_comparisons"] = [row for row in value["artifact_comparisons"] if row["kind"] != "pcb_page"]
        value["coverage_matrix"] = [row for row in value["coverage_matrix"] if row["kind"] != "pcb_page"]
        result = validate(value)
        self.assertEqual(result["state"], "blocked")
        self.assertIn("missing-artifact-kind:pcb_page", result["blockers"])
        self.assertIn("missing-coverage-kind:pcb_page", result["blockers"])

    def test_producer_assertion_without_witness_is_not_enough(self):
        value = copy.deepcopy(receipt())
        value["revision_witness"] = {"verification_state": "observed", "authority": "caller", "verified_by": "caller"}
        result = validate(value)
        self.assertEqual(result["state"], "blocked")
        self.assertIn("revision-witness-not-verified", result["blockers"])

    def test_digest_and_identity_mismatch_fail_even_when_state_claims_equal(self):
        value = receipt()
        value["artifact_comparisons"][0]["reopened_sha256"] = "c" * 64
        value["artifact_comparisons"][1]["run_id"] = "other-run"
        result = validate(value)
        self.assertIn("artifact-manifest-digest-mismatch", result["blockers"])
        self.assertIn("artifact-inventory-identity-mismatch", result["blockers"])

    def test_zero_or_duplicate_coverage_fails_closed(self):
        value = receipt()
        value["coverage_matrix"][0]["expected_count"] = 0
        value["coverage_matrix"].append(copy.deepcopy(value["coverage_matrix"][1]))
        result = validate(value)
        self.assertIn("coverage-manifest-invalid-count", result["blockers"])
        self.assertIn("duplicate-coverage-kind:inventory", result["blockers"])

    def test_reopened_instance_must_differ_from_original(self):
        value = receipt()
        value["independent_reopen"]["process_identity"]["instance_key"] = "key-1"
        result = validate(value)
        self.assertIn("reopen-process-instance-reused", result["blockers"])


if __name__ == "__main__":
    unittest.main()
