"""Synthetic contract attacks are separate from real model quality experiments."""
import copy
import json
from pathlib import Path
import sys
import subprocess
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import evidence_base as eb
import kb
import local_embeddings as le


class SemanticVectorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "store"
        for name, text in (("power", "voltage supply power"), ("sensor", "temperature sensor")):
            path = self.base / (name + ".md")
            path.write_text(text, encoding="utf-8")
            kb.add(self.root, path, "test://semantic/" + name, metadata={"mpn": name})
        eb.build_index(self.root)
        self.frozen = eb.evaluation_snapshot(self.root)
        self.units = self.frozen["units"]
        self.encoder = {"model": "synthetic-contract-only", "model_revision": "a" * 40,
            "files": [{"path": "synthetic.onnx", "sha256": "0" * 64, "bytes": 1}],
            "adapter_sha256": "1" * 64, "dimension": 2,
            "settings": {"input_rendering": "unit.text/utf8-v1", "sequence_length": 128,
                "overlap": 32, "pooling": "attention-mask-mean", "aggregation": "l2-window-mean-l2",
                "document_prefix": "", "query_prefix": "", "output": "last_hidden_state"},
            "runtime": {"onnxruntime": "synthetic", "tokenizers": "synthetic", "numpy": "synthetic", "provider": "CPUExecutionProvider"}}
        self.data = {**self.common("corpus-vectors"), **self.frozen["snapshot"], "dimension": 2,
            "vectors": [{"chunk_id": u["chunk_id"], **self.row(u["text"], [1, i])} for i, u in enumerate(self.units)]}
        self.path = self.base / "vectors.json"

    def tearDown(self):
        self.temp.cleanup()

    def common(self, kind):
        return {"schema_version": 2, "kind": kind, "model": self.encoder["model"],
                "model_revision": self.encoder["model_revision"], "encoder": copy.deepcopy(self.encoder), "encoder_id": eb.identity(self.encoder)}

    def row(self, text, vector):
        return {"vector": vector, "input_sha256": eb.sv.text_hash(text, eb), "characters": len(text), "tokens": 4, "windows": 1}

    def query(self, text="power"):
        return {**self.common("query-vector"), **self.row(text, [1, 0])}

    def import_data(self, data=None):
        self.path.write_bytes(eb.encode(self.data if data is None else data))
        return eb.import_vectors(self.root, self.path)

    def test_full_v2_import_dense_hybrid_context_and_baseline_modes(self):
        imported = self.import_data()
        self.assertEqual(imported["coverage"], 1)
        for mode in ("dense", "hybrid"):
            response = eb.search(self.root, "power", mode=mode, query_embedding=self.query())
            self.assertTrue(response["results"])
            self.assertEqual(response["vector_artifact"]["record_id"], imported["record_id"])
            self.assertIn("dense", response["results"][0]["channels"])
            if mode == "dense":
                self.assertEqual(set(response["results"][0]["channels"]), {"dense"})
        context = eb.context_pack(self.root, "power", mode="dense", query_embedding=self.query())
        self.assertEqual(context["vector_artifact"]["encoder_id"], eb.identity(self.encoder))
        self.assertTrue(context["evidence"])
        self.assertTrue(eb.resolve(self.root, context["evidence"][0]["chunk_id"])["ok"])
        with self.assertRaisesRegex(ValueError, "BM25 baseline"):
            eb.search(self.root, "power", mode="bm25", query_embedding=self.query())
        with self.assertRaisesRegex(ValueError, "requires a query"):
            eb.search(self.root, "power", mode="dense")

    def test_context_cli_default_and_dense_options(self):
        self.import_data()
        query_path = self.base / "query.json"
        query_path.write_bytes(eb.encode(self.query()))
        command = [sys.executable, str(Path(eb.__file__)), "--root", str(self.root), "context", "power"]
        for options in ([], ["--mode", "dense", "--query-vector", str(query_path)]):
            result = subprocess.run(command + options, capture_output=True, encoding="utf-8")
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            self.assertTrue(json.loads(result.stdout)["evidence"])

    def test_query_text_encoder_and_model_mismatch_rejected(self):
        self.import_data()
        with self.assertRaisesRegex(ValueError, "Query text"):
            eb.search(self.root, "temperature", query_embedding=self.query())
        for key in ("adapter_sha256", "files", "settings", "runtime"):
            query = self.query()
            if key == "adapter_sha256": query["encoder"][key] = "2" * 64
            elif key == "files": query["encoder"][key][0]["sha256"] = "2" * 64
            elif key == "settings": query["encoder"][key]["overlap"] = 16
            else: query["encoder"][key]["onnxruntime"] = "other"
            query["encoder_id"] = eb.identity(query["encoder"])
            with self.assertRaisesRegex(ValueError, "encoder configuration"):
                eb.search(self.root, "power", query_embedding=query)

    def test_complete_snapshot_and_individual_input_hash_bound(self):
        for key in (*eb.reval.SNAPSHOT_KEYS, "input_sha256"):
            data = copy.deepcopy(self.data)
            if key == "input_sha256": data["vectors"][0][key] = "0" * 64
            else: data[key] = "0" * 64
            with self.assertRaisesRegex(ValueError, "snapshot|input text"):
                self.import_data(data)

    def test_missing_duplicate_unknown_and_bad_vector_rejected(self):
        cases = []
        missing = copy.deepcopy(self.data); missing["vectors"].pop(); cases.append(missing)
        duplicate = copy.deepcopy(self.data); duplicate["vectors"].append(duplicate["vectors"][0]); cases.append(duplicate)
        unknown = copy.deepcopy(self.data); unknown["vectors"][0]["chunk_id"] = "0" * 64; cases.append(unknown)
        zero = copy.deepcopy(self.data); zero["vectors"][0]["vector"] = [0, 0]; cases.append(zero)
        wrong = copy.deepcopy(self.data); wrong["vectors"][0]["vector"] = [1]; cases.append(wrong)
        for data in cases:
            with self.assertRaises(ValueError): self.import_data(data)

    def test_cached_vector_changes_rejected_even_when_valid_numeric(self):
        self.import_data()
        cache = self.root / "index/vectors.json"
        original = cache.read_bytes()
        for mutate in (lambda d: d["vectors"][0].update(vector=[0, 1]),
                       lambda d: d["vectors"].append(d["vectors"][0]),
                       lambda d: d["vectors"].pop()):
            data = json.loads(original)
            mutate(data)
            cache.write_bytes(eb.encode(data))
            with self.assertRaisesRegex(ValueError, "immutable vector artifact"):
                eb.search(self.root, "power", query_embedding=self.query())
        cache.write_bytes(original)
        self.assertTrue(eb.search(self.root, "power", query_embedding=self.query())["results"])

    def test_exchange_file_change_cannot_change_archived_validated_payload(self):
        validate = eb.sv.validate_corpus
        def mutate(*args):
            result = validate(*args)
            self.path.write_bytes(b'{"changed":true}')
            return result
        with patch.object(eb.sv, "validate_corpus", side_effect=mutate):
            result = self.import_data()
        stored = eb.read_json(eb.load_record(self.root, result["record_id"])[1])
        self.assertEqual(stored, self.data)

    def test_archive_failure_does_not_publish_new_cache(self):
        self.import_data()
        cache = self.root / "index/vectors.json"
        before = cache.read_bytes()
        data = copy.deepcopy(self.data)
        data["vectors"][0]["vector"] = [0, 1]
        with patch.object(kb, "_add", side_effect=OSError("synthetic archive failure")):
            with self.assertRaises(OSError): self.import_data(data)
        self.assertEqual(cache.read_bytes(), before)

    def test_reimport_a_b_a_keeps_each_payload_addressable(self):
        first = self.import_data()
        other = copy.deepcopy(self.data)
        other["encoder"]["settings"]["overlap"] = 16
        other["encoder_id"] = eb.identity(other["encoder"])
        self.import_data(other)
        again = self.import_data()
        self.assertEqual(first["record_id"], again["record_id"])
        result = eb.search(self.root, "power", mode="dense", query_embedding=self.query())
        self.assertEqual(result["vector_artifact"]["record_id"], first["record_id"])

    def dataset(self):
        return {"schema_version": 2, "dataset_id": "synthetic-semantic", "snapshot": self.frozen["snapshot"],
            "partition": {"plan_id": "synthetic", "families": [{"family_id": "fixture", "split": "development",
                "source_record_ids": list({u["source_record_id"] for u in self.units})}]},
            "split": "development", "tuned_on": True,
            "label_provenance": {"method": "developer", "procedure": "Synthetic contract labels", "limitations": "Not blind",
                                 "revision_note": "initial", "parent_dataset_sha256": None},
            "queries": [{"query_id": "q1", "text": "power", "family_ids": ["fixture"], "filters": {},
                         "answerability": {"state": "answerable", "rationale": "synthetic fixture"},
                         "qrels": {self.units[0]["chunk_id"]: 1}}]}

    def test_evaluation_passes_query_vectors_and_binds_pipeline_identity(self):
        self.import_data()
        report = eb.evaluate(self.root, self.dataset(), mode="dense", query_embeddings={"q1": self.query()})
        self.assertEqual(report["evaluation_config"]["vector_artifact"]["encoder_id"], eb.identity(self.encoder))
        self.assertEqual(report["evaluation_config"]["query_vectors_sha256"], eb.identity({"q1": self.query()}))
        self.assertFalse(report["blind_test_verified"])
        for bundle in ({}, {"wrong": self.query()}, {"q1": self.query("other")}):
            with self.assertRaisesRegex(ValueError, "query IDs|Query text"):
                eb.evaluate(self.root, self.dataset(), mode="dense", query_embeddings=bundle)

    def test_model_asset_paths_and_modified_bytes_rejected_before_session(self):
        model = self.base / "model"
        model.mkdir()
        path = model / "manifest.json"
        manifest = {"files": [{"path": "../outside", "sha256": "0"*64, "bytes": 1}]}
        path.write_bytes(eb.encode(manifest))
        with self.assertRaisesRegex(ValueError, "asset path"):
            le.checked_assets(model)
        (model / "fake.onnx").write_bytes(b"x")
        manifest["files"][0]["path"] = "fake.onnx"
        path.write_bytes(eb.encode(manifest))
        with self.assertRaisesRegex(ValueError, "integrity mismatch"):
            le.checked_assets(model)


if __name__ == "__main__":
    unittest.main()
