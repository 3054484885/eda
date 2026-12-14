import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
intake_spec = importlib.util.spec_from_file_location("project_intake", ROOT / "scripts" / "project_intake.py")
intake_module = importlib.util.module_from_spec(intake_spec)
intake_spec.loader.exec_module(intake_module)
binding_spec = importlib.util.spec_from_file_location("bind_project_observation", ROOT / "scripts" / "bind_project_observation.py")
binding_module = importlib.util.module_from_spec(binding_spec)
binding_spec.loader.exec_module(binding_module)


class ProjectObservationBindingTests(unittest.TestCase):
    def _fixture(self):
        td = tempfile.TemporaryDirectory(dir=ROOT / ".runtime")
        kd = tempfile.TemporaryDirectory(dir=ROOT / ".runtime")
        root = Path(td.name)
        knowledge = Path(kd.name) / "knowledge"
        knowledge.mkdir()
        project = root / "Board"
        project.mkdir()
        (project / "Board.eprj3").write_text(json.dumps({"format": "folder", "name": "Board"}), encoding="utf-8")
        (project / "notes.md").write_text("source", encoding="utf-8")
        receipt = intake_module.intake(knowledge, project, "project://board", "unknown", "local-copy")
        intake_path = root / "intake.json"
        intake_path.write_text(json.dumps(receipt), encoding="utf-8")
        observation_path = root / "observation.json"
        observation_path.write_text(json.dumps({
            "schema_version": 1, "kind": "jlceda-source-project-observation",
            "inventory": [{"path": row["relative_path"], "bytes": row["size"], "sha256": row["sha256"]} for row in receipt["snapshot"]["files"]],
            "bindings": [],
            "summary": {"state": "observed-supported-folder", "bound_documents": 0, "host_verification": "not-run", "electrical_verification": "not-run", "connectivity": "not-inferred"}
        }), encoding="utf-8")
        return td, kd, knowledge, intake_path, observation_path

    def test_matching_observation_binds_to_snapshot_identity(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            result = binding_module.bind(knowledge, intake_path, observation_path)
            self.assertTrue(result["coverage"]["inventory_match"])
            self.assertEqual(result["snapshot_record_id"], json.loads(intake_path.read_text())["snapshot"]["record_id"])
            self.assertEqual(result["coverage"]["file_count"], 2)
        finally:
            td.cleanup(); kd.cleanup()

    def _verified_fixture(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        intake = json.loads(intake_path.read_text(encoding="utf-8"))
        project = Path(intake["project"]["root_path"])
        binding_path = Path(td.name) / "binding.json"
        binding_path.write_text(json.dumps(binding_module.bind(knowledge, intake_path, observation_path)), encoding="utf-8")
        return td, kd, knowledge, intake_path, observation_path, binding_path, project

    def test_snapshot_verification_recomputes_binding_and_current_directory(self):
        td, kd, knowledge, intake_path, observation_path, binding_path, project = self._verified_fixture()
        try:
            result = binding_module.verify_project_snapshot(knowledge, intake_path, binding_path, project)
            self.assertTrue(result["ok"])
            self.assertEqual(result["file_count"], 2)
            self.assertEqual(result["snapshot_record_id"], json.loads(intake_path.read_text())["snapshot"]["record_id"])
            self.assertEqual(result["verification"], "bytes-and-binding-verified")
        finally:
            td.cleanup(); kd.cleanup()

    def test_snapshot_verification_rejects_tampered_binding_receipt(self):
        td, kd, knowledge, intake_path, observation_path, binding_path, project = self._verified_fixture()
        try:
            binding = json.loads(binding_path.read_text())
            binding["snapshot_record_id"] = "0" * 64
            binding_path.write_text(json.dumps(binding), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "does not match recomputed"):
                binding_module.verify_project_snapshot(knowledge, intake_path, binding_path, project)
        finally:
            td.cleanup(); kd.cleanup()

    def test_snapshot_verification_rejects_changed_missing_and_extra_project_files(self):
        for mutation in ("changed", "missing", "extra"):
            td, kd, knowledge, intake_path, observation_path, binding_path, project = self._verified_fixture()
            try:
                source = project / "notes.md"
                if mutation == "changed": source.write_text("changed", encoding="utf-8")
                elif mutation == "missing": source.unlink()
                else: (project / "extra.bin").write_bytes(b"extra")
                with self.subTest(mutation=mutation), self.assertRaisesRegex(ValueError, "current project inventory"):
                    binding_module.verify_project_snapshot(knowledge, intake_path, binding_path, project)
            finally:
                td.cleanup(); kd.cleanup()

    def test_snapshot_verification_rejects_wrong_record_kind(self):
        td, kd, knowledge, intake_path, observation_path, binding_path, project = self._verified_fixture()
        try:
            record_id = json.loads(intake_path.read_text())["snapshot"]["record_id"]
            with patch.object(binding_module.eb, "load_record", return_value=({"kind": "datasheet"}, Path("D:/unused"))):
                with self.assertRaisesRegex(ValueError, "not an EPRJ3 project bundle"):
                    binding_module.verify_project_snapshot(knowledge, intake_path, binding_path, project)
        finally:
            td.cleanup(); kd.cleanup()

    def test_snapshot_verification_refuses_project_symlinks(self):
        td, kd, knowledge, intake_path, observation_path, binding_path, project = self._verified_fixture()
        try:
            link = project / "linked.md"
            try:
                link.symlink_to(project / "notes.md")
            except (OSError, NotImplementedError):
                self.skipTest("filesystem does not permit symlink creation")
            with self.assertRaisesRegex(ValueError, "symlink or non-file"):
                binding_module.verify_project_snapshot(knowledge, intake_path, binding_path, project)
        finally:
            td.cleanup(); kd.cleanup()

    def test_changed_observation_inventory_is_rejected(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            report = json.loads(observation_path.read_text())
            report["inventory"][0]["sha256"] = "0" * 64
            observation_path.write_text(json.dumps(report), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "does not match"):
                binding_module.bind(knowledge, intake_path, observation_path)
        finally:
            td.cleanup(); kd.cleanup()

    def test_producer_order_does_not_change_file_identity(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            report = json.loads(observation_path.read_text())
            report["inventory"].reverse()
            observation_path.write_text(json.dumps(report), encoding="utf-8")
            result = binding_module.bind(knowledge, intake_path, observation_path)
            self.assertTrue(result["coverage"]["inventory_match"])
            self.assertEqual(result["coverage"]["file_count"], 2)
        finally:
            td.cleanup(); kd.cleanup()

    def test_duplicate_or_case_ambiguous_inventory_is_rejected(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            report = json.loads(observation_path.read_text())
            first = dict(report["inventory"][0])
            for path in (first["path"], first["path"].swapcase()):
                with self.subTest(path=path):
                    report["inventory"][1] = {**first, "path": path}
                    observation_path.write_text(json.dumps(report), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "duplicate or case-ambiguous"):
                        binding_module.bind(knowledge, intake_path, observation_path)
        finally:
            td.cleanup(); kd.cleanup()

    def test_missing_file_or_changed_path_case_is_rejected(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            report = json.loads(observation_path.read_text())
            original = report["inventory"]
            for rows in (original[:1], [{**original[0], "path": original[0]["path"].swapcase()}, original[1]]):
                with self.subTest(rows=rows):
                    report["inventory"] = rows
                    observation_path.write_text(json.dumps(report), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "does not match"):
                        binding_module.bind(knowledge, intake_path, observation_path)
        finally:
            td.cleanup(); kd.cleanup()

    def test_boolean_byte_count_is_rejected(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            report = json.loads(observation_path.read_text())
            report["inventory"][1]["bytes"] = True
            observation_path.write_text(json.dumps(report), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "inventory row is malformed"):
                binding_module.bind(knowledge, intake_path, observation_path)
        finally:
            td.cleanup(); kd.cleanup()

    def test_mismatched_binding_count_is_rejected(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            report = json.loads(observation_path.read_text())
            report["bindings"] = []
            report["summary"]["bound_documents"] = 1
            observation_path.write_text(json.dumps(report), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "count does not match"):
                binding_module.bind(knowledge, intake_path, observation_path)
        finally:
            td.cleanup(); kd.cleanup()

    def test_binding_output_cannot_modify_source_or_knowledge_tree(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            intake = json.loads(intake_path.read_text())
            source_root = Path(intake["project"]["root_path"])
            outputs = [source_root / "binding.json", knowledge / "binding.json"]
            for output in outputs:
                args = ["--knowledge-root", str(knowledge), "--intake", str(intake_path), "--observation", str(observation_path), "--output", str(output)]
                self.assertEqual(binding_module.main(args), 1)
                self.assertFalse(output.exists())
        finally:
            td.cleanup(); kd.cleanup()


    def test_wrong_observation_kind_is_rejected(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            report = json.loads(observation_path.read_text())
            report["kind"] = "forged-observation"
            observation_path.write_text(json.dumps(report), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "unsupported observation report"):
                binding_module.bind(knowledge, intake_path, observation_path)
        finally:
            td.cleanup(); kd.cleanup()

    def test_wrong_observation_state_is_rejected(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            report = json.loads(observation_path.read_text())
            report["summary"]["state"] = "host-verified"
            observation_path.write_text(json.dumps(report), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "unsupported observation state"):
                binding_module.bind(knowledge, intake_path, observation_path)
        finally:
            td.cleanup(); kd.cleanup()

    def test_overstated_verification_is_rejected(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            report = json.loads(observation_path.read_text())
            report["summary"]["host_verification"] = "passed"
            observation_path.write_text(json.dumps(report), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "overstates verification"):
                binding_module.bind(knowledge, intake_path, observation_path)
        finally:
            td.cleanup(); kd.cleanup()
    def test_cli_refuses_existing_output(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            output = Path(td.name) / "binding.json"
            args = ["--knowledge-root", str(knowledge), "--intake", str(intake_path), "--observation", str(observation_path), "--output", str(output)]
            self.assertEqual(binding_module.main(args), 0)
            self.assertEqual(binding_module.main(args), 1)
            self.assertTrue(output.exists())
        finally:
            td.cleanup(); kd.cleanup()

    def test_concurrent_output_creation_is_preserved(self):
        td, kd, knowledge, intake_path, observation_path = self._fixture()
        try:
            output = Path(td.name) / "binding.json"
            original_bind = binding_module.bind

            def competing_writer(*args):
                result = original_bind(*args)
                output.write_text("concurrent output", encoding="utf-8")
                return result

            args = ["--knowledge-root", str(knowledge), "--intake", str(intake_path), "--observation", str(observation_path), "--output", str(output)]
            with patch.object(binding_module, "bind", side_effect=competing_writer):
                self.assertEqual(binding_module.main(args), 1)
            self.assertEqual(output.read_text(), "concurrent output")
        finally:
            td.cleanup(); kd.cleanup()


if __name__ == "__main__":
    unittest.main()

