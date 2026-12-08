"""Native PDF optional proposal boundaries, tamper rejection and recovery."""
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
import native_stat_candidates as candidates


def create_pdf_case(root, directory):
    import pymupdf as fitz
    path = directory / "native-table.pdf"
    with fitz.open() as pdf:
        page = pdf.new_page(width=600, height=400)
        xs, ys = [20, 230, 310, 390, 480, 570], [100, 130, 160, 190]
        for x in xs:
            page.draw_line((x, ys[0]), (x, ys[-1]))
        for y in ys:
            page.draw_line((xs[0], y), (xs[-1], y))
        rows = [["PARAMETER", "MIN", "TYP", "MAX", "UNIT"],
                ["Reference voltage", "1.2", "1.25", "1.3", "V"],
                ["Output current", "0", "", "1.5", "A"]]
        for index, row in enumerate(rows):
            for x, text in zip([25, 250, 330, 410, 500], row):
                page.insert_text((x, 120 + index * 30), text, fontsize=9)
        pdf.save(path)
    source_id = kb.add(root, path, "test://native-stat/synthetic", kind="datasheet",
                       metadata={"mpn": "SYNTHETIC", "revision": "A"})
    parsed = eb.parse_pdf(root, source_id, previews=False)
    return source_id, parsed["structure_record_id"]


class NativeProposalTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "knowledge"
        self.source, self.structure = create_pdf_case(self.root, self.base)

    def tearDown(self):
        self.temp.cleanup()

    def changed_structure(self, change):
        document = copy.deepcopy(eb.load_structure(self.root, self.structure)[0])
        change(document)
        return eb.save_artifact(self.root, document, "test://native-stat/changed/" + eb.identity(document),
                                "document-structure", self.source)

    def test_native_pdf_proposal_is_not_semantic_evidence_and_restore_reconstructs(self):
        eb.build_index(self.root)
        before = eb.evaluation_snapshot(self.root)["snapshot"]
        original = eb.load_record(self.root, self.structure)[0]
        result = candidates.propose(self.root, self.structure, self.base / "proposal.json")
        report = candidates.show(self.root, result["run_record_id"])["report"]
        self.assertGreater(report["counts"]["candidate_stat_cells"], 0)
        self.assertGreater(report["counts"]["unknown_stat_cells"], 0)  # blank TYP
        self.assertEqual(result["semantic_fields_created"], 0)
        self.assertEqual(eb.load_record(self.root, self.structure)[0], original)
        self.assertEqual(eb.evaluation_snapshot(self.root)["snapshot"], before)
        eb.build_index(self.root)
        self.assertTrue(eb.doctor(self.root)["ok"])
        self.assertEqual(eb.fields(self.root)["results"], [])
        archive = self.base / "backup.zip"
        eb.backup(self.root, archive)
        restored = self.base / "restored"
        eb.restore(archive, restored)
        self.assertEqual(candidates.show(restored, result["run_record_id"])["report"], report)
        eb.build_index(restored)
        self.assertTrue(eb.doctor(restored)["ok"])

    def test_rehashed_candidate_tampering_is_reconstructed_not_trusted(self):
        report = candidates.build_report(self.root, self.structure)
        cell = next(c for t in report["tables"] for row in t["geometry"]["rows"]
                    for c in row["columns"].values() if c["state"] == "candidate")
        cell["lexical_value"] = "999"
        record_id = eb.save_artifact(self.root, report, "test://native-stat/tampered", "pipeline-run", self.structure)
        with self.assertRaisesRegex(ValueError, "lexical value|reconstruction mismatch"):
            candidates.show(self.root, record_id)

    def test_wrong_parent_rejected_even_with_valid_report(self):
        report = candidates.build_report(self.root, self.structure)
        record_id = eb.save_artifact(self.root, report, "test://native-stat/wrong-parent", "pipeline-run", self.source)
        with self.assertRaisesRegex(ValueError, "parent mismatch"):
            candidates.show(self.root, record_id)

    def test_rearchived_report_cannot_upgrade_unknown_license(self):
        report = candidates.build_report(self.root, self.structure)
        path = self.base / "forged-license.json"
        path.write_bytes(eb.encode(report))
        record_id = kb.add(self.root, path, "test://native-stat/forged-license", kind="pipeline-run",
                           derived_from=self.structure, license="CC0-1.0")
        with self.assertRaisesRegex(ValueError, "license inheritance mismatch"):
            candidates.show(self.root, record_id)

    def test_structure_cannot_upgrade_source_license(self):
        document, _ = eb.load_structure(self.root, self.structure)
        path = self.base / "structure-license.json"
        path.write_bytes(eb.encode(document))
        structure_id = kb.add(self.root, path, "test://native-stat/structure-license", kind="document-structure",
                              derived_from=self.source, license="CC0-1.0")
        with self.assertRaisesRegex(ValueError, "license inheritance mismatch"):
            candidates.build_report(self.root, structure_id)

    def test_old_source_default_rejects_and_explicit_history_is_retained(self):
        result = candidates.propose(self.root, self.structure, self.base / "proposal.json")
        record, path = eb.load_record(self.root, self.source)
        kb.add(self.root, path, record["source_uri"], kind=record["kind"],
               metadata={"mpn": "SYNTHETIC", "revision": "B"}, supersedes=[self.source])
        with self.assertRaisesRegex(ValueError, "no longer active"):
            candidates.show(self.root, result["run_record_id"])
        self.assertTrue(candidates.show(self.root, result["run_record_id"], True)["historical"])
        with self.assertRaisesRegex(ValueError, "no longer active"):
            candidates.build_report(self.root, self.structure)

    def test_duplicate_and_nonfinite_json_are_rejected(self):
        for data in ('{"schema_version":1,"schema_version":1}', '{"value":NaN}', '{"value":Infinity}'):
            with self.assertRaises(ValueError):
                candidates.strict_json(data)

    def test_counts_cannot_claim_more_candidates_than_payload(self):
        report = candidates.build_report(self.root, self.structure)
        report["counts"]["candidate_stat_cells"] += 1
        with self.assertRaisesRegex(ValueError, "counts disagree"):
            candidates.validate_report(report)

    def test_new_output_only_and_no_store_destination_before_mutation(self):
        existing = self.base / "existing.json"
        existing.write_text("preserve", encoding="utf-8")
        before = len(kb.read_records(self.root))
        for target in (existing, self.root / "proposal.json"):
            with self.assertRaisesRegex(ValueError, "new file outside"):
                candidates.propose(self.root, self.structure, target)
        self.assertEqual(len(kb.read_records(self.root)), before)
        self.assertEqual(existing.read_text(encoding="utf-8"), "preserve")

    def test_incompatible_implementation_rejected_instead_of_claiming_replay(self):
        result = candidates.propose(self.root, self.structure, self.base / "proposal.json")
        actual = candidates.implementation()
        with patch.object(candidates, "implementation", return_value={**actual, "provider": "0" * 64}):
            with self.assertRaisesRegex(ValueError, "reconstruction mismatch"):
                candidates.show(self.root, result["run_record_id"])

    def test_dimension_rotation_coordinates_and_page_coverage_mismatch_fail(self):
        for change in (
            lambda d: d["pages"][0].update(width=700),
            lambda d: d["pages"][0].update(original_rotation=90),
            lambda d: d.update(coordinates="unknown"),
            lambda d: d["pages"][0]["tables"][0].update(bbox=[0, 0, 999, 999]),
        ):
            with self.subTest(change=change):
                sid = self.changed_structure(change)
                with self.assertRaises(ValueError):
                    candidates.build_report(self.root, sid)

    def test_pdf_structure_and_word_budgets_fail_closed(self):
        for name, value in (("MAX_PDF_BYTES", 2), ("MAX_STRUCTURE_BYTES", 2),
                            ("MAX_WORDS_PER_PAGE", 1), ("MAX_TABLES", 0)):
            with self.subTest(name=name), patch.object(candidates, name, value):
                with self.assertRaisesRegex(ValueError, "budget"):
                    candidates.build_report(self.root, self.structure)

    def test_cli_success_and_failure_are_json(self):
        script = Path(candidates.__file__)
        for rid, success in ((self.structure, True), ("0" * 64, False)):
            run = subprocess.run([sys.executable, str(script), "--root", str(self.root), "propose", rid,
                                  "--output", str(self.base / (rid + ".json"))], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0 if success else 1, run.stderr)
            self.assertEqual(json.loads(run.stdout)["ok"], success)


if __name__ == "__main__":
    unittest.main()
