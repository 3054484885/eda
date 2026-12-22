import json
import tempfile
import unittest
from pathlib import Path

from scripts.audit_m41_e5 import audit


class M41AuditProjectionTests(unittest.TestCase):
    def test_paired_readback_stays_blocked_and_reports_not_run(self):
        with tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
            root = Path(directory)
            (root / "supervisor-result.json").write_text(json.dumps({"project_bytes_unchanged": True, "engineering_verified": False}), encoding="utf-8")
            (root / "host-export-result.json").write_text(json.dumps({"state": "blocked", "observation": {"manifest_sha256": "m", "inventory_sha256": "i", "enet": {"sha256": "e"}, "revision": {"state": "unknown"}, "receipt_attempt": {"issues": [{"code": "run-revision-missing"}]}}}), encoding="utf-8")
            (root / "lifecycle-observation.json").write_text(json.dumps({"exited": True, "exit_code": 0, "possible_residual_pids": []}), encoding="utf-8")
            (root / "independent-replay.json").write_text(json.dumps({"status": "historical-consistency-only"}), encoding="utf-8")
            result = audit(root)
        self.assertEqual(result["overall"], "blocked")
        self.assertEqual(result["gates"]["E1_supervised_run"]["status"], "observed")
        self.assertEqual(result["gates"]["E3_revision_authority"]["status"], "unknown")
        self.assertEqual(result["gates"]["E5_fresh_reopen"]["status"], "unknown")
        self.assertIn("run-revision-missing", result["blockers"])
        self.assertIn("fresh-reopen-not-observed", result["blockers"])
        self.assertEqual(result["not_run"], ["save", "close", "fresh-process-reopen", "pin-net", "pin-pad", "drc"])

    def test_missing_lifecycle_is_not_called_failed(self):
        with tempfile.TemporaryDirectory(dir="D:\\eda agent\\.runtime") as directory:
            result = audit(Path(directory))
        self.assertEqual(result["gates"]["E1_supervised_run"]["status"], "not-run")
        self.assertEqual(result["overall"], "blocked")


if __name__ == "__main__":
    unittest.main()
