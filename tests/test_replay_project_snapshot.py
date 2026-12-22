from __future__ import annotations

import hashlib
import importlib.util
import json
import jsonschema
from unittest import mock
from pathlib import Path
import sys
import tempfile
import unittest
import warnings
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import evidence_base as eb
intake_spec = importlib.util.spec_from_file_location(
    "project_intake", ROOT / "scripts" / "project_intake.py"
)
intake_module = importlib.util.module_from_spec(intake_spec)
intake_spec.loader.exec_module(intake_module)

_spec = importlib.util.spec_from_file_location(
    "replay_project_snapshot", ROOT / "scripts" / "replay_project_snapshot.py"
)
replay_module = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(replay_module)


class ProjectSnapshotReplayTests(unittest.TestCase):
    def setUp(self):
        (ROOT / ".runtime").mkdir(exist_ok=True)
        self._temps: list[tempfile.TemporaryDirectory] = []

    def tearDown(self):
        for temporary in reversed(self._temps):
            temporary.cleanup()

    def _temp_dir(self) -> Path:
        temporary = tempfile.TemporaryDirectory(dir=ROOT / ".runtime")
        self._temps.append(temporary)
        return Path(temporary.name)

    def _snapshot_fixture(self):
        area = self._temp_dir()
        project = area / "source-project"
        project.mkdir()
        (project / "Board.eprj3").write_text(
            json.dumps({"format": "folder", "name": "Board"}), encoding="utf-8"
        )
        (project / "sch" / "page.json").parent.mkdir(parents=True)
        (project / "sch" / "page.json").write_bytes(b'{"page":"one"}\n')
        (project / "lib" / "device.elibz2").parent.mkdir(parents=True)
        (project / "lib" / "device.elibz2").write_bytes(bytes(range(256)))
        knowledge = area / "knowledge"
        knowledge.mkdir()
        snapshot = eb.snapshot_project(knowledge, project, "project://fixture", "unknown")
        destination = area / "restored-project"
        return area, project, knowledge, snapshot, destination

    def _synthetic_archive(self, rows, payloads, extra=()):
        area = self._temp_dir()
        archive_path = area / "synthetic.zip"
        inventory_bytes = json.dumps(rows, separators=(",", ":")).encode("utf-8")
        with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_STORED) as archive:
            archive.writestr(replay_module._INVENTORY_NAME, inventory_bytes)
            for path, data in payloads.items():
                archive.writestr(path, data)
            for path, data in extra:
                archive.writestr(path, data)
        record = {
            "kind": "eda-project-bundle",
            "sha256": hashlib.sha256(archive_path.read_bytes()).hexdigest(),
            "metadata": {"archive_inventory_sha256": eb.identity(rows)},
        }
        return record, archive_path

    def _test_stage(self):
        stage = self._temp_dir() / "stage"
        stage.mkdir()
        return stage

    def _rows(self):
        manifest = b'{"format":"folder","name":"Board"}'
        note = b"module bytes"
        rows = [
            {"path": "Board.eprj3", "size": len(manifest), "sha256": hashlib.sha256(manifest).hexdigest()},
            {"path": "sch/page.json", "size": len(note), "sha256": hashlib.sha256(note).hexdigest()},
        ]
        return rows, {"Board.eprj3": manifest, "sch/page.json": note}

    def test_replays_complete_project_bytes_but_leaves_engineering_authority_blocked(self):
        _, project, knowledge, snapshot, destination = self._snapshot_fixture()
        source_before = {
            path.relative_to(project).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in project.rglob("*") if path.is_file()
        }

        result = replay_module.replay(knowledge, snapshot["record_id"], destination)

        restored = {
            path.relative_to(destination).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in destination.rglob("*") if path.is_file()
        }
        self.assertEqual(restored, source_before)
        self.assertEqual(result["status"], "byte-replay-verified")
        self.assertEqual(result["file_count"], len(source_before))
        self.assertEqual(result["snapshot_record_id"], snapshot["record_id"])
        self.assertEqual(result["identity_scope"]["snapshot_record_id"], "verified")
        for field in ("project_uuid", "root_sha256", "run_id", "revision", "page_scope", "board_scope"):
            self.assertEqual(result["identity_scope"][field], "unknown", field)
        self.assertEqual(result["authority_state"], "unknown")
        self.assertEqual(result["engineering_state"], "blocked")

    def test_valid_intake_receipt_is_checked_against_archive_inventory(self):
        area, project, knowledge, _, destination = self._snapshot_fixture()
        receipt = intake_module.intake(
            knowledge, project, "project://fixture", "unknown", "local-copy"
        )
        receipt_path = area / "intake.json"
        receipt_path.write_text(json.dumps(receipt), encoding="utf-8")

        result = replay_module.replay(
            knowledge, receipt["snapshot"]["record_id"], destination, receipt_path
        )

        self.assertEqual(result["intake_receipt"]["state"], "verified")
        self.assertEqual(
            result["intake_receipt"]["record_id"], receipt["snapshot"]["record_id"]
        )
        self.assertEqual(
            result["intake_receipt"]["intake_file_list_sha256"],
            receipt["snapshot"]["intake_file_list_sha256"],
        )
        self.assertEqual(result["engineering_state"], "blocked")

    def test_rejects_intake_receipt_that_violates_schema(self):
        area, project, knowledge, _, destination = self._snapshot_fixture()
        receipt = intake_module.intake(
            knowledge, project, "project://fixture", "unknown", "local-copy"
        )
        receipt["assessment"]["engineering_verified"] = True
        receipt_path = area / "intake.json"
        receipt_path.write_text(json.dumps(receipt), encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "does not satisfy project-intake-v1 schema"):
            replay_module.replay(
                knowledge, receipt["snapshot"]["record_id"], destination, receipt_path
            )
        self.assertFalse(destination.exists())

    def test_invalid_intake_schema_is_reported_without_publishing(self):
        area, project, knowledge, _, destination = self._snapshot_fixture()
        receipt = intake_module.intake(
            knowledge, project, "project://fixture", "unknown", "local-copy"
        )
        receipt_path = area / "intake.json"
        receipt_path.write_text(json.dumps(receipt), encoding="utf-8")

        with mock.patch("jsonschema.validate", side_effect=jsonschema.SchemaError("bad schema")):
            with self.assertRaisesRegex(ValueError, "project-intake-v1 schema is invalid"):
                replay_module.replay(
                    knowledge, receipt["snapshot"]["record_id"], destination, receipt_path
                )
        self.assertFalse(destination.exists())

    def test_rejects_intake_receipt_with_source_revision_mismatch(self):
        area, project, knowledge, _, destination = self._snapshot_fixture()
        receipt = intake_module.intake(
            knowledge, project, "project://fixture", "unknown", "local-copy", "rev-1"
        )
        receipt["source"]["source_revision"] = "rev-2"
        receipt_path = area / "intake.json"
        receipt_path.write_text(json.dumps(receipt), encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "source metadata does not match immutable snapshot record"):
            replay_module.replay(
                knowledge, receipt["snapshot"]["record_id"], destination, receipt_path
            )
        self.assertFalse(destination.exists())

    def test_rejects_intake_receipt_manifest_outside_recorded_root(self):
        area, project, knowledge, _, destination = self._snapshot_fixture()
        receipt = intake_module.intake(
            knowledge, project, "project://fixture", "unknown", "local-copy"
        )
        receipt["project"]["manifest_path"] = "D:/elsewhere/Board.eprj3"
        receipt_path = area / "intake.json"
        receipt_path.write_text(json.dumps(receipt), encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "manifest path does not match archive root manifest"):
            replay_module.replay(
                knowledge, receipt["snapshot"]["record_id"], destination, receipt_path
            )
        self.assertFalse(destination.exists())
    def test_rejects_intake_receipt_with_wrong_snapshot_record_id(self):
        area, project, knowledge, _, destination = self._snapshot_fixture()
        receipt = intake_module.intake(
            knowledge, project, "project://fixture", "unknown", "local-copy"
        )
        receipt["snapshot"]["record_id"] = "0" * 64
        receipt_path = area / "intake.json"
        receipt_path.write_text(json.dumps(receipt), encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "snapshot record ID mismatch"):
            replay_module.replay(
                knowledge, intake_module.intake(
                    knowledge, project, "project://fixture", "unknown", "local-copy"
                )["snapshot"]["record_id"], destination, receipt_path
            )
        self.assertFalse(destination.exists())
    def test_refuses_existing_destination_without_changing_it(self):
        _, _, knowledge, snapshot, destination = self._snapshot_fixture()
        destination.mkdir()
        marker = destination / "keep.txt"
        marker.write_text("preserve", encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "refusing to overwrite"):
            replay_module.replay(knowledge, snapshot["record_id"], destination)

        self.assertEqual(marker.read_text(encoding="utf-8"), "preserve")

    def test_rejects_corrupt_snapshot_object_before_replay(self):
        _, _, knowledge, snapshot, destination = self._snapshot_fixture()
        record, archive_path = eb.load_record(knowledge, snapshot["record_id"])
        archive_path.write_bytes(archive_path.read_bytes() + b"tamper")

        with self.assertRaisesRegex(ValueError, "Object integrity failure"):
            replay_module.replay(knowledge, snapshot["record_id"], destination)
        self.assertFalse(destination.exists())

    def test_rejects_archive_missing_inventory_member(self):
        rows, payloads = self._rows()
        record, archive_path = self._synthetic_archive(rows, {"Board.eprj3": payloads["Board.eprj3"]})

        with self.assertRaisesRegex(ValueError, "entries do not match complete inventory"):
            replay_module._read_archive(record, archive_path, self._test_stage())

    def test_rejects_archive_with_extra_member(self):
        rows, payloads = self._rows()
        record, archive_path = self._synthetic_archive(
            rows, payloads, extra=(("unlisted.txt", b"extra"),)
        )

        with self.assertRaisesRegex(ValueError, "entries do not match complete inventory"):
            replay_module._read_archive(record, archive_path, self._test_stage())

    def test_rejects_unsafe_inventory_path_before_extracting(self):
        rows, payloads = self._rows()
        rows[1]["path"] = "../outside.json"
        payloads = {"Board.eprj3": payloads["Board.eprj3"], "../outside.json": b"escape"}
        rows[1]["size"] = len(payloads["../outside.json"])
        rows[1]["sha256"] = hashlib.sha256(payloads["../outside.json"]).hexdigest()
        rows.sort(key=lambda row: row["path"])
        record, archive_path = self._synthetic_archive(rows, payloads)

        with self.assertRaisesRegex(ValueError, "escapes project root"):
            replay_module._read_archive(record, archive_path, self._test_stage())

    def test_rejects_file_bytes_that_disagree_with_inventory(self):
        rows, payloads = self._rows()
        payloads["sch/page.json"] = b"changedbyte!"
        record, archive_path = self._synthetic_archive(rows, payloads)

        with self.assertRaisesRegex(ValueError, "file bytes do not match inventory"):
            replay_module._read_archive(record, archive_path, self._test_stage())

    def test_rejects_duplicate_archive_members(self):
        rows, payloads = self._rows()
        area = self._temp_dir()
        archive_path = area / "duplicate.zip"
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_STORED) as archive:
                archive.writestr(replay_module._INVENTORY_NAME, json.dumps(rows, separators=(",", ":")))
                archive.writestr("Board.eprj3", payloads["Board.eprj3"])
                archive.writestr("Board.eprj3", payloads["Board.eprj3"])
                archive.writestr("sch/page.json", payloads["sch/page.json"])
        record = {
            "kind": "eda-project-bundle",
            "sha256": hashlib.sha256(archive_path.read_bytes()).hexdigest(),
            "metadata": {"archive_inventory_sha256": eb.identity(rows)},
        }

        with self.assertRaisesRegex(ValueError, "duplicate entries"):
            replay_module._read_archive(record, archive_path, self._test_stage())


if __name__ == "__main__":
    unittest.main()
