"""Receiver boundaries and existing index/restore consumers, synthetic evidence."""
import copy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
import model_field_candidates as mf
import structure_chunks as sc
from verify_field_semantics import create_case


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)
        self.root = self.base / "store"
        payload, self.doc, self.source = create_case(self.root, self.base)
        self.sid = payload["structure_record_id"]
        self.task = {"kind": "model-field-task", "schema_version": 1,
                     "structure_record_id": self.sid, "source_sha256": payload["source_sha256"],
                     "fields": [self.spec("supply", "supply_voltage_maximum", "decimal", "V"),
                                self.spec("missing", "efficiency_typical", "decimal", "%")]}
        table = self.doc["pages"][0]["tables"][0]
        self.response = {"kind": "model-field-response", "schema_version": 1,
                         "task_sha256": eb.identity(self.task), "fields": [
                             self.known("supply", table, "3.6"),
                             {"id": "missing", "state": "unknown", "value": None,
                              "evidence": None, "reason": "Not extracted"}]}

    def tearDown(self):
        self.tmp.cleanup()

    @staticmethod
    def spec(key, name, kind, unit, category="recommended", pin=None):
        return {"id": key, "field": name, "category": category, "value_kind": kind, "unit": unit, "pin": pin}

    @staticmethod
    def known(key, block, value):
        text = sc.block_text(block)
        start = text.index(value)
        return {"id": key, "state": "known", "value": value, "reason": "Literal candidate",
                "evidence": {"page": 1, "block_id": block["id"], "start": 0, "end": len(text),
                             "value_start": start, "value_end": start + len(value)}}

    def reject(self, task=None, response=None):
        before = {p.relative_to(self.root): p.read_bytes() for folder in ("objects", "records")
                  for p in (self.root / folder).rglob("*") if p.is_file()}
        with self.assertRaises(Exception):
            mf.receive(self.root, task or self.task, response or self.response)
        after = {p.relative_to(self.root): p.read_bytes() for folder in ("objects", "records")
                 for p in (self.root / folder).rglob("*") if p.is_file()}
        self.assertEqual(before, after, "Invalid candidates changed authority")

    def test_import_index_resolve_backup_restore_and_idempotent_receipt(self):
        result = mf.receive(self.root, self.task, self.response)
        repeated = mf.receive(self.root, self.task, self.response)
        self.assertEqual(result, repeated)
        record, path = eb.load_record(self.root, result["record_id"])
        self.assertEqual(record["derived_from"], self.sid)
        self.assertEqual(record["metadata"]["dependency_record_ids"], [result["run_record_id"]])
        payload = eb.read_json(path)
        self.assertEqual(payload["fields"][0]["assessment"], "extracted")
        self.assertEqual(payload["fields"][0]["value"], "3.6")
        self.assertIsNone(payload["fields"][0]["semantic_binding"])
        self.assertEqual([c["semantic_check"]["state"] for c in result["semantic_checks"]], ["requires-review", "unknown"])
        eb.build_index(self.root)
        rows = eb.fields(self.root, {"field": "supply_voltage_maximum"})["results"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(eb.resolve(self.root, rows[0]["chunk_id"])["evidence"]["field"]["value"], "3.6")
        units = eb.evaluation_snapshot(self.root)["units"]
        self.assertFalse(any(u["record_id"] == result["run_record_id"] for u in units))
        self.assertEqual(eb.fields(self.root, {"field": "efficiency_typical"})["results"][0]["field"]["value_state"], "unknown")
        self.assertTrue(eb.doctor(self.root)["ok"])
        backup = self.base / "backup.zip"
        eb.backup(self.root, backup)
        target = self.base / "restored"
        eb.restore(backup, target)
        self.assertEqual(mf.prepare(target, self.task, self.response)[0], payload)
        eb.build_index(target)
        self.assertTrue(eb.doctor(target)["ok"])

    def test_response_coverage_duplicate_and_task_identity(self):
        for change in (lambda r: r["fields"].pop(),
                       lambda r: r["fields"].append(copy.deepcopy(r["fields"][0])),
                       lambda r: r.update(task_sha256="0" * 64),
                       lambda r: r["fields"][0].update(id="unrequested")):
            response = copy.deepcopy(self.response); change(response)
            self.reject(response=response)

    def test_unknown_cannot_carry_values_or_evidence_or_nc(self):
        for change in ({"value": "0"}, {"evidence": self.response["fields"][0]["evidence"]},
                       {"state": "nc"}, {"reason": " "}):
            response = copy.deepcopy(self.response)
            response["fields"][1].update(change)
            self.reject(response=response)

    def test_known_requires_string_value_and_valid_positions(self):
        for change in ({"value": 3.6}, {"value": True}, {"value": "NaN"}, {"value": None}, {"evidence": None}):
            response = copy.deepcopy(self.response); response["fields"][0].update(change)
            self.reject(response=response)
        for key, value in (("page", True), ("page", 1.0), ("page", 999), ("start", -1),
                           ("end", 99999), ("value_start", False), ("value_end", 0), ("block_id", "missing")):
            response = copy.deepcopy(self.response); response["fields"][0]["evidence"][key] = value
            self.reject(response=response)

    def test_source_hash_duplicate_task_descriptor_and_unsupported_units(self):
        for change in (lambda t: t.update(source_sha256="0" * 64),
                       lambda t: t["fields"].append(copy.deepcopy(t["fields"][0])),
                       lambda t: t["fields"][1].update(field="supply_voltage_maximum"),
                       lambda t: t["fields"][0].update(unit="kV"),
                       lambda t: t["fields"][0].update(pin="1")):
            task = copy.deepcopy(self.task); change(task)
            response = copy.deepcopy(self.response); response["task_sha256"] = eb.identity(task)
            self.reject(task, response)

    def replace_block(self, text, value, kind="decimal", unit="V"):
        doc = copy.deepcopy(self.doc)
        block = doc["pages"][0]["blocks"][0]
        block["text"] = text
        sid = eb.save_artifact(self.root, doc, "test://positions/" + eb.identity(doc), "document-structure", self.source)
        task = copy.deepcopy(self.task); task["structure_record_id"] = sid
        task["fields"] = [self.spec("supply", "supply_voltage_maximum", kind, unit)]
        response = {"kind": "model-field-response", "schema_version": 1, "task_sha256": eb.identity(task),
                    "fields": [self.known("supply", block, value)]}
        return task, response

    def test_numeric_substrings_sign_decimal_exponent_and_units_are_not_forged(self):
        for text, value in (("ESD -500 V", "500"), ("Voltage 34 V", "4"), ("Voltage 3.6 V", "3"),
                            ("Voltage 1e4 V", "4"), ("Voltage +4 V", "4"),
                            ("Voltage 4 mV", "4"), ("Voltage 4V", "4"),
                            ("ESD −500 V", "500"), ("Voltage 1,000 V", "1"),
                            ("Voltage 1,000 V", "000"), ("Voltage 1\u202f000 V", "1"),
                            ("Voltage 1\u202f000 V", "000"), ("Voltage 1/2 V", "1"),
                            ("Voltage 1/2 V", "2"), ("Voltage − 500 V", "500"),
                            ("Voltage 1 / 2 V", "1"), ("Voltage 1 / 2 V", "2"),
                            ("Voltage ±5 V", "5"), ("Voltage 4–6 V", "4"),
                            ("Voltage 4 – 6 V", "6"), ("Voltage ١ V", "١")):
            self.reject(*self.replace_block(text, value))
        task, response = self.replace_block("Voltage +4 V", "+4")
        self.assertEqual(mf.receive(self.root, task, response)["assessment"], "extracted")
        task, response = self.replace_block("Voltage -1.25e-3 V", "-1.25e-3")
        self.assertEqual(mf.receive(self.root, task, response)["assessment"], "extracted")

    def test_unicode_codepoints_not_utf16_offsets_and_exact_quote(self):
        task, response = self.replace_block("电源😀\n3.6 V", "3.6")
        payload, _ = mf.prepare(self.root, task, response)
        self.assertEqual(payload["fields"][0]["evidence"]["quote"], "电源😀\n3.6 V")
        response["fields"][0]["evidence"]["value_start"] += 1
        response["fields"][0]["evidence"]["value_end"] += 1
        self.reject(task, response)

    def test_text_literal_pin_identity_and_partial_tokens(self):
        task, response = self.replace_block("pin 1 VDD", "VDD", "text", "")
        task["fields"][0].update(field="pin_name", category="pin", pin="1")
        response["task_sha256"] = eb.identity(task)
        payload, _ = mf.prepare(self.root, task, response)
        self.assertEqual(payload["fields"][0]["entity"]["pin"], "1")
        self.assertEqual(payload["fields"][0]["value"], "VDD")
        self.reject(*self.replace_block("pin AVDD", "VDD", "text", ""))

    def test_stale_structure_and_source_revision_reject_before_any_record_write(self):
        kb.add(self.root, eb.load_record(self.root, self.source)[1], "test://new-revision", kind="datasheet", supersedes=[self.source])
        self.reject()

    def test_structure_revision_alone_invalidates_receipt(self):
        doc = copy.deepcopy(self.doc)
        doc["warnings"].append("Synthetic revised extraction")
        record = eb.load_record(self.root, self.sid)[0]
        eb.save_artifact(self.root, doc, record["source_uri"], "document-structure", self.source)
        self.reject()

    def test_matching_literal_wrong_category_remains_unreviewed(self):
        task = copy.deepcopy(self.task)
        task["fields"][0]["category"] = "absolute-maximum"
        response = copy.deepcopy(self.response); response["task_sha256"] = eb.identity(task)
        result = mf.receive(self.root, task, response)
        field = eb.read_json(eb.load_record(self.root, result["record_id"])[1])["fields"][0]
        self.assertEqual(field["category"], "absolute-maximum")
        self.assertEqual(field["assessment"], "extracted")
        self.assertEqual(result["semantic_checks"][0]["semantic_check"]["state"], "requires-review")

    def test_interrupted_second_write_leaves_only_inert_run_and_retry_recovers(self):
        add = kb._add
        def fail_assertions(*args, **kwargs):
            if kwargs.get("kind") == "field-assertions":
                raise OSError("Synthetic interrupted assertion write")
            return add(*args, **kwargs)
        with patch.object(kb, "_add", side_effect=fail_assertions):
            with self.assertRaises(OSError): mf.receive(self.root, self.task, self.response)
        eb.build_index(self.root)
        self.assertEqual(eb.fields(self.root, {"field": "supply_voltage_maximum"})["results"], [])
        result = mf.receive(self.root, self.task, self.response)
        eb.build_index(self.root)
        self.assertEqual(len(eb.fields(self.root, {"field": "supply_voltage_maximum"})["results"]), 1)
        self.assertTrue(eb.doctor(self.root)["ok"])
        self.assertEqual(mf.receive(self.root, self.task, self.response), result)

    def test_authority_mutation_inside_verification_scope_is_rejected(self):
        with eb.verification_scope(self.root):
            self.reject()

    def test_task_and_response_archived_exactly_and_not_mutated_by_receiver(self):
        task, response = copy.deepcopy(self.task), copy.deepcopy(self.response)
        result = mf.receive(self.root, task, response)
        run = eb.read_json(eb.load_record(self.root, result["run_record_id"])[1])
        self.assertEqual(run["task"], task)
        self.assertEqual(run["response"], response)
        self.assertEqual(task, self.task); self.assertEqual(response, self.response)
        self.assertEqual(run["report"]["response_sha256"], eb.identity(response))

    def test_strict_json_rejects_duplicate_keys_trailers_nonfinite_and_oversize(self):
        path = self.base / "bad.json"
        for data in (b'{"a":1,"a":2}', b'{}[end of text]', b'{"a":NaN}', b'{"a":1e999}', b'\xff', b' ' * (mf.MAX_BYTES + 1)):
            path.write_bytes(data)
            with self.assertRaises(ValueError): mf.read_input(path)

    def test_cli_actual_import_and_failure_preserves_store(self):
        task, response = self.base / "task.json", self.base / "response.json"
        task.write_bytes(eb.encode(self.task)); response.write_bytes(eb.encode(self.response))
        command = [sys.executable, str(Path(mf.__file__)), "--root", str(self.root), "--task", str(task), "--response", str(response)]
        result = subprocess.run(command, capture_output=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(kb.read_json_from_bytes(result.stdout.encode())["ok"])
        before = len(kb.read_records(self.root))
        response.write_bytes(b'{}[end of text]')
        result = subprocess.run(command, capture_output=True, encoding="utf-8")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(len(kb.read_records(self.root)), before)


if __name__ == "__main__":
    unittest.main()
