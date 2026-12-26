"""Operation-local reuse must not weaken immutable or complete-cache checks."""
import copy
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
from verify_field_semantics import create_case


class VerificationScopeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "store"
        payload, self.document, self.source = create_case(self.root, self.base)
        self.structure = payload["structure_record_id"]
        path = self.base / "fields.json"
        path.write_bytes(eb.encode(payload))
        eb.import_assertions(self.root, path)
        eb.build_index(self.root)

    def tearDown(self):
        self.temp.cleanup()

    def test_structure_and_object_checked_once_then_rechecked_next_operation(self):
        path = eb.load_record(self.root, self.structure)[1]
        source_path = eb.load_record(self.root, self.source)[1]
        original_read, original_digest = eb.read_json, kb.file_digest
        with patch.object(eb, "read_json", wraps=original_read) as read, patch.object(kb, "file_digest", wraps=original_digest) as digest:
            eb.fields(self.root)
            structure_reads = sum(c.args[0] == path for c in read.call_args_list)
            self.assertEqual(structure_reads, 1)
            self.assertEqual(sum(c.args[0] == source_path for c in digest.call_args_list), 1)
            digest.reset_mock()
            eb.fields(self.root)
            self.assertEqual(sum(c.args[0] == source_path for c in digest.call_args_list), 1)
            read.reset_mock()
            eb.fields(self.root)
            self.assertEqual(sum(c.args[0] == path for c in read.call_args_list), 1)

    def test_evaluation_descendants_excluded_in_one_pass_per_filter(self):
        path = self.base / "label.txt"
        path.write_text("hidden", encoding="utf-8")
        label = kb.add(self.root, path, "test://label", kind="retrieval-qrels")
        child = kb.add(self.root, path, "test://child", derived_from=label)
        descendant = kb.add(self.root, path, "test://descendant", derived_from=child)
        path.write_text("visible", encoding="utf-8")
        ordinary = kb.add(self.root, path, "test://ordinary")
        records = eb.verified_records(self.root)
        for select in (eb.active_records, kb.latest_text_records):
            with self.subTest(select=select.__name__), patch.object(
                    kb, "evaluation_record_ids", wraps=kb.evaluation_record_ids) as exclude:
                ids = {r["record_id"] for r in select(records)}
                self.assertIn(ordinary, ids)
                self.assertTrue(ids.isdisjoint({label, child, descendant}))
                exclude.assert_called_once()

    def test_visibility_reused_only_until_next_revision(self):
        with eb.verification_scope(self.root):
            units = list(eb.authoritative_units(self.root)[0].values())
            self.assertGreater(len(units), 1)
            with patch.object(eb, "active_records", wraps=eb.active_records) as select:
                for unit in units:
                    eb.checked_cached_unit(self.root, unit)
                self.assertLessEqual(select.call_count, 1)
        old = next(u for u in units if u["record_id"] == self.structure)
        kb.add(self.root, self.base / "semantic-table.pdf", "test://new", supersedes=[self.source])
        with eb.verification_scope(self.root), self.assertRaisesRegex(ValueError, "excluded or inactive"):
            eb.checked_cached_unit(self.root, old)

    def test_exception_clears_scope_and_a_b_a_restores_ancestors(self):
        other = self.base / "other"
        kb.initialize(other)
        with self.assertRaisesRegex(RuntimeError, "stop"):
            with eb.verification_scope(self.root) as outer:
                with eb.verification_scope(other) as inner:
                    with eb.verification_scope(self.root / ".") as again:
                        self.assertIs(again, outer)
                    self.assertIs(eb._VERIFICATION.get(), inner)
                self.assertIs(eb._VERIFICATION.get(), outer)
                outer["cache"]["sentinel"] = 1
                raise RuntimeError("stop")
        self.assertIsNone(eb._VERIFICATION.get())
        self.assertEqual(outer["cache"], {})
        with eb.verification_scope(self.root) as fresh:
            self.assertIsNot(fresh, outer)

    def test_corruption_after_success_is_rechecked(self):
        eb.fields(self.root)
        path = eb.load_record(self.root, self.source)[1]
        path.write_bytes(b"corrupt synthetic source")
        with self.assertRaisesRegex(ValueError, "Object integrity"):
            eb.fields(self.root)

    def test_failed_validation_is_not_cached(self):
        record, path = eb.load_record(self.root, self.source)
        original = path.read_bytes()
        with eb.verification_scope(self.root) as scope:
            path.write_bytes(b"bad synthetic bytes")
            with self.assertRaises(ValueError):
                eb.load_record(self.root, self.source)
            self.assertNotIn(("object", record["sha256"]), scope["cache"])
            path.write_bytes(original)
            self.assertEqual(eb.load_record(self.root, self.source)[1], path)

    def tamper(self, change):
        with closing(sqlite3.connect(self.root / "index" / eb.INDEX)) as conn, conn:
            cid, raw = conn.execute("SELECT chunk_id,payload FROM units WHERE json_extract(payload,'$.kind')='field' LIMIT 1").fetchone()
            unit = eb.json.loads(raw)
            change(conn, cid, unit)
            # A forged cache may also rewrite its own identities.
            units = [eb.json.loads(r[0]) for r in conn.execute("SELECT payload FROM units ORDER BY chunk_id")]
            for key, value in {"units": len(units), "units_id": eb.identity([u["chunk_id"] for u in units]), "units_content_id": eb.identity(units)}.items():
                conn.execute("UPDATE metadata SET value=? WHERE key=?", (eb.json.dumps(value), key))

    def test_deleted_field_even_with_recomputed_metadata_rejected(self):
        self.tamper(lambda conn, cid, unit: conn.execute("DELETE FROM units WHERE chunk_id=?", (cid,)))
        for consumer in (eb.fields, eb.conflicts, lambda root: eb.search(root, "no match")):
            with self.assertRaisesRegex(ValueError, "complete authoritative"):
                consumer(self.root)

    def test_field_disguised_as_document_cannot_hide_before_filter(self):
        def change(conn, cid, unit):
            unit["kind"] = "document"
            core = {k: unit[k] for k in ("record_id", "source_record_id", "kind", "text", "locator")}
            unit["chunk_id"] = eb.identity(core)
            conn.execute("UPDATE units SET chunk_id=?,payload=? WHERE chunk_id=?", (unit["chunk_id"], eb.encode(unit).decode(), cid))
        self.tamper(change)
        with self.assertRaisesRegex(ValueError, "immutable assertions"):
            eb.fields(self.root, {"mpn": "never matches"})

    def test_filter_metadata_forgery_rejected(self):
        def change(conn, cid, unit):
            unit["metadata"]["mpn"] = "hidden"
            conn.execute("UPDATE units SET payload=? WHERE chunk_id=?", (eb.encode(unit).decode(), cid))
        self.tamper(change)
        with self.assertRaisesRegex(ValueError, "immutable assertions"):
            eb.conflicts(self.root, {"mpn": "other"})

    def test_sql_row_identity_rejected(self):
        self.tamper(lambda conn, cid, unit: conn.execute("UPDATE units SET chunk_id=? WHERE chunk_id=?", ("0" * 64, cid)))
        with self.assertRaisesRegex(ValueError, "row identity"):
            eb.fields(self.root)

    def test_public_return_values_do_not_alias_cached_authority(self):
        with eb.verification_scope(self.root):
            first = eb.fields(self.root)
            before = copy.deepcopy(first)
            first["results"][0]["field"]["value"] = "polluted"
            self.assertEqual(eb.fields(self.root), before)

    def test_authority_writes_rejected_inside_read_scope(self):
        with eb.verification_scope(self.root):
            with self.assertRaisesRegex(ValueError, "mutation inside verification"):
                eb.save_artifact(self.root, {}, "test://bad", "pipeline-run", self.source)
            with self.assertRaisesRegex(ValueError, "mutation inside verification"):
                eb.import_vectors(self.root, self.base / "unused")

    def test_configuration_bytes_frozen_only_within_operation(self):
        path = self.base / "configuration.json"
        path.write_bytes(b"original")
        with eb.verification_scope(self.root):
            self.assertEqual(eb.configuration_bytes(path), b"original")
            path.write_bytes(b"changed")
            self.assertEqual(eb.configuration_bytes(path), b"original")
            self.assertEqual(eb.configuration_digest(path), eb.hashlib.sha256(b"original").hexdigest())
        with eb.verification_scope(self.root):
            self.assertEqual(eb.configuration_bytes(path), b"changed")

    def test_actual_validator_reused_and_table_uses_frozen_schema(self):
        path = self.base / "schema.json"
        path.write_bytes(b'{"type":"object"}')
        with eb.verification_scope(self.root):
            validator = eb.configuration_validator(path)
            path.write_bytes(b'{"not":{}}')
            self.assertIs(eb.configuration_validator(path), validator)
            validator.validate({})
            eb.index_configuration()
            document, source = eb.load_structure(self.root, self.structure)
            record = eb.load_record(self.root, self.structure)[0]
            # A bypass via read_json would now consume a rejecting schema.
            original = eb.read_json
            def replaced(p):
                return {"not": {}} if Path(p).name == "table-evidence-v1.schema.json" else original(p)
            with patch.object(eb, "read_json", side_effect=replaced):
                self.assertTrue(list(eb.structure_units(self.root, record, source, document)))
        from jsonschema.exceptions import ValidationError
        with eb.verification_scope(self.root):
            with self.assertRaises(ValidationError):
                eb.configuration_validator(path).validate({})


if __name__ == "__main__":
    unittest.main()
