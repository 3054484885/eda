"""Conservative EPRJ3 manifest profile graph tests; no electrical semantics inferred."""
from pathlib import Path
import sys
import unittest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import eprj3_profile_graph as graph
import evidence_base as eb


class Eprj3ProfileGraphTests(unittest.TestCase):
    def observation(self, manifest):
        return {
            "schema_version": 1,
            "kind": "eprj3-manifest-observation",
            "assessment": "structural-observation-only",
            "source": {
                "snapshot_record_id": "a" * 64,
                "snapshot_object_sha256": "b" * 64,
                "inventory_sha256": "c" * 64,
                "manifest_path": "Demo.eprj3",
                "manifest_sha256": "d" * 64,
            },
            "manifest": manifest,
            "nodes": [{"pointer": "", "json_type": "object", "member_count": len(manifest)}],
            "semantic_relationships": "not-inferred",
        }

    def base_manifest(self):
        return {
            "format": "folder",
            "boards": [],
            "profile": {
                "boards": {"B1": {"uuid": "B1"}},
                "schematics": {"S1": {"uuid": "S1", "board": "B1", "source": ""}},
                "sheets": {"P1": {"uuid": "P1", "schematic_uuid": "S1"}},
                "pcbs": {"PCB1": {"uuid": "PCB1", "board": "B1", "source": ""}},
                "panels": {},
            },
        }

    def test_exact_uuid_candidates_preserve_dual_views_and_source_empty(self):
        result = graph.derive(self.observation(self.base_manifest()), "e" * 64)
        eb.configuration_validator(Path(__file__).resolve().parents[1] / "knowledge/schemas/eprj3-profile-identity-graph-v1.schema.json").validate(result)
        self.assertEqual(result["views"]["root_profile_boards_comparison"], "id-set-different")
        self.assertEqual([edge["state"] for edge in result["references"]], [
            "resolved-exact-id-candidate", "resolved-exact-id-candidate", "resolved-exact-id-candidate"
        ])
        source = result["views"]["profile_collections"]["schematics"]["entries"][0]["fields"]
        self.assertEqual(next(field for field in source if field["pointer"].endswith("/source"))["state"], "empty-string")
        self.assertEqual(result["electrical_semantics"], "not-inferred")

    def test_empty_missing_null_wrong_type_and_unresolved_references_stay_distinct(self):
        manifest = self.base_manifest()
        manifest["profile"]["schematics"] = {
            "S-empty": {"uuid": "S-empty", "board": ""},
            "S-missing": {"uuid": "S-missing"},
            "S-null": {"uuid": "S-null", "board": None},
            "S-wrong": {"uuid": "S-wrong", "board": 7},
            "S-unresolved": {"uuid": "S-unresolved", "board": "NO-SUCH-BOARD"},
        }
        result = graph.derive(self.observation(manifest), "e" * 64)
        states = {edge["state"] for edge in result["references"]}
        self.assertTrue({"reference-empty", "reference-missing", "reference-null", "reference-wrong-type", "target-id-unresolved"}.issubset(states))
        entries = result["views"]["profile_collections"]["schematics"]["entries"]
        wrong_type = next(entry for entry in entries if entry["map_key"] == "S-wrong")
        self.assertEqual(next(field for field in wrong_type["fields"] if field["pointer"].endswith("/board"))["state"], "wrong-type")

    def test_non_string_uuid_is_preserved_as_wrong_type(self):
        manifest = self.base_manifest()
        manifest["profile"]["boards"]["B-invalid"] = {"uuid": 7}
        result = graph.derive(self.observation(manifest), "e" * 64)
        entry = next(item for item in result["views"]["profile_collections"]["boards"]["entries"]
                     if item["map_key"] == "B-invalid")
        self.assertEqual(entry["uuid"]["state"], "wrong-type")
        eb.configuration_validator(Path(__file__).resolve().parents[1] / "knowledge/schemas/eprj3-profile-identity-graph-v1.schema.json").validate(result)

    def test_duplicate_target_ids_and_map_key_uuid_mismatch_are_not_resolved(self):
        manifest = self.base_manifest()
        manifest["profile"]["boards"] = {
            "not-B1": {"uuid": "B1"},
            "duplicate-a": {"uuid": "DUP"},
            "duplicate-b": {"uuid": "DUP"},
        }
        manifest["profile"]["schematics"] = {
            "S1": {"uuid": "S1", "board": "B1"},
            "S2": {"uuid": "S2", "board": "DUP"},
        }
        result = graph.derive(self.observation(manifest), "e" * 64)
        by_id = {edge["target_id"]: edge["state"] for edge in result["references"] if edge["source_collection"] == "schematics"}
        self.assertEqual(by_id["B1"], "target-key-uuid-mismatch")
        self.assertEqual(by_id["DUP"], "target-id-ambiguous")

    def test_profile_collection_wrong_type_and_unsupported_manifest_fail_closed(self):
        manifest = self.base_manifest()
        manifest["profile"]["pcbs"] = []
        result = graph.derive(self.observation(manifest), "e" * 64)
        self.assertEqual(result["views"]["profile_collections"]["pcbs"]["state"], "wrong-type")
        with self.assertRaisesRegex(ValueError, "Unsupported"):
            graph.derive(self.observation({"format": "other", "profile": {}}), "e" * 64)

    def test_missing_null_and_wrong_type_profile_parents_remain_distinct(self):
        schema = Path(__file__).resolve().parents[1] / "knowledge/schemas/eprj3-profile-identity-graph-v1.schema.json"
        for manifest, expected in [
            ({"format": "folder"}, "missing"),
            ({"format": "folder", "profile": None}, "null"),
            ({"format": "folder", "profile": []}, "wrong-type"),
        ]:
            result = graph.derive(self.observation(manifest), "e" * 64)
            eb.configuration_validator(schema).validate(result)
            self.assertEqual(result["views"]["profile_state"], expected)
            self.assertEqual(result["views"]["profile_collections"]["boards"]["state"], "parent-unavailable")


if __name__ == "__main__":
    unittest.main()
