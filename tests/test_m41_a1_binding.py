from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO
from unittest.mock import patch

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
        fields.update({"kind": "jlceda-source-project-observation", "schema_version": 1})
        entries = [{"type": "observation", "state": "present", "document": fields}]
        return self.write(folder, "inventory.json", {"kind": "m41-a1-input-inventory", "status": status, "inputs": entries})

    def witness(self, folder: Path, name="witness.json", **overrides) -> Path:
        fields = dict(self.identity)
        fields.update(overrides)
        fields.update({"kind": "m41-a1-revision-witness", "schema_version": 1,
                       "independent_source": "host-readback", "observation_context": "capture-001"})
        return self.write(folder, name, fields)

    def test_matching_independent_witness_is_candidate_only(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            result = module.build_binding(str(self.inventory(folder)), [str(self.witness(folder))], str(folder / "out.json"))
            self.assertEqual(result["status"], "candidate")
            self.assertEqual(result["comparisons"]["result"], "match")
            self.assertNotEqual(result["status"], "validated")

    def test_real_source_project_observation_shape_does_not_invent_snapshot_identity(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            observation = {
                "schema_version": 1,
                "kind": "jlceda-source-project-observation",
                "inventory": [{"path": "project.json", "bytes": 10, "sha256": "a" * 64}],
                "revision_witness": {
                    "kind": "jlceda-source-revision-witness",
                    "source_snapshot_id": "source-snapshot-1",
                    "project_uuid": "project-1",
                    "revision": {"state": "unknown", "values": [], "verification": "not-run"},
                },
            }
            inventory = self.write(folder, "inventory.json", {
                "kind": "m41-a1-input-inventory", "status": "candidate",
                "inputs": [{"type": "observation", "state": "present",
                            "document": module._document_fields(observation)}],
            })
            result = module.build_binding(str(inventory), [str(self.witness(folder))], str(folder / "out.json"))
            self.assertEqual(result["status"], "blocked")
            self.assertTrue(any("missing inventory identity" in item for item in result["blockers"]))

    def test_unversioned_witness_cannot_supply_identity(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            witness = self.write(folder, "witness.json", {
                **self.identity, "independent_source": "claimed", "observation_context": "capture-1"})
            result = module.build_binding(str(self.inventory(folder)), [str(witness)], str(folder / "out.json"))
            self.assertEqual(result["status"], "blocked")
            self.assertEqual(result["comparisons"]["result"], "unknown")

    def test_missing_witness_is_blocked(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            result = module.build_binding(str(self.inventory(folder)), [], str(folder / "out.json"))
            self.assertEqual(result["status"], "blocked")
            self.assertIn("missing revision witness", result["blockers"])

    def test_duplicate_json_identity_members_are_rejected(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            inventory = folder / "inventory.json"
            inventory.write_text('{"kind":"m41-a1-input-inventory","status":"candidate","status":"blocked","inputs":[]}', encoding="utf-8")
            result = module.build_binding(str(inventory), [str(self.witness(folder))], str(folder / "out.json"))
            self.assertEqual(result["status"], "blocked")
            self.assertIn("inventory receipt is not parseable JSON object", result["blockers"])
            self.assertIn("duplicate JSON member: status", module._load(inventory.read_bytes())[1])

    def test_inventory_replacement_after_read_cannot_change_binding_decision(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            inventory = self.inventory(folder, revision="rev-old")
            witness = self.witness(folder)
            original_inventory_bytes = inventory.read_bytes()
            replacement = json.dumps({
                "kind": "m41-a1-input-inventory",
                "status": "candidate",
                "inputs": [{"type": "intake", "state": "present", "document": self.identity}],
            }).encode("utf-8")
            original_read_bytes = Path.read_bytes
            swapped = False

            def read_bytes(path):
                nonlocal swapped
                raw = original_read_bytes(path)
                if path == inventory and not swapped:
                    swapped = True
                    inventory.write_bytes(replacement)
                return raw

            with patch.object(Path, "read_bytes", read_bytes):
                result = module.build_binding(str(inventory), [str(witness)], str(folder / "out.json"))

            self.assertTrue(swapped)
            self.assertEqual(result["status"], "blocked")
            self.assertEqual(result["comparisons"]["result"], "conflict")
            self.assertTrue(any(conflict["field"] == "revision" for conflict in result["conflicts"]))
            self.assertEqual(result["inventory"]["sha256"], __import__("hashlib").sha256(original_inventory_bytes).hexdigest())

    def test_fields_cannot_be_combined_across_incomplete_witnesses(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            folder = Path(td)
            inventory = self.inventory(folder)
            witness_a = self.write(folder, "witness-a.json", {
                "kind": "m41-a1-revision-witness", "schema_version": 1,
                "snapshot_id": "snap-1", "root_sha256": "a" * 64,
                "independent_source": "source-a", "observation_context": "capture-001",
            })
            witness_b = self.write(folder, "witness-b.json", {
                "kind": "m41-a1-revision-witness", "schema_version": 1,
                "revision": "rev-1", "project_uuid": "proj-1",
                "independent_source": "source-b", "observation_context": "capture-002",
            })
            result = module.build_binding(str(inventory), [str(witness_a), str(witness_b)], str(folder / "out.json"))
            self.assertEqual(result["status"], "blocked")
            self.assertTrue(any("witness identity incomplete" in item for item in result["blockers"]))

    def test_witness_identity_types_and_root_digest_format_are_validated(self):
        for field, value in (("snapshot_id", {"id": "snap-1"}), ("revision", ["rev-1"]), ("project_uuid", 7), ("root_sha256", "not-a-sha256")):
            with self.subTest(field=field), tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
                folder = Path(td)
                witness = self.witness(folder, **{field: value})
                result = module.build_binding(str(self.inventory(folder)), [str(witness)], str(folder / "out.json"))
                self.assertEqual(result["status"], "blocked")
                self.assertTrue(any("witness identity invalid" in item for item in result["blockers"]))

    def test_inventory_identity_types_and_root_digest_format_are_validated(self):
        for field, value in (("snapshot_id", {"id": "snap-1"}), ("revision", ["rev-1"]), ("project_uuid", 7), ("root_sha256", "not-a-sha256")):
            with self.subTest(field=field), tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
                folder = Path(td)
                inventory = self.inventory(folder, **{field: value})
                result = module.build_binding(str(inventory), [str(self.witness(folder))], str(folder / "out.json"))
                self.assertEqual(result["status"], "blocked")
                self.assertTrue(any("inventory identity invalid" in item for item in result["blockers"]))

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

    def test_invalid_independence_markers_are_blocked(self):
        for value in ({}, [], "   ", 7):
            with self.subTest(value=value), tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
                folder = Path(td)
                witness = self.witness(folder)
                payload = json.loads(witness.read_text(encoding="utf-8"))
                payload["independent_source"] = value
                witness.write_text(json.dumps(payload), encoding="utf-8")
                result = module.build_binding(str(self.inventory(folder)), [str(witness)], str(folder / "out.json"))
                self.assertEqual(result["status"], "blocked")
                self.assertFalse(result["witnesses"][0]["independent"])
                self.assertTrue(any("independence unknown" in item for item in result["blockers"]))

    def test_invalid_independence_contexts_are_blocked(self):
        for value in ({}, [], "   ", 7):
            with self.subTest(value=value), tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
                folder = Path(td)
                witness = self.witness(folder)
                payload = json.loads(witness.read_text(encoding="utf-8"))
                payload["observation_context"] = value
                witness.write_text(json.dumps(payload), encoding="utf-8")
                result = module.build_binding(str(self.inventory(folder)), [str(witness)], str(folder / "out.json"))
                self.assertEqual(result["status"], "blocked")
                self.assertFalse(result["witnesses"][0]["independent"])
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
            with self.assertRaises(ValueError):
                module.build_binding("F:/external/inventory.json", [str(witness)], str(folder / "out.json"))
            with self.assertRaises(ValueError):
                module.build_binding(str(inventory), [str(witness)], "F:/external/out.json")
            output = folder / "out.json"
            self.assertEqual(module.main(["--inventory", str(inventory), "--revision-witness", str(witness), "--output", str(output)]), 0)
            stderr = StringIO()
            with redirect_stderr(stderr):
                self.assertEqual(module.main(["--inventory", str(inventory), "--revision-witness", str(witness), "--output", str(output)]), 1)
            self.assertIn("refusing to overwrite", stderr.getvalue())
            self.assertFalse((folder / "knowledge" / "objects").exists())


if __name__ == "__main__":
    unittest.main()
