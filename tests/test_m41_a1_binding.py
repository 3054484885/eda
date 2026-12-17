from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("m41_a1_binding", ROOT / "scripts" / "m41_a1_binding.py")
module = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(module)


class BindingTests(unittest.TestCase):
    identity = {"snapshot_id": "snap-1", "root_sha256": "a" * 64, "revision": "rev-1", "project_uuid": "proj-1"}

    def write(self, folder: Path, name: str, value) -> Path:
        path = folder / name
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def inventory(self, folder: Path, status="candidate", **overrides) -> Path:
        fields = dict(self.identity)
        fields.update(overrides)
        entries = [{"type": "intake", "state": "present", "document": fields}]
        return self.write(folder, "inventory.json", {"kind": "m41-a1-input-inventory", "status": status, "inputs": entries})

    def witness(self, folder: Path, name="witness.json", **overrides) -> Path:
        fields = dict(self.identity)
        fields.update(overrides)
        fields.update({"independent_source": "host-readback", "observation_context": "capture-001"})
        return self.write(folder, name, fields)

    def test_matching_independent_witness_is_candidate_only(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            result = module.build_binding(str(self.inventory(folder)), [str(self.witness(folder))], str(folder / "out.json"))
            self.assertEqual(result["status"], "candidate")
            self.assertEqual(result["comparisons"]["result"], "match")
            self.assertNotEqual(result["status"], "validated")

    def test_missing_witness_is_blocked(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            result = module.build_binding(str(self.inventory(folder)), [], str(folder / "out.json"))
            self.assertEqual(result["status"], "blocked")
            self.assertIn("missing revision witness", result["blockers"])

    def test_witness_revision_conflict_is_blocked(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            result = module.build_binding(str(self.inventory(folder)), [str(self.witness(folder, "w1.json")), str(self.witness(folder, "w2.json", revision="rev-2"))], str(folder / "out.json"))
            self.assertEqual(result["comparisons"]["result"], "conflict")
            self.assertTrue(any(item["field"] == "revision" for item in result["conflicts"]))

    def test_missing_independence_stays_blocked(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            witness = self.write(folder, "witness.json", self.identity)
            result = module.build_binding(str(self.inventory(folder)), [str(witness)], str(folder / "out.json"))
            self.assertEqual(result["status"], "blocked")
            self.assertTrue(any("independence unknown" in item for item in result["blockers"]))

    def test_blocked_inventory_does_not_get_upgraded(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            result = module.build_binding(str(self.inventory(folder, status="blocked")), [str(self.witness(folder))], str(folder / "out.json"))
            self.assertEqual(result["status"], "blocked")
            self.assertIn("inventory is blocked", result["blockers"])

    def test_c_drive_and_overwrite_are_rejected_without_authority_writes(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            inventory = self.inventory(folder)
            witness = self.witness(folder)
            with self.assertRaises(ValueError):
                module.build_binding("C:/private/inventory.json", [str(witness)], str(folder / "out.json"))
            output = folder / "out.json"
            self.assertEqual(module.main(["--inventory", str(inventory), "--revision-witness", str(witness), "--output", str(output)]), 0)
            stderr = StringIO()
            with redirect_stderr(stderr):
                self.assertEqual(module.main(["--inventory", str(inventory), "--revision-witness", str(witness), "--output", str(output)]), 1)
            self.assertIn("refusing to overwrite", stderr.getvalue())
            self.assertFalse((folder / "knowledge" / "objects").exists())


if __name__ == "__main__":
    unittest.main()

