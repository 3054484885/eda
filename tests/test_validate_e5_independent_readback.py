import copy
import unittest

from scripts.validate_e5_independent_readback import validate
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path


def receipt():
    artifacts = [
        {"kind": kind, "state": "equal", "original_sha256": "a" * 64, "reopened_sha256": "a" * 64, "locator": f"{kind}.json", "evidence_id": f"a-{kind}", "run_id": "run-reader", "snapshot_id": "snap-1", "project_uuid": "project-2", "root_sha256": "b" * 64, "expected_count": 1, "observed_count": 1, "items": [{"locator": f"{kind}.json", "original_sha256": "a" * 64, "reopened_sha256": "a" * 64, "kind": kind, "snapshot_id": "snap-1", "root_sha256": "b" * 64, "project_uuid": "project-2", "run_id": "run-reader"}]}
        for kind in ("manifest", "inventory", "schematic_page", "pcb_page", "simulation_file", "hierarchy_block", "enet")
    ]
    for artifact in artifacts:
        artifact["expected_identity_set_sha256"] = hashlib.sha256(json.dumps([artifact["locator"]], ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
        artifact["observed_identity_set_sha256"] = artifact["expected_identity_set_sha256"]
    return {
        "schema_version": 3,
        "run_id": "run-reader",
        "snapshot_id": "snap-1",
        "project_uuid": "project-2",
        "root_sha256": "b" * 64,
        "lineage": {"saved_snapshot_id":"snap-saved", "saved_root_sha256":"b"*64, "saved_inventory_sha256":"c"*64, "reopen_copy_snapshot_id":"snap-1", "reopen_copy_root_sha256":"b"*64, "reopen_copy_inventory_sha256":"c"*64, "copy_evidence_id":"ev-copy"},
        "launches": [
            {"role": "writer", "run_id": "run-writer", "snapshot_id": "snap-1", "root_sha256": "b" * 64, "project_uuid": "project-1", "opened_root_sha256": "b" * 64, "opened_inventory_sha256": "c" * 64, "input_process_instance_key":"key-parent", "started_at": "2026-12-23T00:00:00Z", "finished_at": "2026-12-23T00:01:00Z", "exit_observed_at":"2026-12-23T00:01:05Z", "saved_snapshot_sealed_at":"2026-12-23T00:01:10Z", "exit_state": "confirmed-exit", "process_identity": {"instance_key": "key-1", "pid": 41, "started_at": "2026-12-23T00:00:00Z"}},
            {"role": "reader", "run_id": "run-reader", "snapshot_id": "snap-1", "root_sha256": "b" * 64, "project_uuid": "project-2", "opened_root_sha256": "b" * 64, "opened_inventory_sha256": "c" * 64, "started_at": "2026-12-23T00:02:00Z", "finished_at": "2026-12-23T00:03:00Z", "exit_state": "active-readback-complete", "process_identity": {"instance_key": "key-2", "pid": 42, "started_at": "2026-12-23T00:02:00Z"}},
        ],
        "save_close": {"run_id": "run-writer", "process_identity":{"instance_key":"key-1","pid":41,"started_at":"2026-12-23T00:00:00Z"}, "save": "saved", "save_evidence_id": "save-1", "persist_barrier":"drained", "persist_evidence_id":"persist-1", "close": "closed", "close_evidence_id": "close-1", "tab_state":"absent", "tab_close_evidence_id":"tab-closed-1", "possible_residual_pids": []},
        "independent_reopen": {
            "result": "reopened",
            "independent": True,
            "original_process_identity": {"instance_key": "key-1", "pid": 41, "started_at": "2026-12-23T00:00:00Z"},
            "process_identity": {"instance_key": "key-2", "pid": 42, "started_at": "2026-12-23T00:02:00Z"},
            "run_id": "run-reader", "saved_copy_root_sha256": "b" * 64, "saved_copy_inventory_sha256": "c" * 64, "saved_copy_evidence_id": "saved-copy-1", "saved_copy_project_uuid": "project-2",
        },
        "artifact_comparisons": artifacts,
        "coverage_matrix": [
            {"kind": kind, "expected_count": 1, "observed_count": 1, "state": "complete", "coverage": "complete", "scope_basis": "frozen manifest inventory", "evidence_id": f"c-{kind}", "enumerator_id": "manifest-enumerator-v1", "inventory_evidence_id": "inventory-1", "scope_basis_evidence_id":"inventory-1", "enumerated_identity_set_sha256":"a"*64, "matched_identity_set_sha256":"a"*64, "run_id": "run-reader", "snapshot_id": "snap-1", "project_uuid": "project-2", "root_sha256": "b" * 64}
            for kind in ("manifest", "inventory", "schematic_page", "pcb_page", "simulation_file", "hierarchy_block", "enet")
        ],
        "revision_witness": {"verification_state": "verified", "authority": "project-revision", "verified_by": "trusted-verifier", "evidence_id": "w-1", "locator": "project/revision", "observed_value": "rev-1", "run_id": "run-reader", "snapshot_id": "snap-1", "project_uuid": "project-2", "root_sha256": "b" * 64},
        "checks": {name: {"state": "passed", "execution_state": "executed", "evidence_id": f"e-{name}", "run_id": "run-reader", "snapshot_id": "snap-1", "root_sha256": "b" * 64, "project_uuid": "project-2"} for name in ("pin_net", "pin_pad", "drc")},
    }


class E5IndependentReadbackContractTests(unittest.TestCase):
    def test_complete_shape_is_contract_accepted_only(self):
        result = validate(receipt(), trusted_authority_verifiers={"trusted-verifier"})
        self.assertEqual(result["state"], "accepted")
        self.assertFalse(result["engineering_verified"])

    def test_canonical_json_schema_is_used_by_validator(self):
        value = receipt()
        del value["lineage"]["saved_root_sha256"]
        result = validate(value)
        self.assertTrue(any(blocker.startswith("schema-invalid:lineage") for blocker in result["blockers"]))

    def test_schema_blocks_unsupported_artifact_before_semantic_checks(self):
        value = receipt()
        value["artifact_comparisons"][0]["kind"] = "unsupported_kind"
        result = validate(value)
        self.assertTrue(any(blocker.startswith("schema-invalid:artifact_comparisons") for blocker in result["blockers"]))

    def test_cli_returns_nonzero_when_receipt_is_blocked(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / ".runtime") as temp_dir:
            receipt_path = Path(temp_dir) / "blocked.json"
            receipt_path.write_text("{}", encoding="utf-8")
            completed = subprocess.run([sys.executable, "scripts/validate_e5_independent_readback.py", str(receipt_path)], cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, check=False)
        self.assertEqual(completed.returncode, 2)
        self.assertIn('"state": "blocked"', completed.stdout)

    def test_cli_rejects_duplicate_json_members(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / ".runtime") as temp_dir:
            receipt_path = Path(temp_dir) / "duplicate.json"
            receipt_path.write_text('{"schema_version":3,"schema_version":3}', encoding="utf-8")
            completed = subprocess.run([sys.executable, "scripts/validate_e5_independent_readback.py", str(receipt_path)], cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, check=False)
        self.assertEqual(completed.returncode, 2)
        self.assertIn('"state": "blocked"', completed.stdout)
        self.assertIn("invalid-receipt:ValueError", completed.stdout)

    def test_cli_rejects_non_json_numeric_constants(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / ".runtime") as temp_dir:
            receipt_path = Path(temp_dir) / "constant.json"
            receipt_path.write_text('{"schema_version":NaN}', encoding="utf-8")
            completed = subprocess.run([sys.executable, "scripts/validate_e5_independent_readback.py", str(receipt_path)], cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, check=False)
        self.assertEqual(completed.returncode, 2)
        self.assertIn("invalid-receipt:ValueError", completed.stdout)

    def test_self_declared_verifier_is_not_trusted_by_default(self):
        self.assertIn("revision-witness-not-verified", validate(receipt())["blockers"])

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
        value["artifact_comparisons"][1]["project_uuid"] = "other-project"
        result = validate(value)
        self.assertIn("artifact-manifest-digest-mismatch", result["blockers"])
        self.assertIn("artifact-inventory-identity-mismatch", result["blockers"])

    def test_zero_or_duplicate_coverage_fails_closed(self):
        value = receipt()
        value["coverage_matrix"][0]["expected_count"] = 0
        value["coverage_matrix"].append(copy.deepcopy(value["coverage_matrix"][1]))
        result = validate(value)
        self.assertIn("coverage-manifest-count-mismatch", result["blockers"])
        self.assertIn("duplicate-coverage-kind:inventory", result["blockers"])

    def test_reopened_instance_must_differ_from_original(self):
        value = receipt()
        value["independent_reopen"]["process_identity"]["instance_key"] = "key-1"
        result = validate(value)
        self.assertIn("reopen-process-instance-reused", result["blockers"])

    def test_writer_and_reader_must_be_distinct_ordered_process_runs(self):
        value = receipt()
        value["launches"][1]["run_id"] = value["launches"][0]["run_id"]
        value["launches"][1]["started_at"] = "2026-12-23T00:00:30Z"
        result = validate(value)
        self.assertIn("launch-run-reused", result["blockers"])
        self.assertIn("launch-order-not-proven", result["blockers"])

    def test_reader_must_start_after_writer_exit_and_snapshot_seal(self):
        value = receipt()
        value["launches"][1]["started_at"] = "2026-12-23T00:01:08Z"
        result = validate(value)
        self.assertIn("launch-order-not-proven", result["blockers"])

    def test_missing_exit_or_seal_timestamp_fails_closed(self):
        value = receipt()
        value["launches"][0].pop("saved_snapshot_sealed_at")
        result = validate(value)
        self.assertIn("saved-snapshot-seal-time-not-proven", result["blockers"])
        self.assertIn("launch-order-not-proven", result["blockers"])

    def test_saved_copy_must_match_second_process_project_and_exact_root(self):
        value = receipt()
        value["independent_reopen"]["saved_copy_root_sha256"] = "f" * 64
        result = validate(value)
        self.assertIn("reader-root-does-not-match-saved-copy", result["blockers"])

    def test_each_covered_page_or_simulation_item_requires_per_item_digest(self):
        value = receipt()
        value["artifact_comparisons"][3]["items"].append({"locator": "pcb/second.epcb2", "original_sha256": "a" * 64, "reopened_sha256": "f" * 64})
        result = validate(value)
        self.assertIn("artifact-pcb_page-incomplete-items", result["blockers"])
        self.assertIn("artifact-pcb_page-item-1-digest-mismatch", result["blockers"])

    def test_expected_artifact_set_must_match_enumerated_items(self):
        value = receipt()
        value["artifact_comparisons"][0]["expected_identity_set_sha256"] = "d" * 64
        self.assertIn("artifact-manifest-expected-set-does-not-match-items", validate(value)["blockers"])

    def test_coverage_counts_must_match_artifact_item_counts(self):
        value = receipt()
        row = next(x for x in value["coverage_matrix"] if x["kind"] == "manifest")
        row["expected_count"] = row["observed_count"] = 2
        self.assertIn("coverage-manifest-artifact-count-mismatch", validate(value)["blockers"])

    def test_unknown_artifact_type_is_rejected(self):
        value = receipt()
        extra = copy.deepcopy(value["artifact_comparisons"][0])
        extra["kind"] = "vendor_private_blob"
        value["artifact_comparisons"].append(extra)
        self.assertIn("unsupported-artifact-kind:vendor_private_blob", validate(value)["blockers"])

    def test_reports_with_unknown_chronology_or_checks_not_executed_are_blocked(self):
        value = receipt()
        value["launches"][1].pop("started_at")
        value["checks"]["drc"]["execution_state"] = "not-executed"
        result = validate(value)
        self.assertIn("launch-order-not-proven", result["blockers"])
        self.assertIn("drc-not-observed-pass", result["blockers"])

    def test_naive_and_invalid_timestamps_block_without_raising(self):
        value = receipt()
        value["launches"][1]["started_at"] = "2026-12-23T00:02:00"
        self.assertIn("launch-order-not-proven", validate(value)["blockers"])

    def test_timestamp_order_uses_offsets_not_string_order(self):
        value = receipt()
        value["launches"][0]["finished_at"] = "2026-12-23T02:00:00+02:00"
        value["launches"][1]["started_at"] = "2026-12-23T01:30:00+02:00"
        self.assertIn("launch-order-not-proven", validate(value, trusted_authority_verifiers={"trusted-verifier"})["blockers"])
        value["launches"][1]["started_at"] = "not-a-time"
        self.assertIn("launch-order-not-proven", validate(value)["blockers"])

    def test_evidence_must_bind_to_reader_run_and_project(self):
        value = receipt()
        value["revision_witness"]["run_id"] = "run-writer"
        result = validate(value)
        self.assertIn("revision-witness-identity-mismatch", result["blockers"])

    def test_reader_must_open_copy_created_from_writer_saved_root(self):
        value = receipt()
        value["launches"][1]["opened_root_sha256"] = "f" * 64
        result = validate(value)
        self.assertIn("reader-root-does-not-match-saved-copy", result["blockers"])

    def test_receipt_root_must_link_to_saved_snapshot_copy(self):
        value = receipt()
        value["launches"][1]["snapshot_id"] = "other-snapshot"
        value["independent_reopen"]["saved_copy_root_sha256"] = value["root_sha256"]
        value["launches"][1]["opened_root_sha256"] = value["root_sha256"]
        value["launches"][1]["opened_inventory_sha256"] = value["independent_reopen"]["saved_copy_inventory_sha256"]
        result = validate(value)
        self.assertIn("launch-reader-identity-mismatch", result["blockers"])

    def test_saved_snapshot_and_reopen_copy_roots_cannot_be_self_consistently_changed(self):
        value = receipt()
        value["lineage"]["reopen_copy_root_sha256"] = "f" * 64
        value["launches"][1]["opened_root_sha256"] = "f" * 64
        value["independent_reopen"]["saved_copy_root_sha256"] = "f" * 64
        self.assertIn("saved-snapshot-and-reopen-root-differ", validate(value, trusted_authority_verifiers={"trusted-verifier"})["blockers"])

    def test_writer_process_identity_must_match_reopen_origin(self):
        value = receipt()
        value["independent_reopen"]["original_process_identity"]["pid"] = 999
        self.assertIn("writer-process-identity-mismatch", validate(value, trusted_authority_verifiers={"trusted-verifier"})["blockers"])

    def test_every_artifact_item_binds_to_reader_run_and_project(self):
        value = receipt()
        value["artifact_comparisons"][0]["items"][0]["run_id"] = "run-other"
        self.assertIn("artifact-manifest-item-0-run-mismatch", validate(value, trusted_authority_verifiers={"trusted-verifier"})["blockers"])

    def test_empty_category_is_allowed_only_with_bound_complete_enumeration(self):
        value = receipt()
        row = next(x for x in value["coverage_matrix"] if x["kind"] == "hierarchy_block")
        row["expected_count"] = row["observed_count"] = 0
        empty_hash = hashlib.sha256(b"[]").hexdigest()
        row["enumerated_identity_set_sha256"] = empty_hash
        row["matched_identity_set_sha256"] = empty_hash
        result = validate(value, trusted_authority_verifiers={"trusted-verifier"})
        self.assertNotIn("coverage-hierarchy_block-invalid-count", result["blockers"])
        self.assertNotIn("coverage-hierarchy_block-empty-set-not-proven", result["blockers"])

    def test_empty_category_requires_canonical_empty_identity_set_digest(self):
        value = receipt()
        row = next(x for x in value["coverage_matrix"] if x["kind"] == "hierarchy_block")
        row["expected_count"] = row["observed_count"] = 0
        result = validate(value, trusted_authority_verifiers={"trusted-verifier"})
        self.assertIn("coverage-hierarchy_block-empty-set-not-proven", result["blockers"])


if __name__ == "__main__":
    unittest.main()
