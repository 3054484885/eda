import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from scripts.audit_e2_lineage import build_report


class E2LineageAuditTests(unittest.TestCase):
    def test_unknown_revision_is_explicit_and_disk_mismatch_is_reported(self):
        with tempfile.TemporaryDirectory(dir="D:/") as tmp:
            root = Path(tmp)
            (root / "formatted" / "cold-0").mkdir(parents=True)
            (root / "formatted" / "project").mkdir()
            content = b"source"
            digest = hashlib.sha256(content).hexdigest()
            (root / "source.bin").write_bytes(content)
            (root / "pre-launch-source-inventory.json").write_text(json.dumps({
                "original": [{"path": "source.bin", "bytes": len(content), "sha256": digest}]
            }), encoding="utf-8")
            (root / "formatted" / "project" / "source.bin").write_bytes(b"changed")
            (root / "formatted" / "cold-0" / "project-archive.epro2").write_bytes(b"archive")
            (root / "formatted" / "cold-0" / "project-netlist.enet").write_bytes(b"enet")
            result = {
                "revision_authority": "unknown", "engineering_verified": False,
                "atomic_snapshot": False, "inventory_sha256": "inventory",
                "project_uuid": "p", "page_uuid": "page", "board_uuid": "board",
                "archive_sha256": hashlib.sha256(b"archive").hexdigest(),
                "archive_bytes": 7, "page_source_sha256": "page-sha", "page_source_bytes": 4,
                "enet_sha256": hashlib.sha256(b"enet").hexdigest(), "enet_bytes": 4,
                "supervisor_run_id": "run",
            }
            (root / "formatted" / "cold-0" / "supervisor-result.json").write_text(
                json.dumps(result), encoding="utf-8")
            report = build_report(root)
            run = report["runs"][0]
            self.assertEqual(report["summary"]["independent_revision_witness_count"], 0)
            self.assertTrue(report["summary"]["all_revision_authority_unknown"])
            self.assertEqual(run["disk_documents"][0]["status"], "changed")
            self.assertIn("revision authority is unknown", run["gaps"][0])

    def test_caller_inventory_is_not_a_revision_witness(self):
        with tempfile.TemporaryDirectory(dir="D:/") as tmp:
            root = Path(tmp)
            (root / "formatted" / "cold-0").mkdir(parents=True)
            (root / "formatted" / "project").mkdir()
            (root / "pre-launch-source-inventory.json").write_text(
                json.dumps({"original": []}), encoding="utf-8")
            (root / "formatted" / "cold-0" / "supervisor-result.json").write_text(
                json.dumps({"revision_authority": "caller", "inventory_sha256": "x"}), encoding="utf-8")
            report = build_report(root)
            self.assertEqual(report["runs"][0]["artifacts"][-1]["revision_authority"], "caller")
            self.assertFalse(report["runs"][0]["checks"]["independent_revision_witness"])


if __name__ == "__main__":
    unittest.main()
