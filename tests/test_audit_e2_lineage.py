import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from scripts.audit_e2_lineage import build_report, main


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
            (root / "source.bin").write_bytes(b"source")
            (root / "pre-launch-source-inventory.json").write_text(
                json.dumps({"original": [{"path": "source.bin", "bytes": 6,
                                           "sha256": hashlib.sha256(b"source").hexdigest()}]}), encoding="utf-8")
            (root / "formatted" / "project" / "source.bin").write_bytes(b"source")
            (root / "formatted" / "cold-0" / "supervisor-result.json").write_text(
                json.dumps({"revision_authority": "caller", "inventory_sha256": "x"}), encoding="utf-8")
            report = build_report(root)
            self.assertEqual(report["runs"][0]["artifacts"][-1]["revision_authority"], "caller")
            self.assertFalse(report["runs"][0]["checks"]["independent_revision_witness"])

    def test_malformed_or_escaping_inventory_never_becomes_empty_success(self):
        for entries in (None, [], [{"path": "../outside", "bytes": 1, "sha256": "a" * 64}],
                        [{"path": "a", "bytes": True, "sha256": "a" * 64}],
                        [{"path": "a", "bytes": 1, "sha256": "bad"}]):
            with self.subTest(entries=entries), tempfile.TemporaryDirectory(dir="D:/") as tmp:
                root = Path(tmp)
                (root / "pre-launch-source-inventory.json").write_text(
                    json.dumps({"original": entries}), encoding="utf-8")
                (root / "formatted" / "cold-0").mkdir(parents=True)
                (root / "formatted" / "cold-0" / "supervisor-result.json").write_text("{}", encoding="utf-8")
                with self.assertRaises(ValueError):
                    build_report(root)

    def test_cli_refuses_existing_output_without_overwrite(self):
        with tempfile.TemporaryDirectory(dir="D:/") as tmp:
            root = Path(tmp)
            output = root / "audit.json"
            original = b"keep"
            output.write_bytes(original)
            stderr = __import__("io").StringIO()
            from contextlib import redirect_stdout
            with redirect_stdout(stderr):
                code = main([str(root), "--output", str(output)])
            self.assertEqual(code, 1)
            self.assertEqual(output.read_bytes(), original)

    def test_explicit_derived_inventory_is_compared_without_claiming_authority(self):
        with tempfile.TemporaryDirectory(dir="D:/") as tmp:
            root = Path(tmp)
            project = root / "formatted" / "project"
            project.mkdir(parents=True)
            (root / "formatted" / "cold-0").mkdir()
            content = b"derived manifest"
            digest = hashlib.sha256(content).hexdigest()
            (project / "manifest.json").write_bytes(content)
            (root / "formatted" / "cold-0" / "supervisor-result.json").write_text(
                json.dumps({"revision_authority": "unknown", "engineering_verified": False,
                            "atomic_snapshot": False}), encoding="utf-8")
            explicit = root / "derived-inventory.json"
            explicit.write_text(json.dumps({"authority": "local-derived-input-not-host-revision",
                                            "revision": "derived-1", "files": [
                                                {"path": "manifest.json", "bytes": len(content), "sha256": digest}
                                            ]}), encoding="utf-8")
            report = build_report(root, inventory_path=explicit)
            self.assertEqual(report["source_inventory"]["authority"], "local-derived-input-not-host-revision")
            self.assertEqual(report["runs"][0]["disk_documents"][0]["status"], "present")
            self.assertFalse(report["runs"][0]["checks"]["independent_revision_witness"])


if __name__ == "__main__":
    unittest.main()
