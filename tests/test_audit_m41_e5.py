import json
import tempfile
import unittest
from pathlib import Path

from scripts.audit_m41_e5 import audit, declared_run_identity


class M41AuditProjectionTests(unittest.TestCase):
    def test_run_identity_accepts_only_nonblank_strings(self):
        self.assertEqual(declared_run_identity({"run_id": "run-a"}), ("run-a",))
        for value in ("", "   ", 1, True, None):
            with self.subTest(value=value):
                self.assertEqual(declared_run_identity({"run_id": value}), ())

    def test_paired_readback_stays_blocked_and_denominators_remain_unknown(self):
        with tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
            root = Path(directory)
            (root / "supervisor-result.json").write_text(json.dumps({"project_bytes_unchanged": True, "engineering_verified": False}), encoding="utf-8")
            (root / "host-export-result.json").write_text(json.dumps({"state": "blocked", "observation": {"manifest_sha256": "m", "inventory_sha256": "i", "enet": {"sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bytes": 10}, "revision": {"state": "unknown"}, "receipt_attempt": {"issues": [{"code": "run-revision-missing"}]}}}), encoding="utf-8")
            (root / "lifecycle-observation.json").write_text(json.dumps({"exited": True, "exit_code": 0, "possible_residual_pids": []}), encoding="utf-8")
            (root / "independent-replay.json").write_text(json.dumps({"status": "historical-consistency-only"}), encoding="utf-8")
            (root / "scoped-export-verification.json").write_text(json.dumps({"status": "scoped-export-consistent", "source_authenticated": False, "engineering_verified": False, "enet": {"sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bytes": 10}}), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["overall"], "blocked")
        self.assertEqual(result["gates"]["E1_supervised_run"]["status"], "observed")
        self.assertEqual(result["gates"]["E3_revision_authority"]["status"], "unknown")
        self.assertEqual(result["gates"]["E5_fresh_reopen"]["status"], "unknown")
        self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "unknown")
        self.assertEqual(result["evidence_scope"]["state"], "unknown")
        self.assertEqual(result["gates"]["E4_binding_integrity"]["status"], "unknown")
        self.assertIn("complete-engineering-binding-not-proven", result["blockers"])
        self.assertIn("run-revision-missing", result["blockers"])
        self.assertIn("fresh-reopen-not-observed", result["blockers"])
        accounting = result["e5_denominators"]
        self.assertEqual(accounting["basis_state"], "unknown")
        self.assertIsNone(accounting["real_host_runs"]["denominator"])
        self.assertIsNone(accounting["execution_accounting"]["save"]["executed_count"])
        self.assertIsNone(accounting["execution_accounting"]["save"]["not_executed_count"])
        self.assertEqual(accounting["execution_accounting"]["save"]["state"], "unknown")
        self.assertEqual(accounting["execution_accounting"]["drc"]["state"], "unknown")
        self.assertEqual(
            [row["kind"] for row in accounting["coverage_matrix"]],
            ["manifest", "inventory", "schematic_page", "pcb_page", "simulation_file", "enet"],
        )
        self.assertTrue(all(row["observed_count"] is None for row in accounting["coverage_matrix"]))
        self.assertIsNone(accounting["pairing_samples"]["correct_pairings"]["denominator"])

    def test_digest_summary_cannot_upgrade_complete_binding(self):
        with tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
            root = Path(directory)
            (root / "supervisor-result.json").write_text(json.dumps({"project_bytes_unchanged": True}), encoding="utf-8")
            (root / "host-export-result.json").write_text(json.dumps({"state": "blocked", "observation": {"manifest_sha256": "m", "inventory_sha256": "i", "enet": {"sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}, "revision": {"state": "unknown"}}}), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "unknown")
        self.assertEqual(result["gates"]["E4_binding_integrity"]["status"], "unknown")
        self.assertIn("complete-engineering-binding-not-proven", result["blockers"])

    def test_claimed_complete_binding_cannot_promote_without_verifier(self):
        with tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
            root = Path(directory)
            (root / "supervisor-result.json").write_text(json.dumps({"project_bytes_unchanged": True}), encoding="utf-8")
            host = {"state": "blocked", "observation": {"manifest_sha256": "m", "inventory_sha256": "i", "enet": {"sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bytes": 10}, "binding": {"state": "independently-verified-complete"}}}
            (root / "host-export-result.json").write_text(json.dumps(host), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E4_binding_integrity"]["status"], "unknown")
        self.assertIn("complete-engineering-binding-not-proven", result["blockers"])

    def test_scoped_pairing_requires_success_and_matching_digest(self):
        cases = [
            {"status": "failed", "enet": {"sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bytes": 10}},
            {"status": "scoped-export-consistent", "enet": {"sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "bytes": 10}},
            {"status": "scoped-export-consistent", "enet": {"sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bytes": 11}},
        ]
        for scoped in cases:
            with self.subTest(scoped=scoped), tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
                root = Path(directory)
                (root / "supervisor-result.json").write_text(json.dumps({"project_bytes_unchanged": True}), encoding="utf-8")
                (root / "host-export-result.json").write_text(json.dumps({"state": "blocked", "observation": {"manifest_sha256": "m", "inventory_sha256": "i", "enet": {"sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bytes": 10}, "revision": {"state": "unknown"}}}), encoding="utf-8")
                (root / "scoped-export-verification.json").write_text(json.dumps(scoped), encoding="utf-8")
                result = audit(root)
                self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "unknown")
                self.assertEqual(result["gates"]["E4_binding_integrity"]["status"], "unknown")

    def test_scoped_pairing_rejects_missing_or_malformed_enet_identity(self):
        invalid_identities = [
            {"sha256": "e"},
            {"sha256": "e", "bytes": 10},
            {"sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
            {"sha256": "g" * 64, "bytes": 10},
            {"sha256": "a" * 64, "bytes": -1},
            {"sha256": "a" * 64, "bytes": True},
        ]
        valid_identity = {"sha256": "a" * 64, "bytes": 10}
        for host_identity, scoped_identity in (
            (identity, valid_identity) for identity in invalid_identities
        ):
            with self.subTest(host_identity=host_identity), tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
                root = Path(directory)
                (root / "supervisor-result.json").write_text(json.dumps({"project_bytes_unchanged": True}), encoding="utf-8")
                host = {"state": "blocked", "observation": {"enet": host_identity, "revision": {"state": "unknown"}}}
                (root / "host-export-result.json").write_text(json.dumps(host), encoding="utf-8")
                scoped = {"status": "scoped-export-consistent", "enet": scoped_identity}
                (root / "scoped-export-verification.json").write_text(json.dumps(scoped), encoding="utf-8")
                result = audit(root)
                self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "unknown")

    def test_sidecar_claims_cannot_promote_revision_or_fresh_reopen(self):
        with tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
            root = Path(directory)
            (root / "host-export-result.json").write_text(json.dumps({
                "observation": {"revision": {"state": "verified"}}
            }), encoding="utf-8")
            (root / "supervisor-result.json").write_text(json.dumps({
                "engineering_verified": True
            }), encoding="utf-8")
            (root / "independent-replay.json").write_text(json.dumps({
                "status": "fresh-process-verified",
                "execution_accounting": {"drc": {"executed_count": 100, "not_executed_count": 0}},
                "coverage_matrix": [{"kind": "enet", "expected_count": 1, "observed_count": 1}],
            }), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E3_revision_authority"]["status"], "unknown")
        self.assertEqual(result["gates"]["E5_fresh_reopen"]["status"], "unknown")
        self.assertEqual(result["unverified_claims"], [
            "E3_revision_authority:sidecar-claimed-verified",
            "E5_fresh_reopen:sidecar-claimed-verified",
            "engineering_verified:sidecar-claimed-true",
        ])
        self.assertFalse(result["engineering_verified"])
        accounting = result["e5_denominators"]
        self.assertIsNone(accounting["execution_accounting"]["drc"]["executed_count"])
        self.assertIsNone(accounting["coverage_matrix"][-1]["observed_count"])

    def test_malformed_nested_values_and_duplicate_json_members_do_not_crash(self):
        with tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
            root = Path(directory)
            (root / "host-export-result.json").write_text(json.dumps({
                "observation": {"receipt_attempt": "bad", "enet": [], "revision": []}
            }), encoding="utf-8")
            (root / "independent-replay.json").write_text('{"status":"historical","status":"fresh-process-verified"}', encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E3_revision_authority"]["status"], "unknown")
        self.assertEqual(result["gates"]["E5_fresh_reopen"]["status"], "unknown")
        self.assertEqual(result["unverified_claims"], [])
        self.assertEqual(result["invalid_fields"], [
            "host-export-result.json:observation.receipt_attempt"
        ])

    def test_e2_requires_complete_valid_enet_identity(self):
        invalid_identities = [
            {"sha256": "x", "bytes": 1},
            {"sha256": "g" * 64, "bytes": 1},
            {"sha256": "a" * 64, "bytes": True},
            {"sha256": "a" * 64},
        ]
        for identity in invalid_identities:
            with self.subTest(identity=identity), tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
                root = Path(directory)
                (root / "host-export-result.json").write_text(json.dumps({
                    "state": "blocked", "observation": {"enet": identity}
                }), encoding="utf-8")
                result = audit(root)
                self.assertEqual(result["gates"]["E2_scoped_readback"]["status"], "not-run")

    def test_unhashable_replay_status_does_not_crash(self):
        for value in ([], {}):
            with self.subTest(value=value), tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
                root = Path(directory)
                (root / "independent-replay.json").write_text(json.dumps({"status": value}), encoding="utf-8")
                result = audit(root)
                self.assertEqual(result["gates"]["E5_fresh_reopen"]["status"], "unknown")

    def test_invalid_sidecar_is_reported_as_diagnostic(self):
        with tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
            root = Path(directory)
            (root / "independent-replay.json").write_text('{"status":', encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["invalid_inputs"], ["independent-replay.json"])
        self.assertIn("invalid-sidecar:independent-replay.json", result["blockers"])

    def test_missing_lifecycle_is_not_called_failed(self):
        with tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
            result = audit(Path(directory))
        self.assertEqual(result["gates"]["E1_supervised_run"]["status"], "not-run")
        self.assertEqual(result["overall"], "blocked")
        self.assertEqual(result["e5_denominators"]["basis_state"], "unknown")
        self.assertIsNone(result["e5_denominators"]["real_host_runs"]["denominator"])
        self.assertIsNone(result["e5_denominators"]["execution_accounting"]["pin_net"]["not_executed_count"])

    def test_scoped_pairing_requires_shared_explicit_run_identity(self):
        with tempfile.TemporaryDirectory(dir="D:/eda agent/.runtime") as directory:
            root = Path(directory)
            (root / "supervisor-result.json").write_text(json.dumps({
                "run_id": "run-a", "project_bytes_unchanged": True
            }), encoding="utf-8")
            (root / "host-export-result.json").write_text(json.dumps({
                "run_id": "run-a", "state": "blocked", "observation": {
                    "enet": {"sha256": "a" * 64, "bytes": 10}
                }
            }), encoding="utf-8")
            (root / "scoped-export-verification.json").write_text(json.dumps({
                "run_id": "run-a", "status": "scoped-export-consistent",
                "enet": {"sha256": "a" * 64, "bytes": 10}
            }), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E2_scoped_readback"]["status"], "observed")
        self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "observed")
        self.assertEqual(result["evidence_scope"]["state"], "consistent")

    def test_supervisor_run_id_alias_matches_canonical_run_identity(self):
        with tempfile.TemporaryDirectory(dir="D:/eda agent/.runtime") as directory:
            root = Path(directory)
            run_id = "run-alias"
            (root / "supervisor-result.json").write_text(json.dumps({
                "supervisor_run_id": run_id, "project_bytes_unchanged": True
            }), encoding="utf-8")
            (root / "host-export-result.json").write_text(json.dumps({
                "run_id": run_id, "state": "blocked", "observation": {
                    "enet": {"sha256": "a" * 64, "bytes": 10}
                }
            }), encoding="utf-8")
            (root / "scoped-export-verification.json").write_text(json.dumps({
                "supervisor_run_id": run_id, "status": "scoped-export-consistent",
                "enet": {"sha256": "a" * 64, "bytes": 10}
            }), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "observed")
        self.assertEqual(result["evidence_scope"]["state"], "consistent")
    def test_scoped_pairing_requires_identity_from_every_sidecar(self):
        with tempfile.TemporaryDirectory(dir="D:/eda agent/.runtime") as directory:
            root = Path(directory)
            (root / "supervisor-result.json").write_text(json.dumps({
                "project_bytes_unchanged": True
            }), encoding="utf-8")
            (root / "host-export-result.json").write_text(json.dumps({
                "run_id": "run-a", "state": "blocked", "observation": {
                    "enet": {"sha256": "a" * 64, "bytes": 10}
                }
            }), encoding="utf-8")
            (root / "scoped-export-verification.json").write_text(json.dumps({
                "status": "scoped-export-consistent",
                "enet": {"sha256": "a" * 64, "bytes": 10}
            }), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E2_scoped_readback"]["status"], "observed")
        self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "unknown")
        self.assertEqual(result["evidence_scope"]["state"], "unknown")

    def test_session_identity_does_not_substitute_for_run_identity(self):
        with tempfile.TemporaryDirectory(dir="D:/eda agent/.runtime") as directory:
            root = Path(directory)
            (root / "supervisor-result.json").write_text(json.dumps({
                "session_id": "session-a", "project_bytes_unchanged": True
            }), encoding="utf-8")
            (root / "host-export-result.json").write_text(json.dumps({
                "session_id": "session-a", "state": "blocked", "observation": {
                    "enet": {"sha256": "a" * 64, "bytes": 10}
                }
            }), encoding="utf-8")
            (root / "scoped-export-verification.json").write_text(json.dumps({
                "session_id": "session-a", "status": "scoped-export-consistent",
                "enet": {"sha256": "a" * 64, "bytes": 10}
            }), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "unknown")
        self.assertEqual(result["evidence_scope"]["state"], "unknown")
        self.assertIn("run identity missing from", result["evidence_scope"]["basis"])

    def test_scoped_pairing_rejects_cross_run_sidecars(self):
        with tempfile.TemporaryDirectory(dir="D:/eda agent/.runtime") as directory:
            root = Path(directory)
            (root / "supervisor-result.json").write_text(json.dumps({
                "run_id": "run-a", "project_bytes_unchanged": True
            }), encoding="utf-8")
            (root / "host-export-result.json").write_text(json.dumps({
                "run_id": "run-a", "state": "blocked",
                "observation": {"enet": {"sha256": "a" * 64, "bytes": 10}}
            }), encoding="utf-8")
            (root / "scoped-export-verification.json").write_text(json.dumps({
                "run_id": "run-b", "status": "scoped-export-consistent",
                "enet": {"sha256": "a" * 64, "bytes": 10}
            }), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E2_scoped_readback"]["status"], "observed")
        self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "unknown")
        self.assertEqual(result["evidence_scope"]["state"], "mismatch")
        self.assertIn("cross-run-evidence-mismatch", result["blockers"])

    def test_enet_match_does_not_promote_schematic_pcb_or_full_coverage(self):
        with tempfile.TemporaryDirectory(dir="D:/eda agent/.runtime") as directory:
            root = Path(directory)
            (root / "supervisor-result.json").write_text(json.dumps({
                "run_id": "run-c", "project_bytes_unchanged": True,
                "coverage_matrix": [
                    {"kind": "schematic_page", "expected_count": 2, "observed_count": 2},
                    {"kind": "pcb_page", "expected_count": 2, "observed_count": 2},
                ]
            }), encoding="utf-8")
            (root / "host-export-result.json").write_text(json.dumps({
                "run_id": "run-c", "state": "blocked", "observation": {
                    "enet": {"sha256": "a" * 64, "bytes": 10},
                    "binding": {"state": "independently-verified-complete"}
                }
            }), encoding="utf-8")
            (root / "scoped-export-verification.json").write_text(json.dumps({
                "run_id": "run-c", "status": "scoped-export-consistent",
                "enet": {"sha256": "a" * 64, "bytes": 10},
                "coverage_matrix": [
                    {"kind": "schematic_page", "observed_count": 2},
                    {"kind": "pcb_page", "observed_count": 2},
                ]
            }), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["gates"]["E4_scoped_pairing"]["status"], "observed")
        self.assertEqual(result["gates"]["E4_binding_integrity"]["status"], "unknown")
        self.assertEqual(result["e5_denominators"]["basis_state"], "unknown")
        self.assertTrue(all(row["observed_count"] is None for row in result["e5_denominators"]["coverage_matrix"]))

    def test_missing_execution_receipt_is_unknown_not_not_executed(self):
        with tempfile.TemporaryDirectory(dir="D:/eda agent/.runtime") as directory:
            result = audit(Path(directory))
        for name, accounting in result["e5_denominators"]["execution_accounting"].items():
            with self.subTest(check=name):
                self.assertEqual(accounting["state"], "unknown")
                self.assertIsNone(accounting["executed_count"])
                self.assertIsNone(accounting["not_executed_count"])

if __name__ == "__main__":
    unittest.main()
