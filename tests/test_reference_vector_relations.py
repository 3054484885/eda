from copy import deepcopy
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
import reference_vector_primitives as vectors
import reference_vector_relations as relations


def line_path(index, points, path_type="s"):
    return {
        "id": f"p{index}", "source_index": index, "type": path_type,
        "bbox": [min(points[0][0], points[1][0]), min(points[0][1], points[1][1]),
                 max(points[0][0], points[1][0]), max(points[0][1], points[1][1])],
        "items": [{"command": "line", "points": points, "rect": None,
                   "orientation": None, "quad": None}],
        "style": {"stroke_color": [0, 0, 0], "fill_color": None,
                  "stroke_opacity": 1, "fill_opacity": None, "width": 0.5,
                  "line_cap": [0, 0, 0], "line_join": 0, "dashes": None,
                  "close_path": False, "even_odd": None},
        "hierarchy": {"level": 0, "layer": None, "scissor_bbox": None,
                      "isolated": None, "knockout": None, "blend_mode": None,
                      "group_opacity": None},
        "command_sequence": index,
    }


def vector_report(paths):
    return {
        "schema_version": 1, "kind": vectors.ROLE, "algorithm": vectors.ALGORITHM,
        "source": {"record_id": "a" * 64, "sha256": "b" * 64, "byte_length": 10,
                   "source_uri": "test://source", "license": "test-license", "status": "candidate"},
        "page": 1, "page_count": 1, "page_bbox": [0, 0, 100, 100],
        "coordinates": "PDF points; unrotated page; top-left origin; physical page is 1-based",
        "producer": {"pymupdf_version": "test", "extended_drawings": True},
        "paths": paths,
    }


class VectorRelationGeometryTests(unittest.TestCase):
    def relation(self, first, second):
        report = vector_report([line_path(0, first), line_path(1, second)])
        return relations.propose(report)["relations"]

    def test_crossing_endpoint_touches_and_overlap_categories(self):
        self.assertEqual(self.relation([[0, 0], [4, 4]], [[0, 4], [4, 0]])[0]["geometry_kind"],
                         "interior-interior-crossing")
        self.assertEqual(self.relation([[0, 0], [2, 0]], [[2, 0], [2, 2]])[0]["geometry_kind"],
                         "endpoint-endpoint-intersection")
        self.assertEqual(self.relation([[2, 0], [2, 2]], [[0, 0], [4, 0]])[0]["geometry_kind"],
                         "endpoint-interior-intersection")
        self.assertEqual(self.relation([[0, 0], [3, 0]], [[2, 0], [5, 0]])[0]["geometry_kind"],
                         "collinear-overlap")
        self.assertEqual(self.relation([[0, 0], [2, 0]], [[2, 0], [5, 0]])[0]["geometry_kind"],
                         "collinear-endpoint-touch")
        self.assertEqual(self.relation([[0, 0], [2, 0]], [[2, 0], [3, 0]])[0]["point_exact"],
                         [["2", "1"], ["0", "1"]])

    def test_parallel_disjoint_and_degenerate_point_cases(self):
        self.assertEqual(self.relation([[0, 0], [4, 0]], [[0, 1], [4, 1]]), [])
        self.assertEqual(self.relation([[1, 1], [1, 1]], [[0, 1], [2, 1]])[0]["geometry_kind"],
                         "degenerate-point-on-segment")
        self.assertEqual(self.relation([[1, 1], [1, 1]], [[1, 1], [1, 1]])[0]["geometry_kind"],
                         "coincident-degenerate-points")

    def test_nonterminating_rational_intersection_keeps_exact_fraction(self):
        found = self.relation([[0, 0], [1, 1]], [[0, 1], [1, -1]])[0]
        self.assertEqual(found["point_exact"], [["1", "3"], ["1", "3"]])
        self.assertEqual(found["point_pdf"], [1 / 3, 1 / 3])
        decimal = self.relation([[0.1, 0.1], [0.3, 0.3]],
                                [[0.1, 0.3], [0.3, 0.1]])[0]
        self.assertEqual(decimal["point_exact"], [["1", "5"], ["1", "5"]])

    def test_report_is_deterministic_and_states_never_upgrade(self):
        report = vector_report([
            line_path(2, [[0, 0], [4, 4]]),
            line_path(0, [[0, 4], [4, 0]]),
            line_path(1, [[10, 10], [20, 10]], "f"),
        ])
        first = relations.propose(report)
        second = relations.propose(report)
        self.assertEqual(first, second)
        self.assertEqual(first["counts"]["excluded_by_path_type"], 1)
        self.assertEqual(first["states"]["electrical_connection"], "unknown")
        self.assertEqual(first["states"]["topology"], "not-extracted")
        self.assertEqual(first["states"]["design_use"], "not-authorized")
        self.assertEqual(first["relations"][0]["junction_marker_state"], "not-assessed")

    def test_sweep_and_output_budgets_fail_closed(self):
        report = vector_report([
            line_path(0, [[0, 0], [100, 0]]),
            line_path(1, [[0, 2], [100, 2]]),
            line_path(2, [[0, 4], [100, 4]]),
        ])
        with patch.object(relations, "MAX_SWEEP_COMPARISONS", 1):
            with self.assertRaisesRegex(ValueError, "sweep comparison budget"):
                relations.propose(report)
        with patch.object(relations, "MAX_RELATIONS", 0):
            crossing = vector_report([line_path(0, [[0, 0], [2, 2]]),
                                      line_path(1, [[0, 2], [2, 0]])])
            with self.assertRaisesRegex(ValueError, "output budget"):
                relations.propose(crossing)
        with patch.object(relations, "MAX_BROADPHASE_PAIRS", 0):
            with self.assertRaisesRegex(ValueError, "broadphase budget"):
                relations.propose(crossing)
        with patch.object(relations, "MAX_LINE_SEGMENTS", 0):
            with self.assertRaisesRegex(ValueError, "Line primitive budget"):
                relations.propose(report)

    def test_invalid_coordinate_and_forged_authority_are_rejected(self):
        bad = vector_report([line_path(0, [[float("nan"), 0], [1, 1]])])
        with self.assertRaisesRegex(ValueError, "Finite coordinate"):
            relations.propose(bad)
        oversized_integer = vector_report([line_path(0, [[10**1000, 0], [1, 1]])])
        with self.assertRaisesRegex(ValueError, "Finite coordinate"):
            relations.propose(oversized_integer)
        good = relations.propose(vector_report([line_path(0, [[0, 0], [2, 2]]),
                                               line_path(1, [[0, 2], [2, 0]])]))
        good["vector_record_id"] = "c" * 64
        parent = vector_report([line_path(0, [[0, 0], [2, 2]]),
                                line_path(1, [[0, 2], [2, 0]])])
        relations._validate(good, parent)
        forged = deepcopy(good)
        forged["states"]["electrical_connection"] = "connected"
        with self.assertRaises(relations.ValidationError):
            relations._validate(forged, vector_report([line_path(0, [[0, 0], [2, 2]]),
                                                       line_path(1, [[0, 2], [2, 0]])]))


@unittest.skipUnless(sys.platform == "win32", "Evidence artifact checks require D-drive paths")
class VectorRelationEvidenceTests(unittest.TestCase):
    def setUp(self):
        import pymupdf

        runtime = relations.ROOT / ".runtime"
        runtime.mkdir(exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=runtime)
        self.addCleanup(self.temporary.cleanup)
        self.folder = Path(self.temporary.name)
        self.root = self.folder / "store"
        self.pdf_path = self.folder / "relations-fixture.pdf"
        with pymupdf.open() as document:
            page = document.new_page(width=100, height=100)
            page.draw_line((10, 10), (40, 40), color=(0, 0, 0), width=0.5)
            page.draw_line((10, 40), (40, 10), color=(0, 0, 0), width=0.5)
            document.save(self.pdf_path)
        self.source_id = kb.add(self.root, self.pdf_path, "test://vector-relations/source",
                                kind="datasheet", license="test-license")
        self.vector_id = vectors.derive(self.root, self.source_id, 1)["record_id"]

    def test_derive_resolve_parent_license_restore_and_doctor(self):
        result = relations.derive(self.root, self.vector_id)
        report = relations.resolve(self.root, result["record_id"])
        self.assertEqual(report["vector_record_id"], self.vector_id)
        self.assertEqual(report["source"]["record_id"], self.source_id)
        self.assertEqual(result["license"], "test-license")
        self.assertGreater(report["counts"]["relations"], 0)
        eb.build_index(self.root)
        self.assertTrue(eb.doctor(self.root)["ok"], str(eb.doctor(self.root)))

        backup = self.folder / "backup.zip"
        eb.backup(self.root, backup)
        restored = self.folder / "restored"
        eb.restore(backup, restored)
        eb.build_index(restored)
        self.assertEqual(relations.resolve(restored, result["record_id"]), report)
        self.assertTrue(eb.doctor(restored)["ok"])

    def test_tamper_and_stale_parent_are_refused_unless_history_requested(self):
        result = relations.derive(self.root, self.vector_id)
        original = relations.resolve(self.root, result["record_id"])
        forged = deepcopy(original)
        forged["relations"][0]["electrical_connection"] = "connected"
        forged_id = eb.save_artifact(self.root, forged, "forged://vector-relations/state",
                                     "pipeline-run", self.vector_id,
                                     metadata={"role": relations.ROLE})
        with self.assertRaises(Exception):
            relations.resolve(self.root, forged_id)

        newer_file = self.folder / "newer.pdf"
        newer_file.write_bytes(self.pdf_path.read_bytes() + b"%revision")
        kb.add(self.root, newer_file, "test://vector-relations/source",
               kind="datasheet", license="test-license")
        with self.assertRaisesRegex(ValueError, "Active vector relation"):
            relations.resolve(self.root, result["record_id"])
        self.assertEqual(relations.resolve(self.root, result["record_id"], require_active=False), original)


if __name__ == "__main__":
    unittest.main()
