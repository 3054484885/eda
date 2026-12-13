import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
spec = importlib.util.spec_from_file_location("project_intake", ROOT / "scripts" / "project_intake.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ProjectIntakeTests(unittest.TestCase):
    def test_complete_folder_is_snapshotted_and_stays_unverified(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td, tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as kd:
            project = Path(td) / "Board"
            project.mkdir()
            (project / "Board.eprj3").write_text(json.dumps({"format": "folder", "name": "Board"}), encoding="utf-8")
            (project / "sch").mkdir()
            (project / "sch" / "page.json").write_text("{}", encoding="utf-8")
            result = module.intake(Path(kd), project, "project://board", "unknown", "local-copy")
            self.assertEqual(result["snapshot"]["status"], "snapshot-created")
            self.assertEqual(result["assessment"]["four_layer_state"], "unknown")
            self.assertFalse(result["assessment"]["engineering_verified"])
            self.assertEqual(result["assessment"]["eda_write"], "not-run")
            self.assertEqual(len(result["snapshot"]["files"]), 2)
            record = json.loads((Path(kd) / "records" / (result["snapshot"]["record_id"] + ".json")).read_text(encoding="utf-8"))
            self.assertEqual(record["license"], "unknown")
            self.assertEqual(record["metadata"]["source_retrieval"], "local-copy")
            self.assertEqual(record["metadata"]["archive_inventory_sha256"], result["snapshot"]["archive_inventory_sha256"])
            self.assertNotEqual(result["snapshot"]["archive_inventory_sha256"], result["snapshot"]["intake_file_list_sha256"])

    def test_source_identity_reaches_authority_record_and_schema(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td, tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as kd:
            project = Path(td) / "Board"
            project.mkdir()
            (project / "Board.eprj3").write_text(json.dumps({"format": "folder", "name": "Board"}), encoding="utf-8")
            result = module.intake(Path(kd), project, "https://oshwhub.com/example/board", "CC-BY-4.0", "downloaded", "rev-7", "2026-12-14")
            record = json.loads((Path(kd) / "records" / (result["snapshot"]["record_id"] + ".json")).read_text(encoding="utf-8"))
            self.assertEqual(record["source_uri"], result["source"]["uri"])
            self.assertEqual(record["license"], result["source"]["license"])
            self.assertEqual(record["metadata"]["source_revision"], "rev-7")
            self.assertEqual(record["metadata"]["source_published_at"], "2026-12-14")
            schema = json.loads((ROOT / "knowledge" / "schemas" / "project-intake-v1.schema.json").read_text(encoding="utf-8"))
            from jsonschema import validate
            validate(result, schema)

    def test_snapshot_metadata_reserved_fields_are_rejected_and_default_is_unknown(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td, tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as kd:
            project = Path(td) / "Board"
            project.mkdir()
            (project / "Board.eprj3").write_text(json.dumps({"format": "folder", "name": "Board"}), encoding="utf-8")
            from evidence_base import snapshot_project
            with self.assertRaisesRegex(ValueError, "reserved"):
                snapshot_project(Path(kd), project, "project://board", metadata={"reviewer": "forged"})
            result = snapshot_project(Path(kd), project, "project://board")
            record = json.loads((Path(kd) / "records" / (result["record_id"] + ".json")).read_text(encoding="utf-8"))
            self.assertEqual(record["license"], "unknown")

    def test_missing_or_multiple_manifest_is_rejected_before_snapshot(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            project = Path(td)
            with self.assertRaises(ValueError): module._manifest(project)
            (project / "a.eprj3").write_text("{}", encoding="utf-8")
            (project / "b.eprj3").write_text("{}", encoding="utf-8")
            with self.assertRaises(ValueError): module._manifest(project)

    def test_c_drive_is_rejected(self):
        with self.assertRaises(ValueError): module._d_or_f(Path("C:/not-project"))

    def test_cli_writes_schema_valid_receipt_and_rejects_existing_output(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td, tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as kd:
            project = Path(td) / "Board"
            project.mkdir()
            (project / "Board.eprj3").write_text(json.dumps({"format": "folder", "name": "Board"}), encoding="utf-8")
            knowledge = Path(kd) / "knowledge"
            knowledge.mkdir()
            output = Path(kd) / "intake.json"
            args = [str(project), "--knowledge-root", str(knowledge), "--uri", "project://board",
                    "--license", "unknown", "--retrieval", "user-supplied", "--output", str(output)]
            stdout = StringIO()
            with redirect_stdout(stdout):
                self.assertEqual(module.main(args), 0)
            receipt = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(receipt["snapshot"]["status"], "snapshot-created")
            self.assertEqual(json.loads(stdout.getvalue())["snapshot"]["record_id"], receipt["snapshot"]["record_id"])
            with self.assertRaises(FileExistsError):
                output.open("x", encoding="utf-8")
            stderr = StringIO()
            with redirect_stderr(stderr):
                self.assertEqual(module.main(args), 1)
            self.assertIn("refusing to overwrite", stderr.getvalue())

    def test_cli_rejects_output_inside_source_project_before_snapshot(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td, tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as kd:
            project = Path(td) / "Board"
            project.mkdir()
            (project / "Board.eprj3").write_text(json.dumps({"format": "folder", "name": "Board"}), encoding="utf-8")
            output = project / "intake.json"
            args = [str(project), "--knowledge-root", str(Path(kd) / "knowledge"), "--uri", "project://board",
                    "--output", str(output)]
            stderr = StringIO()
            with redirect_stderr(stderr):
                self.assertEqual(module.main(args), 1)
            self.assertIn("cannot be inside source project", stderr.getvalue())
            self.assertFalse(output.exists())
            self.assertFalse((Path(kd) / "knowledge" / "records").exists())


if __name__ == "__main__":
    unittest.main()
