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
import reference_vector_primitives as vectors


class VectorPrimitiveUnitTests(unittest.TestCase):
    def test_commands_keep_distinct_geometry_and_reject_unknown_operators(self):
        import pymupdf

        line = vectors._item(("l", pymupdf.Point(1, 2), pymupdf.Point(3, 4)))
        curve = vectors._item(("c", pymupdf.Point(1, 2), pymupdf.Point(2, 3),
                               pymupdf.Point(4, 3), pymupdf.Point(5, 2)))
        rect = vectors._item(("re", pymupdf.Rect(10, 20, 30, 40), 1))
        quad = vectors._item(("qu", pymupdf.Quad((1, 2), (3, 2), (1, 4), (3, 4))))
        self.assertEqual(line["command"], "line")
        self.assertEqual(line["points"], [[1.0, 2.0], [3.0, 4.0]])
        self.assertEqual(curve["command"], "cubic-bezier")
        self.assertEqual(len(curve["points"]), 4)
        self.assertEqual(rect["rect"], [10.0, 20.0, 30.0, 40.0])
        self.assertEqual(rect["orientation"], 1)
        self.assertEqual(quad["command"], "quad")
        self.assertEqual(quad["quad"]["lr"], [3.0, 4.0])
        with self.assertRaisesRegex(ValueError, "Unsupported PyMuPDF"):
            vectors._item(("unknown", 1, 2))

    def test_item_and_color_budgets_fail_closed(self):
        import pymupdf

        drawing = {"type": "s", "items": [("l", pymupdf.Point(0, 0), pymupdf.Point(1, 1))],
                   "rect": pymupdf.Rect(0, 0, 1, 1), "color": (0, 0, 0),
                   "width": 1, "lineCap": (0, 0, 0), "lineJoin": 0,
                   "closePath": False, "dashes": "[] 0", "fill": None,
                   "fill_opacity": None, "even_odd": None, "stroke_opacity": 1,
                   "seqno": 0, "layer": ""}
        with patch.object(vectors, "MAX_ITEMS", 0):
            with self.assertRaisesRegex(ValueError, "item budget"):
                vectors._drawing(drawing, 0, [0])
        with self.assertRaisesRegex(ValueError, "color component list"):
            vectors._color((0, 0, 0, 0, 0), "Stroke color")

    def test_extended_clip_and_group_hierarchy_are_preserved(self):
        import pymupdf

        clip = vectors._drawing({"type": "clip", "items": [], "scissor": pymupdf.Rect(1, 2, 8, 9),
                                 "level": 1, "layer": "Layer A", "seqno": 2}, 0, [0])
        group = vectors._drawing({"type": "group", "items": [], "rect": pymupdf.Rect(2, 3, 7, 8),
                                  "level": 0, "isolated": True, "knockout": False,
                                  "blendmode": "Normal", "opacity": 0.5, "seqno": 1}, 1, [0])
        self.assertEqual(clip["type"], "clip")
        self.assertEqual(clip["hierarchy"]["scissor_bbox"], [1.0, 2.0, 8.0, 9.0])
        self.assertEqual(clip["hierarchy"]["layer"], "Layer A")
        self.assertEqual(group["type"], "group")
        self.assertTrue(group["hierarchy"]["isolated"])
        self.assertFalse(group["hierarchy"]["knockout"])
        self.assertEqual(group["hierarchy"]["group_opacity"], 0.5)

    def test_report_schema_rejects_missing_command_points_and_state_upgrade(self):
        import pymupdf

        with pymupdf.open() as document:
            page = document.new_page(width=20, height=20)
            page.draw_line((2, 2), (10, 2), color=(0, 0, 0), width=0.5)
            paths, item_count = vectors._extract(page)
        report = {
            "schema_version": 1, "kind": vectors.ROLE, "algorithm": vectors.ALGORITHM,
            "source": {"record_id": "a" * 64, "sha256": "b" * 64, "byte_length": 10,
                       "source_uri": "test://source", "license": "test", "status": "candidate"},
            "page": 1, "page_count": 1, "page_bbox": [0, 0, 20, 20],
            "coordinates": "PDF points; unrotated page; top-left origin; physical page is 1-based",
            "producer": {"pymupdf_version": "test", "extended_drawings": True},
            "paths": paths, "counts": {"paths": len(paths), "items": item_count, "clips": 0,
                "groups": 0, "drawing_paths": len(paths)},
            "states": {"assessment": "candidate-unreviewed", "semantic_type": "unknown",
                "electrical_connection": "unknown", "topology": "not-extracted", "design_use": "not-authorized"},
            "implementation": {"provider_sha256": "c" * 64, "schema_sha256": "d" * 64},
            "limitations": list(vectors.LIMITATIONS),
        }
        eb.configuration_validator(vectors.SCHEMA).validate(report)
        forged = deepcopy(report)
        forged["paths"][0]["items"][0]["points"] = []
        with self.assertRaises(Exception):
            eb.configuration_validator(vectors.SCHEMA).validate(forged)
        forged = deepcopy(report)
        forged["states"]["electrical_connection"] = "connected"
        with self.assertRaises(Exception):
            eb.configuration_validator(vectors.SCHEMA).validate(forged)

    def test_report_validator_rejects_non_boolean_state_and_inconsistent_counts(self):
        import pymupdf

        with pymupdf.open() as document:
            page = document.new_page(width=20, height=20)
            page.draw_line((2, 2), (10, 2), color=(0, 0, 0), width=0.5)
            paths, item_count = vectors._extract(page)
        report = {
            "schema_version": 1, "kind": vectors.ROLE, "algorithm": vectors.ALGORITHM,
            "source": {"record_id": "a" * 64, "sha256": "b" * 64, "byte_length": 10,
                       "source_uri": "test://source", "license": "test", "status": "candidate"},
            "page": 1, "page_count": 1, "page_bbox": [0, 0, 20, 20],
            "coordinates": "PDF points; unrotated page; top-left origin; physical page is 1-based",
            "producer": {"pymupdf_version": "test", "extended_drawings": True},
            "paths": paths, "counts": {"paths": len(paths), "items": item_count, "clips": 0,
                "groups": 0, "drawing_paths": len(paths)},
            "states": {"assessment": "candidate-unreviewed", "semantic_type": "unknown",
                "electrical_connection": "unknown", "topology": "not-extracted", "design_use": "not-authorized"},
            "implementation": {"provider_sha256": kb.file_digest(Path(vectors.__file__)),
                               "schema_sha256": kb.file_digest(vectors.SCHEMA)},
            "limitations": list(vectors.LIMITATIONS),
        }
        vectors._validate(report)

        malformed_boolean = deepcopy(report)
        malformed_boolean["paths"][0]["style"]["close_path"] = 1
        with self.assertRaises(vectors.ValidationError):
            vectors._validate(malformed_boolean)

        inconsistent_counts = deepcopy(report)
        inconsistent_counts["counts"]["items"] += 1
        with self.assertRaisesRegex(ValueError, "counts mismatch"):
            vectors._validate(inconsistent_counts)


@unittest.skipUnless(sys.platform == "win32", "Evidence artifact checks require D-drive paths")
class VectorPrimitiveEvidenceTests(unittest.TestCase):
    def setUp(self):
        import pymupdf

        runtime = vectors.ROOT / ".runtime"
        runtime.mkdir(exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=runtime)
        self.addCleanup(self.temporary.cleanup)
        self.folder = Path(self.temporary.name)
        self.root = self.folder / "store"
        self.pdf_path = self.folder / "vector-fixture.pdf"
        with pymupdf.open() as document:
            page = document.new_page(width=160, height=120)
            page.draw_line((10, 10), (40, 10), color=(0, 0, 0), width=0.6)
            page.draw_rect((10, 25, 40, 45), color=(0, 0, 1), fill=(1, 1, 1), width=1.25)
            page.draw_bezier((60, 60), (65, 40), (75, 80), (85, 60),
                             color=(1, 0, 0), width=1.5)
            page.draw_polyline([(100, 10), (110, 20), (120, 10)], color=(0, 0, 0), width=0.5)
            document.save(self.pdf_path)
        self.source_id = kb.add(self.root, self.pdf_path, "test://vector-primitives/source",
                                kind="datasheet", license="test-license")

    def test_derive_replay_restore_and_exact_native_command_observations(self):
        result = vectors.derive(self.root, self.source_id, 1)
        report = vectors.resolve(self.root, result["record_id"])
        commands = [item["command"] for path in report["paths"] for item in path["items"]]
        self.assertIn("line", commands)
        self.assertIn("rectangle", commands)
        self.assertIn("cubic-bezier", commands)
        self.assertEqual(report["source"]["record_id"], self.source_id)
        self.assertEqual(report["counts"]["items"], sum(len(path["items"]) for path in report["paths"]))
        self.assertEqual(report["states"]["electrical_connection"], "unknown")
        self.assertEqual(report["states"]["topology"], "not-extracted")
        self.assertEqual(report["states"]["design_use"], "not-authorized")

        output = self.folder / "vector-report.json"
        vectors.export_report(self.root, result["record_id"], output)
        self.assertEqual(json.loads(output.read_text(encoding="utf-8")), report)
        with self.assertRaisesRegex(ValueError, "new file"):
            vectors.export_report(self.root, result["record_id"], output)
        with self.assertRaisesRegex(ValueError, "outside"):
            vectors.export_report(self.root, result["record_id"], self.root / "inside.json")

        eb.build_index(self.root)
        backup = self.folder / "backup.zip"
        eb.backup(self.root, backup)
        restored = self.folder / "restored"
        eb.restore(backup, restored)
        eb.build_index(restored)
        self.assertEqual(vectors.resolve(restored, result["record_id"]), report)
        self.assertTrue(eb.doctor(restored)["ok"])

    def test_tampered_command_is_refused_and_stale_source_requires_history(self):
        result = vectors.derive(self.root, self.source_id, 1)
        report = vectors.resolve(self.root, result["record_id"])
        forged = deepcopy(report)
        forged["paths"][0]["items"][0]["points"][0][0] += 1
        forged_id = eb.save_artifact(self.root, forged, "forged://vector/tamper", "pipeline-run",
                                     self.source_id, metadata={"role": vectors.ROLE})
        with self.assertRaisesRegex(ValueError, "replay"):
            vectors.resolve(self.root, forged_id)

        newer_file = self.folder / "newer.pdf"
        newer_file.write_bytes(self.pdf_path.read_bytes() + b"%rev")
        newer_id = kb.add(self.root, newer_file, "test://vector-primitives/source",
                          kind="datasheet", license="test-license")
        with self.assertRaisesRegex(ValueError, "Active vector primitive"):
            vectors.resolve(self.root, result["record_id"])
        self.assertEqual(vectors.resolve(self.root, result["record_id"], require_active=False), report)
        self.assertNotEqual(newer_id, self.source_id)


if __name__ == "__main__":
    unittest.main()
