import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import datetime

spec = importlib.util.spec_from_file_location("kb", Path(__file__).resolve().parents[1] / "scripts/kb.py")
kb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kb)


class EvidenceStoreTests(unittest.TestCase):
    def test_evaluation_artifacts_never_enter_legacy_search(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td) / "store"
            file = Path(td) / "labels.json"
            file.write_text('{"query":"forbiddenlabeltoken","answer":"secretgold"}', encoding="utf-8")
            kb.add(root, file, "test://qrels", kind="retrieval-qrels")
            kb.add(root, file, "test://report", kind="evaluation-report")
            kb.rebuild(root)
            self.assertEqual(kb.search(root, "forbiddenlabeltoken secretgold"), [])

    def test_pdf_text_derivative_keeps_page_coordinates_and_ocr_notice(self):
        try:
            import pymupdf as fitz
        except ImportError:
            try:
                import fitz
            except ImportError:
                self.skipTest("PyMuPDF is optional")

        with tempfile.TemporaryDirectory() as td:
            root = Path(td) / "store"
            pdf_path = Path(td) / "datasheet.pdf"
            pdf = fitz.open()
            page = pdf.new_page()
            page.insert_text((72, 72), "VDD pin 3: 3.3 V supply")
            pdf.new_page()
            pdf.save(pdf_path)
            pdf.close()

            source_id = kb.add(root, pdf_path, "test://datasheet", kind="datasheet", license="test-license")
            result = kb.extract_pdf(root, source_id)
            self.assertEqual(result["pages"], 2)
            self.assertEqual(result["pages_needing_ocr"], [2])
            self.assertEqual(result["text_blocks"], 1)
            derivative = root / result["path"]
            text = derivative.read_text(encoding="utf-8")
            self.assertIn("bbox=", text)
            self.assertIn("OCR or manual review is required", text)

            records = {r["record_id"]: r for r in kb.read_records(root)}
            derived = records[result["record_id"]]
            self.assertEqual(derived["derived_from"], source_id)
            self.assertEqual(derived["license"], "test-license")
            self.assertTrue(kb.verify(root)["ok"])
            kb.rebuild(root)
            rows = kb.search(root, "VDD supply")
            self.assertTrue(any(row["record_id"] == result["record_id"] for row in rows))

    def test_rebuild_cjk_english_provenance_and_duplicate(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td) / "store"
            file = Path(td) / "data.md"
            file.write_text("# 电源布局\n四层板回流路径与去耦电容。\nTPS5430 pin 1 BOOT", encoding="utf-8")
            ident = kb.add(root, file, "test://datasheet", "hypothesis")
            self.assertEqual(ident, kb.add(root, file, "test://datasheet", "hypothesis"))
            self.assertEqual(kb.verify(root)["records_checked"], 1)
            kb.rebuild(root)
            for query in ["回流路径", "TPS5430", '" OR *']:
                rows = kb.search(root, query)
                if query != '" OR *':
                    self.assertTrue(rows)
                    self.assertEqual(rows[0]["record_id"], ident)
                    self.assertEqual(rows[0]["line_start"], 1)
            self.assertEqual(kb.search(root, "TPS5430", status="validated"), [])
            first = kb.search(root, "TPS5430")
            kb.rebuild(root)
            self.assertEqual(first, kb.search(root, "TPS5430"))

    def test_changed_revision_binary_and_tamper(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td) / "store"
            file = Path(td) / "a.md"
            file.write_text("revision one", encoding="utf-8")
            old = kb.add(root, file, "test://same")
            file.write_text("revision two", encoding="utf-8")
            new = kb.add(root, file, "test://same", derived_from=old)
            self.assertNotEqual(old, new)
            binary = Path(td) / "scan.pdf"
            binary.write_bytes(b"%PDF-test")
            kb.add(root, binary, "test://pdf")
            self.assertTrue(kb.verify(root)["ok"])
            kb.rebuild(root)
            self.assertEqual([row["record_id"] for row in kb.search(root, "revision")], [new])
            self.assertEqual(kb.search(root, "one"), [])
            self.assertEqual([row["record_id"] for row in kb.search(root, "two")], [new])
            record = kb.read_records(root)[0]
            sha = record["sha256"]
            (root / "objects" / sha[:2] / sha).write_bytes(b"corrupted")
            self.assertFalse(kb.verify(root)["ok"])
            with self.assertRaises(ValueError):
                kb.rebuild(root)

    def test_explicit_supersession_hides_stale_alias_but_preserves_history(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td) / "store"
            old_file = Path(td) / "old.md"
            new_file = Path(td) / "current.md"
            old_file.write_text("Contest plan says PCB suggestion only", encoding="utf-8")
            old = kb.add(root, old_file, "local://old-strategy", kind="strategy")
            new_file.write_text("Contest plan requires editable PCB and manufacturing outputs", encoding="utf-8")
            current = kb.add(root, new_file, "workspace://competition/strategy", kind="strategy", supersedes=[old])

            self.assertTrue(kb.verify(root)["ok"])
            kb.rebuild(root)
            self.assertEqual([r["record_id"] for r in kb.search(root, "contest plan")], [current])
            self.assertEqual(kb.search(root, "suggestion only"), [])
            self.assertEqual(kb.search(root, "manufacturing outputs")[0]["record_id"], current)
            self.assertEqual(len(kb.read_records(root)), 2)

    def test_identical_content_from_multiple_uris_is_indexed_once(self):
        # A fast/low-resolution clock can assign identical timestamps. The store
        # breaks that tie by record ID; "second import always wins" is invalid.
        early = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)
        late = early + datetime.timedelta(microseconds=1)
        for tied in (False, True):
            with self.subTest(tied=tied), tempfile.TemporaryDirectory() as td:
                root = Path(td) / "store"
                file = Path(td) / "same.md"
                file.write_text("one canonical evidence copy", encoding="utf-8")
                with patch.object(kb.dt, "datetime") as clock:
                    clock.now.side_effect = [early, early if tied else late]
                    first = kb.add(root, file, "file:///first", kind="paper-review")
                    second = kb.add(root, file, "workspace://canonical", kind="paper-review")
                kb.rebuild(root)
                rows = kb.search(root, "canonical evidence copy")
                self.assertEqual(len(rows), 1)
                self.assertEqual(rows[0]["record_id"], max(first, second) if tied else second)
                self.assertNotEqual(first, second)
                self.assertEqual(len(kb.read_records(root)), 2)
                kb.rebuild(root)
                self.assertEqual(rows, kb.search(root, "canonical evidence copy"))


if __name__ == "__main__":
    unittest.main()
