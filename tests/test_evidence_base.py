"""Contract, recovery, and failure tests; synthetic examples are not AI accuracy."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile
import threading
import urllib.request
import urllib.error
from http.server import ThreadingHTTPServer
from jsonschema.exceptions import ValidationError

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import evidence_base as eb
import kb
import evidence_server


class EvidenceBaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "store"
        kb.initialize(self.root)

    def tearDown(self):
        self.temp.cleanup()

    def document(self, text="Supply is 3.3 V; limit is 3.6 V.", uri="test://sheet", **kwargs):
        path = self.base / "source.md"
        path.write_text(text, encoding="utf-8")
        return kb.add(self.root, path, uri, **kwargs)

    def pdf(self, text="Supply is 3.3 V; limit is 3.6 V."):
        import pymupdf as fitz
        path = self.base / "sample.pdf"
        with fitz.open() as pdf:
            page = pdf.new_page()
            page.insert_text((60, 60), text)
            page.set_rotation(90)
            pdf.new_page()
            pdf.save(path)
        source = kb.add(self.root, path, "test://pdf", kind="datasheet",
                        metadata={"mpn": "TEST-123", "manufacturer": "Test Inc", "package": "QFN-4"})
        result = eb.parse_pdf(self.root, source)
        return source, result["structure_record_id"]

    def assertions(self, structure, value="3.3", assessment="extracted"):
        doc, _ = eb.load_structure(self.root, structure)
        block = doc["pages"][0]["blocks"][0]
        field = {"entity": {"mpn": "TEST-123", "manufacturer": "Test Inc", "package": "QFN-4"},
                 "field": "supply_voltage", "category": "recommended", "value": value,
                 "unit": "V", "conditions": {"temperature": "25 degC"}, "assessment": assessment,
                 "evidence": {"structure_record_id": structure, "page": 1, "block_id": block["id"], "quote": block["text"]}}
        return {"schema_version": 1, "set_id": "test-" + value, "fields": [field]}

    def test_pdf_rotation_empty_page_and_stable_structure(self):
        source, structure = self.pdf()
        doc, rec = eb.load_structure(self.root, structure)
        self.assertEqual(rec["record_id"], source)
        self.assertEqual(doc["pages"][0]["original_rotation"], 90)
        self.assertEqual(doc["warnings"][0]["code"], "OCR_REQUIRED")
        self.assertIn("3.3 V", doc["pages"][0]["blocks"][0]["text"])
        again = eb.parse_pdf(self.root, source)
        self.assertEqual(structure, again["structure_record_id"])
        eb.build_index(self.root)
        row = eb.search(self.root, "supply", filters={"mpn": "TEST-123"})["results"][0]
        self.assertEqual(row["locator"]["page"], 1)
        resolved = eb.resolve(self.root, row["chunk_id"])
        self.assertTrue(Path(resolved["preview_object"]).is_file())
        self.assertEqual(eb.search(self.root, "supply", filters={"mpn": "TEST-124"})["results"], [])

    def test_revision_hides_derived_descendants_and_stale_index(self):
        old = self.document("old recommendation")
        derivative = self.base / "derived.md"
        derivative.write_text("obsolete unique phrase", encoding="utf-8")
        kb.add(self.root, derivative, "derived://old", derived_from=old)
        eb.build_index(self.root)
        self.assertTrue(eb.search(self.root, "obsolete")["results"])
        self.document("new recommendation")
        with self.assertRaisesRegex(ValueError, "stale"):
            eb.search(self.root, "obsolete")
        eb.build_index(self.root)
        self.assertEqual(eb.search(self.root, "obsolete")["results"], [])

    def test_quote_page_block_and_review_enforcement(self):
        _, structure = self.pdf()
        assertions = self.assertions(structure)
        self.assertTrue(eb.validate_assertions(self.root, assertions))
        for key, value in [("page", 99), ("block_id", "invented"), ("quote", "not present in this PDF")]:
            invalid = copy.deepcopy(assertions)
            invalid["fields"][0]["evidence"][key] = value
            with self.assertRaises(ValueError):
                eb.validate_assertions(self.root, invalid)
        invalid = self.assertions(structure, assessment="reviewed")
        with self.assertRaisesRegex(ValueError, "reviewer"):
            eb.validate_assertions(self.root, invalid)

    def test_conflict_does_not_merge_conditions_or_rating_categories(self):
        _, structure = self.pdf()
        for value in ["3.3", "3.6"]:
            assertions = self.assertions(structure, value)
            path = self.base / "assertions.json"
            path.write_bytes(eb.encode(assertions))
            eb.import_assertions(self.root, path)
        eb.build_index(self.root)
        self.assertEqual(eb.conflicts(self.root)["count"], 1)
        self.assertEqual(eb.conflicts(self.root)["groups"][0]["state"], "requires-review")
        for name, changes in [("max", {"category": "absolute-maximum"}), ("hot", {"conditions": {"temperature": "85 degC"}})]:
            data = self.assertions(structure, "9.9")
            data["set_id"] = name
            data["fields"][0].update(changes)
            path.write_bytes(eb.encode(data))
            eb.import_assertions(self.root, path)
        eb.build_index(self.root)
        self.assertEqual(eb.conflicts(self.root)["count"], 1)
        exact = eb.fields(self.root, {"category": "absolute-maximum", "mpn": "TEST-123"})
        self.assertEqual(exact["count"], 1)

    def test_reproducible_search_and_bounded_context(self):
        self.document("# Power\n" + "power voltage regulator\n" * 100)
        eb.build_index(self.root)
        first = [r["chunk_id"] for r in eb.search(self.root, "power")["results"]]
        eb.build_index(self.root)
        self.assertEqual(first, [r["chunk_id"] for r in eb.search(self.root, "power")["results"]])
        pack = eb.context_pack(self.root, "power", budget=1900)
        self.assertLessEqual(len(pack["context"]), 1900)
        self.assertEqual(len(pack["context"]), pack["used_chars"])
        self.assertTrue(pack["evidence"])

    def test_vectors_reject_stale_wrong_model_nan_and_duplicate(self):
        self.document("power regulation")
        eb.build_index(self.root)
        response = eb.search(self.root, "power")
        chunk_id = response["results"][0]["chunk_id"]
        vectors = {"corpus_id": response["index"]["corpus_id"], "model": "synthetic-test-only", "model_revision": "frozen-v1",
                   "units_id": response["index"]["units_id"], "dimension": 2, "vectors": [{"chunk_id": chunk_id, "vector": [1, 0]}]}
        path = self.base / "vectors.json"
        path.write_bytes(eb.encode(vectors))
        result = eb.import_vectors(self.root, path)
        self.assertEqual(result["coverage"], 1)
        query = {"model": vectors["model"], "model_revision": "frozen-v1", "vector": [1, 0]}
        self.assertIn("dense", eb.search(self.root, "power", query_embedding=query)["results"][0]["channels"])
        query["model_revision"] = "wrong"
        with self.assertRaisesRegex(ValueError, "incompatible"):
            eb.search(self.root, "power", query_embedding=query)
        for vector in [[float("nan"), 1], [0, 0], [1], [True, 1]]:
            with self.assertRaises(ValueError):
                eb.checked_vector(vector, 2)
        vectors["vectors"].append(vectors["vectors"][0])
        path.write_bytes(eb.encode(vectors))
        with self.assertRaisesRegex(ValueError, "duplicate"):
            eb.import_vectors(self.root, path)

    def test_backup_restore_and_tamper_rejection(self):
        self.document()
        eb.build_index(self.root)
        result = eb.backup(self.root, self.base / "backup.zip")
        self.assertFalse(result["indexes_included"])
        restored = self.base / "restored"
        self.assertTrue(eb.restore(self.base / "backup.zip", restored)["ok"])
        eb.build_index(restored)
        self.assertTrue(eb.search(restored, "supply")["results"])
        with self.assertRaises(ValueError):
            eb.restore(self.base / "backup.zip", restored)
        with zipfile.ZipFile(self.base / "backup.zip") as original, zipfile.ZipFile(self.base / "bad.zip", "w") as bad:
            for name in original.namelist():
                bad.writestr(name, b"tampered" if name.startswith("objects/") else original.read(name))
        with self.assertRaises(ValueError):
            eb.restore(self.base / "bad.zip", self.base / "bad-restore")
        self.assertFalse((self.base / "bad-restore").exists())

    def test_restore_rejects_path_traversal(self):
        path = self.base / "attack.zip"
        manifest = {"files": [{"path": "../escaped", "size": 1, "sha256": kb.digest(b"x")}]}
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("BACKUP-MANIFEST.json", eb.encode(manifest))
            archive.writestr("../escaped", b"x")
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            eb.restore(path, self.base / "restore")
        self.assertFalse((self.base / "escaped").exists())

    def test_metrics_unjudged_and_no_answer_not_fake_recall(self):
        self.document("power voltage")
        eb.build_index(self.root)
        response = eb.search(self.root, "power")
        chunk = response["results"][0]["chunk_id"]
        dataset = {"schema_version": 2, "dataset_id": "synthetic", "snapshot": eb.evaluation_snapshot(self.root)["snapshot"],
                   "partition": {"plan_id": "test-only", "families": [{"family_id": "test-family", "split": "development",
                       "source_record_ids": [response["results"][0]["source_record_id"]]}]},
                   "split": "development", "tuned_on": True,
                   "label_provenance": {"method": "developer", "procedure": "synthetic", "limitations": "not blind",
                       "revision_note": "initial", "parent_dataset_sha256": None}, "queries": [
            {"query_id": "q1", "text": "power", "filters": {}, "family_ids": ["test-family"],
             "answerability": {"state": "answerable", "rationale": "synthetic positive"}, "qrels": {chunk: 2}},
            {"query_id": "q2", "text": "voltage", "filters": {}, "family_ids": ["test-family"],
             "answerability": {"state": "unjudged", "rationale": "not labeled"}, "qrels": {}}]}
        report = eb.evaluate(self.root, dataset)
        self.assertEqual(report["macro_recall_at_k"], 1)
        self.assertEqual(report["macro_ndcg_at_k"], 1)
        self.assertEqual(report["macro_holes_at_k"], .5)
        self.assertIsNone(report["per_query"][1]["recall_at_k"])
        self.assertIsNone(report["per_query"][1]["returned_on_no_answer"])
        self.assertEqual(report["no_answer_queries"], 0)
        self.assertEqual(report["unjudged_queries"], 1)
        self.assertEqual(report["relevant_queries"], 1)

    def test_record_path_and_corrupt_existing_record_rejected(self):
        with self.assertRaises(ValueError):
            eb.load_record(self.root, "../outside")
        record_id = self.document()
        path = self.root / "records" / (record_id + ".json")
        record = json.loads(path.read_text(encoding="utf-8"))
        record["status"] = "validated"
        path.write_bytes(eb.encode(record))
        with self.assertRaises(ValueError):
            self.document()

    def test_parse_failure_is_logged_without_fake_structure(self):
        record = self.document("This is not a PDF")
        with self.assertRaisesRegex(ValueError, "PDF"):
            eb.parse_pdf(self.root, record)
        records = kb.read_records(self.root)
        failed = [r for r in records if r["kind"] == "pipeline-run"]
        self.assertEqual(len(failed), 1)
        self.assertEqual(eb.read_json(eb.load_record(self.root, failed[0]["record_id"])[1])["state"], "failed")
        self.assertFalse(any(r["kind"] == "document-structure" for r in records))

    def test_project_snapshot_includes_sibling_sources_and_is_idempotent(self):
        project = self.base / "project"
        (project / "sch/S1").mkdir(parents=True)
        (project / "Demo.eprj3").write_text('{"format":"folder","name":"Demo"}', encoding="utf-8")
        (project / "sch/S1/P1.esch2").write_text("source bytes", encoding="utf-8")
        first = eb.snapshot_project(self.root, project, "project://demo")
        second = eb.snapshot_project(self.root, project, "project://demo")
        self.assertEqual(first["record_id"], second["record_id"])
        self.assertEqual(first["files"], 2)
        _, obj = eb.load_record(self.root, first["record_id"])
        with zipfile.ZipFile(obj) as archive:
            self.assertEqual(archive.read("sch/S1/P1.esch2"), b"source bytes")

    def test_project_member_is_exact_immutable_excluded_and_recoverable(self):
        project = self.base / "member-project"
        (project / "sch").mkdir(parents=True)
        (project / "Demo.eprj3").write_text('{"format":"folder"}', encoding="utf-8")
        raw = b'\xef\xbb\xbfMemberSecretMarker\r\nnull|'
        (project / "sch/P1.esch2").write_bytes(raw)
        parent = eb.snapshot_project(self.root, project, "project://member")["record_id"]
        first = eb.import_project_member(self.root, parent, "sch/P1.esch2")
        self.assertEqual(first, eb.import_project_member(self.root, parent, "sch/P1.esch2"))
        record, obj = eb.load_record(self.root, first["record_id"])
        self.assertEqual(obj.read_bytes(), raw)
        self.assertEqual(record["derived_from"], parent)
        self.assertEqual(record["status"], "unverified")
        self.assertEqual(record["license"], "unknown")
        self.assertEqual(record["metadata"]["member_path"], "sch/P1.esch2")
        for bad in ("../sch/P1.esch2", "sch\\P1.esch2", "missing", "SCH/P1.esch2"):
            with self.assertRaisesRegex(ValueError, "Exact project"):
                eb.import_project_member(self.root, parent, bad)
        eb.build_index(self.root)
        self.assertEqual(eb.search(self.root, "MemberSecretMarker")["results"], [])
        backup = self.base / "member.zip"
        eb.backup(self.root, backup)
        restored = self.base / "restored"
        eb.restore(backup, restored)
        self.assertEqual(eb.load_record(restored, first["record_id"])[1].read_bytes(), raw)

    def test_project_member_rejects_corrupt_unselected_sibling_before_import(self):
        archive_path = self.base / "corrupt.zip"
        inventory = [{"path": "Demo.eprj3", "size": 19, "sha256": "0" * 64},
                     {"path": "page.esch2", "size": 1, "sha256": kb.digest(b'x')}]
        with zipfile.ZipFile(archive_path, 'w') as archive:
            archive.writestr('Demo.eprj3', '{"format":"folder"}')
            archive.writestr('page.esch2', b'x')
            archive.writestr('EVIDENCE-PROJECT-INVENTORY.json', json.dumps(inventory))
        parent = kb.add(self.root, archive_path, 'project://corrupt', kind='eda-project-bundle')
        before = list((self.root / 'records').glob('*.json'))
        with self.assertRaisesRegex(ValueError, 'inventory verification'):
            eb.import_project_member(self.root, parent, 'page.esch2')
        self.assertEqual(before, list((self.root / 'records').glob('*.json')))

    def test_eprj3_manifest_observation_preserves_structure_and_parentage(self):
        project = self.base / "observed-project"
        project.mkdir()
        manifest = {
            "format": "folder", "name": "EPRJ3SearchMarker", "boards": [],
            "profile": {"boards": [{"source": "", "label/name": None, "notes~raw": [True, 0]}]}
        }
        (project / "Demo.eprj3").write_text(json.dumps(manifest), encoding="utf-8")
        (project / "sch.eprj3data").write_text("sibling", encoding="utf-8")
        snapshot = eb.snapshot_project(self.root, project, "project://manifest-observation")

        result = eb.observe_eprj3_manifest(self.root, snapshot["record_id"])
        self.assertTrue(result["ok"])
        record, path = eb.load_record(self.root, result["record_id"])
        self.assertEqual(record["kind"], "eda-manifest-observation")
        self.assertEqual(record["derived_from"], snapshot["record_id"])
        observation = eb.read_json(path)
        self.assertEqual(observation["assessment"], "structural-observation-only")
        self.assertEqual(observation["semantic_relationships"], "not-inferred")
        self.assertEqual(observation["manifest"]["boards"], [])
        nodes = {item["pointer"]: item for item in observation["nodes"]}
        self.assertEqual(nodes["/profile/boards/0/source"]["value"], "")
        self.assertEqual(nodes["/profile/boards/0/label~1name"]["json_type"], "null")
        self.assertEqual(nodes["/profile/boards/0/notes~0raw"]["item_count"], 2)
        repeated = eb.observe_eprj3_manifest(self.root, snapshot["record_id"])
        self.assertEqual(result["record_id"], repeated["record_id"])
        eb.build_index(self.root)
        hits = eb.search(self.root, "EPRJ3SearchMarker", mode="bm25")["results"]
        self.assertIn(result["record_id"], {item["record_id"] for item in hits})

    def test_eprj3_manifest_observation_rejects_wrong_parent_and_invalid_snapshot(self):
        document = self.document("not a project")
        with self.assertRaisesRegex(ValueError, "Parent record"):
            eb.observe_eprj3_manifest(self.root, document)

        broken = self.base / "broken-snapshot.zip"
        with zipfile.ZipFile(broken, "w") as archive:
            archive.writestr("Demo.eprj3", '{"format":"folder"}')
            archive.writestr("EVIDENCE-PROJECT-INVENTORY.json", "[]")
        broken_id = kb.add(self.root, broken, "project://broken", kind="eda-project-bundle")
        with self.assertRaisesRegex(ValueError, "entries do not match"):
            eb.observe_eprj3_manifest(self.root, broken_id)

        ambiguous = self.base / "duplicate-key-project"
        ambiguous.mkdir()
        (ambiguous / "Demo.eprj3").write_text('{"format":"other","format":"folder"}', encoding="utf-8")
        records_before = sorted((self.root / "records").glob("*.json"))
        with self.assertRaisesRegex(ValueError, "Duplicate JSON object key"):
            eb.snapshot_project(self.root, ambiguous, "project://duplicate-manifest-key")
        self.assertEqual(sorted((self.root / "records").glob("*.json")), records_before)

    def test_eprj3_profile_graph_is_searchable_and_keeps_source_lineage(self):
        project = self.base / "profile-graph-project"
        project.mkdir()
        manifest = {
            "format": "folder", "boards": [],
            "profile": {
                "boards": {"B1": {"uuid": "B1"}},
                "schematics": {"S1": {"uuid": "S1", "board": "B1"}},
                "sheets": {"P1": {"uuid": "P1", "schematic_uuid": "S1"}},
                "pcbs": {"PCB1": {"uuid": "PCB1", "board": "B1"}},
                "panels": {},
            },
        }
        (project / "Graph.eprj3").write_text(json.dumps(manifest), encoding="utf-8")
        snapshot = eb.snapshot_project(self.root, project, "project://profile-graph")
        observation = eb.observe_eprj3_manifest(self.root, snapshot["record_id"])
        graph = eb.derive_eprj3_profile_graph(self.root, observation["record_id"])
        record, path = eb.load_record(self.root, graph["record_id"])
        self.assertEqual(record["kind"], "eda-profile-identity-graph")
        self.assertEqual(record["derived_from"], observation["record_id"])
        payload = eb.read_json(path)
        self.assertEqual(payload["views"]["root_profile_boards_comparison"], "id-set-different")
        self.assertEqual(len(payload["references"]), 3)
        self.assertTrue(all(item["state"] == "resolved-exact-id-candidate" for item in payload["references"]))
        eb.build_index(self.root)
        hits = eb.search(self.root, "resolved-exact-id-candidate", mode="bm25")["results"]
        self.assertIn(graph["record_id"], {item["record_id"] for item in hits})

    def _attested_project(self):
        repository = self.base / "source-repository"
        project = repository / "power"
        (project / "sch/S1").mkdir(parents=True)
        (project / "Demo.eprj3").write_text('{"format":"folder","name":"Demo"}', encoding="utf-8")
        (project / "sch/S1/P1.esch2").write_text("source bytes", encoding="utf-8")
        (project / "LICENSE").write_text("Example license text", encoding="utf-8")
        (repository / ".gitignore").write_text("ignored-local.bin\n", encoding="utf-8")
        subprocess.run(["git", "init", str(repository)], check=True, capture_output=True)
        subprocess.run(["git", "-C", str(repository), "config", "user.name", "Evidence Test"], check=True)
        subprocess.run(["git", "-C", str(repository), "config", "user.email", "evidence@example.invalid"], check=True)
        subprocess.run(["git", "-C", str(repository), "remote", "add", "origin", "https://github.com/example/power.git"], check=True)
        subprocess.run(["git", "-C", str(repository), "add", "power", ".gitignore"], check=True)
        subprocess.run(["git", "-C", str(repository), "commit", "-m", "fixture"], check=True, capture_output=True)
        commit = subprocess.run(["git", "-C", str(repository), "rev-parse", "HEAD"], check=True,
                                capture_output=True, text=True).stdout.strip()
        manifest_sha = kb.file_digest(project / "Demo.eprj3")
        license_sha = kb.file_digest(project / "LICENSE")
        attestation_path = self.base / "attestation.json"
        attestation = {
            "schema_version": 1,
            "kind": "eprj3-source-attestation",
            "repository_url": "https://github.com/example/power",
            "commit": commit,
            "project_path": "power",
            "manifest_path": "Demo.eprj3",
            "manifest_sha256": manifest_sha,
            "license_declaration": {
                "status": "declared", "expression": "MIT", "evidence_path": "LICENSE",
                "evidence_sha256": license_sha, "review_state": "unreviewed"
            },
            "source_assessment": "candidate-unreviewed"
        }
        attestation_path.write_bytes(eb.encode(attestation))
        return project, repository, attestation_path, attestation

    def test_attested_project_snapshot_binds_git_source_manifest_and_license_bytes(self):
        project, _, attestation_path, _ = self._attested_project()
        result = eb.snapshot_project(self.root, project, "project://attested-demo", attestation_path)
        self.assertTrue(result["source_attested"])
        _, obj = eb.load_record(self.root, result["record_id"])
        with zipfile.ZipFile(obj) as archive:
            attestation = json.loads(archive.read("EVIDENCE-EPRJ3-SOURCE-ATTESTATION.json"))
            self.assertTrue(attestation["verification"]["head_commit_matches"])
            self.assertTrue(attestation["verification"]["all_project_files_tracked"])
            self.assertEqual(archive.read("LICENSE"), b"Example license text")
        repeated = eb.snapshot_project(self.root, project, "project://attested-demo", attestation_path)
        self.assertEqual(result["record_id"], repeated["record_id"])

    def test_attested_project_rejects_dirty_tree_commit_mismatch_and_bad_paths(self):
        project, _, attestation_path, attestation = self._attested_project()
        source = project / "sch/S1/P1.esch2"
        source.write_text("modified source", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "dirty"):
            eb.snapshot_project(self.root, project, "project://dirty", attestation_path)
        source.write_text("source bytes", encoding="utf-8")

        attestation["commit"] = "0" * 40
        attestation_path.write_bytes(eb.encode(attestation))
        with self.assertRaisesRegex(ValueError, "HEAD"):
            eb.snapshot_project(self.root, project, "project://wrong-commit", attestation_path)

        attestation["commit"] = subprocess.run(
            ["git", "-C", str(project.parent), "rev-parse", "HEAD"], check=True,
            capture_output=True, text=True
        ).stdout.strip()
        attestation["project_path"] = "../outside"
        attestation_path.write_bytes(eb.encode(attestation))
        with self.assertRaises((ValueError, ValidationError)):
            eb.snapshot_project(self.root, project, "project://unsafe-path", attestation_path)

        attestation["project_path"] = "power"
        attestation["repository_url"] = "https://github.com/example/other-project"
        attestation_path.write_bytes(eb.encode(attestation))
        with self.assertRaisesRegex(ValueError, "remote"):
            eb.snapshot_project(self.root, project, "project://wrong-remote", attestation_path)

        attestation["repository_url"] = "https://github.com/example/power"
        attestation["verification"] = {"head_commit_matches": True}
        attestation_path.write_bytes(eb.encode(attestation))
        with self.assertRaisesRegex(ValueError, "must not contain tool verification"):
            eb.snapshot_project(self.root, project, "project://forged-verification", attestation_path)

    def test_attested_project_rejects_license_hash_mismatch_and_untracked_file(self):
        project, _, attestation_path, attestation = self._attested_project()
        attestation["license_declaration"]["evidence_sha256"] = "0" * 64
        attestation_path.write_bytes(eb.encode(attestation))
        with self.assertRaisesRegex(ValueError, "License evidence"):
            eb.snapshot_project(self.root, project, "project://wrong-license", attestation_path)

        attestation["license_declaration"]["evidence_sha256"] = kb.file_digest(project / "LICENSE")
        attestation_path.write_bytes(eb.encode(attestation))
        (project / "ignored-local.bin").write_bytes(b"not in source commit")
        with self.assertRaisesRegex(ValueError, "tracked"):
            eb.snapshot_project(self.root, project, "project://untracked", attestation_path)

    def test_attested_project_keeps_unknown_license_unknown_and_checks_manifest_hash(self):
        project, _, attestation_path, attestation = self._attested_project()
        attestation["manifest_sha256"] = "0" * 64
        attestation_path.write_bytes(eb.encode(attestation))
        with self.assertRaisesRegex(ValueError, "manifest SHA-256"):
            eb.snapshot_project(self.root, project, "project://wrong-manifest", attestation_path)

        attestation["manifest_sha256"] = kb.file_digest(project / "Demo.eprj3")
        attestation["license_declaration"] = {
            "status": "unknown", "expression": None, "evidence_path": None,
            "evidence_sha256": None, "review_state": "unreviewed"
        }
        attestation_path.write_bytes(eb.encode(attestation))
        result = eb.snapshot_project(self.root, project, "project://unknown-license", attestation_path)
        _, obj = eb.load_record(self.root, result["record_id"])
        with zipfile.ZipFile(obj) as archive:
            archived = json.loads(archive.read("EVIDENCE-EPRJ3-SOURCE-ATTESTATION.json"))
        self.assertEqual(archived["license_declaration"]["status"], "unknown")
        self.assertIsNone(archived["verification"]["license_evidence_matches_snapshot"])

    def test_project_snapshot_rejects_reserved_archive_entry_collision(self):
        project = self.base / "reserved-project"
        project.mkdir()
        (project / "Demo.eprj3").write_text('{"format":"folder","name":"Demo"}', encoding="utf-8")
        (project / "EVIDENCE-PROJECT-INVENTORY.json").write_text("not an inventory", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "reserved evidence archive path"):
            eb.snapshot_project(self.root, project, "project://reserved")

    def test_os_lock_parallel_writers_and_process_death(self):
        path = self.base / "shared.md"
        path.write_text("shared source", encoding="utf-8")
        command = [sys.executable, str(SCRIPTS / "kb.py"), "--root", str(self.root), "ingest", str(path), "--uri", "test://concurrent"]
        processes = [subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(4)]
        ids = []
        for process in processes:
            stdout, stderr = process.communicate(timeout=30)
            self.assertEqual(process.returncode, 0, stderr)
            ids.append(json.loads(stdout)["record_id"])
        self.assertEqual(len(set(ids)), 1)
        self.assertTrue(kb.verify(self.root)["ok"])
        code = "import sys,time; from pathlib import Path; sys.path.insert(0,sys.argv[1]); import kb; "
        code += "\nwith kb.store_lock(Path(sys.argv[2])):\n print('locked',flush=True)\n time.sleep(30)"
        process = subprocess.Popen([sys.executable, "-c", code, str(SCRIPTS), str(self.root)], stdout=subprocess.PIPE)
        self.assertEqual(process.stdout.readline().strip(), b"locked")
        process.kill()
        process.wait(timeout=10)
        process.stdout.close()
        with kb.store_lock(self.root, timeout=1):
            pass

    def test_loopback_browser_search_asset_and_host_boundary(self):
        self.document("power regulation")
        eb.build_index(self.root)
        server = ThreadingHTTPServer(("127.0.0.1", 0), evidence_server.handler_for(self.root))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = "http://127.0.0.1:" + str(server.server_port)
        try:
            with urllib.request.urlopen(base + "/") as response:
                self.assertIn(b"WishHardware", response.read())
                self.assertIn("frame-ancestors 'none'", response.headers["Content-Security-Policy"])
            with urllib.request.urlopen(base + "/api/search?q=power") as response:
                rows = json.load(response)["results"]
                self.assertTrue(rows)
            with urllib.request.urlopen(base + "/api/evidence/" + rows[0]["chunk_id"]) as response:
                self.assertTrue(json.load(response)["ok"])
            invalid = urllib.request.Request(base + "/api/status", headers={"Host": "untrusted.example"})
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(invalid)
            self.assertEqual(caught.exception.code, 403)
            caught.exception.close()
            with self.assertRaises(urllib.error.HTTPError) as bad_path:
                urllib.request.urlopen(base + "/asset/..%2Fsecret")
            bad_path.exception.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()
