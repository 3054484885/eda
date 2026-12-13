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
from unittest import mock
from http.server import ThreadingHTTPServer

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

    def test_snapshot_project_license_and_archive_inventory_are_authoritative(self):
        project = self.base / "Board"
        project.mkdir()
        (project / "Board.eprj3").write_text('{"format":"folder","name":"Board"}', encoding="utf-8")
        result = eb.snapshot_project(self.root, project, "project://board", license="MIT",
                                     metadata={"source_retrieval": "user-supplied", "source_revision": "r1"})
        record = eb.load_record(self.root, result["record_id"])[0]
        self.assertEqual(record["license"], "MIT")
        self.assertEqual(record["metadata"]["archive_inventory_sha256"], result["archive_inventory_sha256"])
        self.assertEqual(record["metadata"]["source_revision"], "r1")
        self.assertNotIn("reviewer", record["metadata"])

    def test_snapshot_project_default_license_and_reserved_metadata_fail_closed(self):
        project = self.base / "Board"
        project.mkdir()
        (project / "Board.eprj3").write_text('{"format":"folder"}', encoding="utf-8")
        result = eb.snapshot_project(self.root, project, "project://board")
        self.assertEqual(eb.load_record(self.root, result["record_id"])[0]["license"], "unknown")
        with self.assertRaisesRegex(ValueError, "reserved"):
            eb.snapshot_project(self.root, project, "project://board-2", metadata={"license": "forged"})
        with self.assertRaisesRegex(ValueError, "reserved"):
            eb.snapshot_project(self.root, project, "project://board-3", metadata={"archive_inventory_sha256": "forged"})

    def test_snapshot_project_uses_project_controlled_d_runtime_for_temporary_archive(self):
        project = self.base / "Board"
        project.mkdir()
        (project / "Board.eprj3").write_text('{"format":"folder"}', encoding="utf-8")
        observed = []
        original = eb.tempfile.TemporaryDirectory

        def capture(*args, **kwargs):
            observed.append(Path(kwargs["dir"]).resolve())
            return original(*args, **kwargs)

        with mock.patch.object(eb.tempfile, "TemporaryDirectory", side_effect=capture):
            eb.snapshot_project(self.root, project, "project://board")
        self.assertEqual(len(observed), 1)
        self.assertEqual(observed[0], (self.root / ".runtime" / "project-snapshot-tmp").resolve())
        self.assertTrue(observed[0].is_relative_to(self.root.resolve()))

    def test_snapshot_project_rejects_file_set_mutation_before_record(self):
        project = self.base / "Board"
        project.mkdir()
        (project / "Board.eprj3").write_text('{"format":"folder"}', encoding="utf-8")
        original = eb.zipfile.ZipFile.writestr

        def mutate_then_write(archive, zinfo_or_arcname, data, *args, **kwargs):
            if getattr(zinfo_or_arcname, "filename", zinfo_or_arcname) == "EVIDENCE-PROJECT-INVENTORY.json":
                (project / "late-file.txt").write_text("late", encoding="utf-8")
            return original(archive, zinfo_or_arcname, data, *args, **kwargs)

        with mock.patch.object(eb.zipfile.ZipFile, "writestr", new=mutate_then_write):
            with self.assertRaisesRegex(ValueError, "changed during snapshot"):
                eb.snapshot_project(self.root, project, "project://board")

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
