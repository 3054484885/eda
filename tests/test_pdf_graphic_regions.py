from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
import pdf_graphic_regions as regions


def primitive(identifier, kind, box, source_index):
    return {"id": identifier, "kind": kind, "bbox": list(box), "source_index": source_index}


class GraphicRegionGeometryTests(unittest.TestCase):
    def test_touching_and_nearby_primitives_group_but_distant_ones_do_not(self):
        items = [
            primitive("v0", "vector-path", [20, 20, 40, 40], 0),
            primitive("v1", "vector-path", [42, 22, 55, 38], 1),
            primitive("i0", "raster-image", [100, 100, 130, 140], 0),
        ]
        found, checks, normalized = regions.cluster_primitives(items, 200, 200, 3)
        self.assertEqual(len(found), 2)
        self.assertEqual(found[0]["member_primitive_ids"], ["v0", "v1"])
        self.assertEqual(found[0]["geometry_role"], "connected-graphic-cluster")
        self.assertEqual(found[1]["member_primitive_ids"], ["i0"])
        self.assertGreater(checks, 0)
        self.assertEqual(len(normalized), 3)

    def test_page_spanning_container_does_not_join_all_graphics(self):
        items = [
            primitive("v0", "vector-path", [0, 0, 612, 792], 0),
            primitive("v1", "vector-path", [100, 100, 130, 140], 1),
            primitive("v2", "vector-path", [132, 105, 145, 135], 2),
        ]
        found, _, _ = regions.cluster_primitives(items, 612, 792, 4)
        self.assertEqual(len(found), 2)
        container = next(x for x in found if x["geometry_role"] == "page-spanning-container")
        self.assertEqual(container["member_primitive_ids"], ["v0"])
        cluster = next(x for x in found if x["geometry_role"] == "connected-graphic-cluster")
        self.assertEqual(cluster["member_primitive_ids"], ["v1", "v2"])

    def test_result_order_does_not_depend_on_primitive_input_order(self):
        items = [
            primitive("v0", "vector-path", [20, 20, 40, 40], 0),
            primitive("v1", "vector-path", [42, 22, 55, 38], 1),
            primitive("i0", "raster-image", [100, 100, 130, 140], 0),
        ]
        a = regions.cluster_primitives(items, 200, 200, 3)[0]
        b = regions.cluster_primitives(list(reversed(items)), 200, 200, 3)[0]
        self.assertEqual(a, b)

    def test_nonfinite_duplicate_and_over_budget_inputs_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "Unique"):
            regions.cluster_primitives([
                primitive("v0", "vector-path", [1, 1, 2, 2], 0),
                primitive("v0", "vector-path", [3, 3, 4, 4], 1),
            ], 10, 10, 1)
        bad = primitive("v0", "vector-path", [1, 1, 2, 2], 0)
        bad["bbox"][0] = float("nan")
        with self.assertRaisesRegex(ValueError, "Finite"):
            regions.cluster_primitives([bad], 10, 10, 1)
        dense = [primitive(f"v{i}", "vector-path", [10, 10, 30, 30], i)
                 for i in range(400)]
        with self.assertRaisesRegex(ValueError, "pair-check budget"):
            regions.cluster_primitives(dense, 100, 100, 1)

    def test_zero_width_and_height_paths_are_preserved_as_small_boxes(self):
        found, _, normalized = regions.cluster_primitives(
            [primitive("v0", "vector-path", [10, 10, 10, 10], 0)], 100, 100, 1)
        self.assertEqual(len(found), 1)
        self.assertEqual(normalized[0]["bbox"], [10.0, 10.0, 10.25, 10.25])

    def test_text_context_checks_and_links_have_cumulative_budgets(self):
        region = {"bbox": [10, 10, 30, 30]}
        words = [
            {"id": "w0", "bbox": [15, 15, 18, 18]},
            {"id": "w1", "bbox": [20, 20, 23, 23]},
        ]
        counts = {"context_checks": 0, "context_links": 0}
        with patch.object(regions, "MAX_CONTEXT_CHECKS", 1):
            with self.assertRaisesRegex(ValueError, "text-context check budget"):
                regions._context_word_ids(region, words, 100, 100, 1, counts)
        self.assertEqual(counts["context_checks"], 2)

        counts = {"context_checks": 0, "context_links": 0}
        with patch.object(regions, "MAX_CONTEXT_LINKS", 1):
            with self.assertRaisesRegex(ValueError, "text-context link budget"):
                regions._context_word_ids(region, words, 100, 100, 1, counts)
        self.assertEqual(counts["context_links"], 2)


@unittest.skipUnless(sys.platform == "win32", "Evidence artifact checks require D-drive paths")
class GraphicRegionEvidenceTests(unittest.TestCase):
    def setUp(self):
        import pymupdf

        runtime = regions.ROOT / ".runtime"
        runtime.mkdir(exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=runtime)
        self.addCleanup(self.temporary.cleanup)
        self.folder = Path(self.temporary.name)
        self.root = self.folder / "store"
        self.pdf_path = self.folder / "sample.pdf"
        with pymupdf.open() as pdf:
            page = pdf.new_page(width=200, height=200)
            page.insert_text((35, 42), "Pin connection", fontsize=9)
            page.draw_rect((40, 50, 80, 90), color=(0, 0, 0), width=1)
            page.draw_line((80, 70), (96, 70), color=(0, 0, 0), width=1)
            page.draw_rect((96, 65, 110, 75), color=(0, 0, 0), width=1)
            page.draw_rect((145, 145, 165, 165), color=(0, 0, 0), width=1)
            page.draw_rect((0, 0, 200, 200), color=(0, 0, 1), width=0.5)
            pdf.save(self.pdf_path)
        self.source_id = kb.add(
            self.root, self.pdf_path, "test://pdf-graphic-regions/sample",
            kind="datasheet", license="test-license",
        )

    def test_derive_resolve_index_exclusion_and_restore(self):
        result = regions.derive(self.root, self.source_id, 1)
        self.assertEqual(result["assessment"], "candidate-unreviewed")
        report = regions.resolve(self.root, result["record_id"])
        self.assertEqual(report["source"]["record_id"], self.source_id)
        self.assertEqual(report["source"]["license"], "test-license")
        self.assertEqual(report["semantic_type"], "unknown")
        self.assertEqual(report["pin_identity"], "not-proven")
        self.assertEqual(report["topology"], "not-extracted")
        self.assertEqual(report["design_use"], "not-authorized")
        self.assertEqual(report["counts"]["vector_paths"], 5)
        self.assertGreater(report["counts"]["native_words"], 0)
        self.assertEqual(report["counts"]["regions"], len(report["regions"]))
        members = [member for region in report["regions"]
                   for member in region["member_primitive_ids"]]
        self.assertEqual(sorted(members), sorted(x["id"] for x in report["primitives"]))
        context = {word["id"]: word["text"] for word in report["native_words"]}
        self.assertTrue(any(context[item_id] == "Pin" for region in report["regions"]
                            for item_id in region["context_word_ids"]))

        output = self.folder / "report.json"
        export = regions.export_report(self.root, result["record_id"], output)
        self.assertEqual(export["record_id"], result["record_id"])
        self.assertEqual(json.loads(output.read_text(encoding="utf-8")), report)
        with self.assertRaisesRegex(ValueError, "new file"):
            regions.export_report(self.root, result["record_id"], output)
        with self.assertRaisesRegex(ValueError, "outside"):
            regions.export_report(self.root, result["record_id"], self.root / "bad.json")

        eb.build_index(self.root)
        self.assertFalse(eb.evaluation_snapshot(self.root)["units"])
        backup = self.folder / "backup.zip"
        eb.backup(self.root, backup)
        restored = self.folder / "restored"
        eb.restore(backup, restored)
        eb.build_index(restored)
        self.assertEqual(regions.resolve(restored, result["record_id"]), report)
        self.assertTrue(eb.doctor(restored)["ok"])

    def test_scanned_page_remains_one_page_spanning_raster_candidate(self):
        import pymupdf

        raster_source = self.folder / "raster-source.pdf"
        with pymupdf.open() as vector_doc:
            vector_page = vector_doc.new_page(width=16, height=16)
            vector_page.draw_rect((2, 2, 14, 14), color=(0, 0, 0), fill=(1, 1, 1))
            png = vector_page.get_pixmap(alpha=False).tobytes("png")
        with pymupdf.open() as pdf:
            page = pdf.new_page(width=200, height=200)
            page.insert_image(page.rect, stream=png)
            pdf.save(raster_source)
        source_id = kb.add(
            self.root, raster_source, "test://pdf-graphic-regions/scanned",
            kind="datasheet", license="test-license",
        )
        result = regions.derive(self.root, source_id, 1)
        report = regions.resolve(self.root, result["record_id"])
        self.assertEqual(report["counts"]["raster_image_instances"], 1)
        self.assertEqual(report["counts"]["native_words"], 0)
        self.assertEqual(len(report["regions"]), 1)
        self.assertEqual(report["regions"][0]["geometry_role"], "page-spanning-container")
        self.assertEqual(report["assessment"], "candidate-unreviewed")
        self.assertEqual(report["design_use"], "not-authorized")
    def test_forged_semantic_label_and_wrong_parent_are_rejected(self):
        result = regions.derive(self.root, self.source_id, 1)
        report = regions.resolve(self.root, result["record_id"])
        forged = deepcopy(report)
        forged["semantic_type"] = "pinout"
        forged_id = eb.save_artifact(
            self.root, forged, "forged://pdf-graphic-regions/semantic",
            "pipeline-run", self.source_id, metadata={"role": regions.ROLE},
        )
        with self.assertRaises(Exception):
            regions.resolve(self.root, forged_id)

        wrong_parent_id = eb.save_artifact(
            self.root, report, "forged://pdf-graphic-regions/parent",
            "pipeline-run", result["record_id"], metadata={"role": regions.ROLE},
        )
        with self.assertRaisesRegex(ValueError, "parent mismatch"):
            regions.resolve(self.root, wrong_parent_id)

    def test_wrong_source_kind_and_rotation_are_rejected(self):
        other = kb.add(self.root, self.pdf_path, "test://other-file", kind="other-file",
                       license="test-license")
        with self.assertRaisesRegex(ValueError, "Original datasheet"):
            regions.propose(self.root, other, 1)

        import pymupdf
        rotated_path = self.folder / "rotated.pdf"
        with pymupdf.open() as pdf:
            page = pdf.new_page(width=100, height=100)
            page.set_rotation(90)
            pdf.save(rotated_path)
        rotated_source = kb.add(
            self.root, rotated_path, "test://pdf-graphic-regions/rotated",
            kind="datasheet", license="test-license",
        )
        with self.assertRaisesRegex(ValueError, "Rotated PDF"):
            regions.propose(self.root, rotated_source, 1)


if __name__ == "__main__":
    unittest.main()
