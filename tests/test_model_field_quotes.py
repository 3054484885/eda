"""Quote adapter must feed existing receiver, retaining its rejection boundaries."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
import model_field_candidates as mf
import model_field_quotes as mq
import structure_chunks as sc
from verify_field_semantics import create_case


class QuoteTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)
        self.root = self.base / "store"
        payload, self.doc, self.source = create_case(self.root, self.base)
        self.task = dict(kind="model-field-task", schema_version=1,
                         structure_record_id=payload["structure_record_id"], source_sha256=payload["source_sha256"], fields=[
                             dict(id="max", field="supply_voltage_maximum", category="recommended", value_kind="decimal", unit="V", pin=None)])
        table = self.doc["pages"][0]["tables"][0]
        self.response = dict(kind="model-field-quotes", schema_version=1, task_sha256=eb.identity(self.task), fields=[
            dict(id="max", state="known", value="3.6", reason="Unverified candidate", evidence=dict(
                page=1, block_id=table["id"], quote=sc.rows_text([table["rows"][1]])))])

    def tearDown(self):
        self.tmp.cleanup()

    def reject(self, response, task=None):
        before = sorted((p.relative_to(self.root).as_posix(), kb.file_digest(p)) for folder in ("objects", "records")
                        for p in (self.root / folder).rglob("*") if p.is_file())
        with self.assertRaises(Exception): mf.receive(self.root, task or self.task, response)
        after = sorted((p.relative_to(self.root).as_posix(), kb.file_digest(p)) for folder in ("objects", "records")
                       for p in (self.root / folder).rglob("*") if p.is_file())
        self.assertEqual(before, after)

    def changed_block(self, text, value, quote):
        doc = copy.deepcopy(self.doc); block = doc["pages"][0]["blocks"][0]; block["text"] = text
        sid = eb.save_artifact(self.root, doc, "test://quotes/" + eb.identity(doc), "document-structure", self.source)
        task = copy.deepcopy(self.task); task["structure_record_id"] = sid
        response = copy.deepcopy(self.response); response["task_sha256"] = eb.identity(task)
        response["fields"][0].update(value=value, evidence=dict(page=1, block_id=block["id"], quote=quote))
        return task, response

    def test_quote_receiver_real_index_restore_keeps_original_and_locator(self):
        normalized, locator = mq.locate(self.root, self.task, self.response)
        expected, _ = mf.prepare(self.root, self.task, normalized)
        received = mf.receive(self.root, self.task, self.response)
        payload = eb.read_json(eb.load_record(self.root, received["record_id"])[1])
        self.assertEqual(payload["fields"], expected["fields"])
        self.assertNotEqual(payload["set_id"], expected["set_id"])
        run = eb.read_json(eb.load_record(self.root, received["run_record_id"])[1])
        self.assertEqual(run["response"], self.response)
        self.assertEqual(run["report"]["quote_locator"], locator)
        self.assertEqual(run["report"]["response_sha256"], eb.identity(self.response))
        self.assertEqual(received["semantic_checks"][0]["semantic_check"]["state"], "requires-review")
        eb.build_index(self.root)
        rows = eb.fields(self.root, {"field": "supply_voltage_maximum"})["results"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(eb.resolve(self.root, rows[0]["chunk_id"])["evidence"]["field"]["value"], "3.6")
        archive = self.base / "backup.zip"; target = self.base / "restored"
        eb.backup(self.root, archive); eb.restore(archive, target)
        self.assertEqual(mf.prepare(self.root, self.task, self.response), mf.prepare(target, self.task, self.response))
        eb.build_index(target); self.assertTrue(eb.doctor(target)["ok"])

    def test_ambiguous_quote_and_repeated_value_reject_without_guessing(self):
        for text, value, quote in (("3.6 V\n3.6 V", "3.6", "3.6 V"),
                                  ("Voltage 3.6 V and limit 3.6 V", "3.6", "Voltage 3.6 V and limit 3.6 V")):
            task, response = self.changed_block(text, value, quote)
            self.reject(response, task)
        with self.assertRaises(ValueError): mq.unique_start("aaa", "aa")

    def test_shorter_unique_context_resolves_repeated_value_elsewhere(self):
        task, response = self.changed_block("Min 3.6 V\nMax 3.6 V", "3.6", "Max 3.6 V")
        payload, _ = mf.prepare(self.root, task, response)
        self.assertEqual(payload["fields"][0]["evidence"]["quote"], "Max 3.6 V")

    def test_whitespace_newlines_case_and_source_words_are_never_repaired(self):
        for quote in ("Supply voltage | 0 | 3.6 | mV", "Supply voltage|0|3.6|V", "supply voltage | 0 | 3.6 | V"):
            response = copy.deepcopy(self.response); response["fields"][0]["evidence"]["quote"] = quote
            self.reject(response)
        task, response = self.changed_block("Voltage\n3.6 V", "3.6", "Voltage 3.6 V")
        self.reject(response, task)

    def test_quote_does_not_bypass_partial_signed_number_checks(self):
        for text, value in (("Voltage −500 V", "500"), ("Voltage 34 V", "4"),
                            ("Voltage 1,000 V", "000"), ("Voltage 1/2 V", "2"), ("Voltage ±5 V", "5")):
            task, response = self.changed_block(text, value, text)
            self.reject(response, task)

    def test_unknown_and_duplicates_still_follow_main_task_contract(self):
        response = copy.deepcopy(self.response)
        response["fields"][0].update(state="unknown", value=None, evidence=None)
        payload, _ = mf.prepare(self.root, self.task, response)
        self.assertEqual(payload["fields"][0]["value_state"], "unknown")
        for change in (lambda r: r["fields"][0].update(value="unknown"),
                       lambda r: r["fields"].append(copy.deepcopy(r["fields"][0])),
                       lambda r: r.update(task_sha256="0"*64)):
            wrong = copy.deepcopy(response); change(wrong); self.reject(wrong)

    def test_unicode_exact_offsets_and_pin_text_use_shared_consumer(self):
        task, response = self.changed_block("电源😀\n3.6 V", "3.6", "3.6 V")
        normalized, _ = mq.locate(self.root, task, response)
        self.assertEqual(normalized["fields"][0]["evidence"]["value_start"], 4)
        self.assertEqual(mf.prepare(self.root, task, response)[0]["fields"][0]["value"], "3.6")
        task, response = self.changed_block("Pin 1 VDD", "VDD", "Pin 1 VDD")
        task["fields"][0].update(field="pin_name", category="pin", value_kind="text", unit="", pin="1")
        response["task_sha256"] = eb.identity(task)
        self.assertEqual(mf.prepare(self.root, task, response)[0]["fields"][0]["entity"]["pin"], "1")

    def test_wrong_page_boolean_missing_block_and_value_absence(self):
        for changes in (dict(page=True), dict(page=1.0), dict(page=999), dict(block_id="wrong"), dict(quote="Parameter")):
            response = copy.deepcopy(self.response); response["fields"][0]["evidence"].update(changes)
            self.reject(response)

    def test_source_supersession_still_prevents_quote_import(self):
        kb.add(self.root, eb.load_record(self.root, self.source)[1], "test://new", kind="datasheet", supersedes=[self.source])
        self.reject(self.response)


if __name__ == "__main__":
    unittest.main()
