import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("m41_a1_inventory", ROOT / "scripts" / "m41_a1_inventory.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class M41A1InventoryTests(unittest.TestCase):
    def _write(self, folder: Path, name: str, value) -> Path:
        path = folder / name
        path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        return path

    def test_explicit_receipts_are_hashed_and_status_is_preserved(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            files = {
                "intake": self._write(folder, "intake.json", {
                    "kind": "jlceda-project-intake", "profile_id": "jlceda-project-intake-v1",
                    "snapshot": {"record_id": "snap-1", "root_sha256": "root-1"},
                    "source": {"source_revision": "r1"}, "project": {"project_uuid": "p1"}
                }),
                "observation": self._write(folder, "observation.json", {
                    "kind": "jlceda-source-project-observation", "snapshot_id": "snap-1",
                    "root_sha256": "root-1", "revision": "r1", "project_uuid": "p1",
                    "inventory_state": "complete"
                }),
                "binding": self._write(folder, "binding.json", {
                    "kind": "jlceda-project-observation-binding", "snapshot_record_id": "snap-1",
                    "root_sha256": "root-1", "revision": "r1", "project_uuid": "p1",
                    "coverage": {"inventory_match": True}
                }),
                "candidate": self._write(folder, "candidate.json", {
                    "kind": "module-candidate", "status": "candidate", "record_id": "cand-1",
                    "snapshot_id": "snap-1", "root_sha256": "root-1", "revision": "r1", "project_uuid": "p1"
                }),
                "netlist": self._write(folder, "netlist.json", {
                    "kind": "enet-observation", "status": "observed-candidates", "record_id": "net-1",
                    "snapshot_id": "snap-1", "root_sha256": "root-1", "revision": "r1", "project_uuid": "p1",
                    "board_uuid": "b1", "export_sha256": "e1"
                }),
            }
            result = module.build_inventory({kind: [str(path)] for kind, path in files.items()})
            self.assertEqual(result["status"], "candidate")
            self.assertEqual(result["coverage"]["present"], 5)
            self.assertEqual(result["conflicts"], [])
            self.assertEqual(result["inputs"][0]["state"], "present")
            self.assertRegex(result["inputs"][0]["sha256"], r"^[0-9a-f]{64}$")
            self.assertEqual(result["inputs"][0]["document"]["snapshot_id"], "snap-1")

    def test_missing_input_is_explicit_blocker_and_does_not_get_invented(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            intake = self._write(folder, "intake.json", {"kind": "jlceda-project-intake", "snapshot": {"record_id": "s"}})
            result = module.build_inventory({"intake": [str(intake)], "observation": [], "binding": [], "candidate": [], "netlist": []})
            self.assertEqual(result["status"], "blocked")
            self.assertIn("missing observation receipt", result["blockers"])
            self.assertIn("missing candidate receipt", result["blockers"])
            self.assertEqual(result["missing"], [])
            self.assertEqual(result["inputs"][0]["document"]["record_id"], "s")

    def test_conflicting_revision_and_duplicate_identity_are_retained(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            a = self._write(folder, "a.json", {"kind": "candidate", "record_id": "same", "revision": "r1"})
            b = self._write(folder, "b.json", {"kind": "candidate", "record_id": "same", "revision": "r2"})
            result = module.build_inventory({"intake": [], "observation": [], "binding": [], "candidate": [str(a), str(b)], "netlist": []})
            self.assertEqual(result["status"], "blocked")
            self.assertTrue(any(item["field"] == "revision" for item in result["conflicts"]))
            self.assertEqual(len(result["ambiguous"]), 1)
            self.assertIn("ambiguous candidate identity same", result["blockers"])

    def test_c_drive_input_and_output_are_rejected(self):
        with self.assertRaises(ValueError):
            module.build_inventory({"intake": ["C:/private/intake.json"], "observation": [], "binding": [], "candidate": [], "netlist": []})
        stderr = StringIO()
        with redirect_stderr(stderr):
            self.assertEqual(module.main(["--output", "C:/private/report.json"]), 1)
        self.assertIn("D: or F:", stderr.getvalue())

    def test_cli_refuses_overwrite_and_never_writes_knowledge(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            output = folder / "inventory.json"
            args = ["--output", str(output), "--intake", str(self._write(folder, "intake.json", {"kind": "intake"}))]
            self.assertEqual(module.main(args), 0)
            receipt = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(receipt["kind"], "m41-a1-input-inventory")
            stderr = StringIO()
            with redirect_stderr(stderr):
                self.assertEqual(module.main(args), 1)
            self.assertIn("refusing to overwrite", stderr.getvalue())
            self.assertFalse((folder / "knowledge" / "objects").exists())


if __name__ == "__main__":
    unittest.main()
