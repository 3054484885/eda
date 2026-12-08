"""Offline CPU ONNX semantic encoder. All content is data, no remote code."""
import argparse
import hashlib
import importlib.metadata
import json
from pathlib import Path
import platform
import sys
import time

import evidence_base as eb

VERSION = "onnx-window-mean-v1"
MODEL_FILE = "onnx/model_quint8_avx2.onnx"


def checked_assets(directory):
    directory = Path(directory).resolve()
    manifest = eb.reval.read_dataset(directory / "manifest.json")
    files = manifest["files"]
    names = set()
    for item in files:
        name = item["path"]
        path = (directory / name).resolve()
        if Path(name).is_absolute() or not path.is_relative_to(directory) or name in names:
            raise ValueError("Invalid or duplicate model asset path")
        names.add(name)
        if path.stat().st_size != item["bytes"] or eb.kb.file_digest(path) != item["sha256"]:
            raise ValueError("Model asset integrity mismatch: " + name)
    required = {MODEL_FILE, "tokenizer.json", "sentence_bert_config.json", "1_Pooling/config.json"}
    if not required <= names:
        raise ValueError("Required frozen model assets missing")
    return directory, manifest


class Encoder:
    def __init__(self, directory, threads=2):
        import numpy as np
        import onnxruntime as ort
        import tokenizers
        if type(threads) is not int or not 1 <= threads <= 16:
            raise ValueError("threads must be 1..16")
        self.np = np
        self.directory, manifest = checked_assets(directory)
        config = eb.read_json(self.directory / "sentence_bert_config.json")
        pooling = eb.read_json(self.directory / "1_Pooling/config.json")
        if not pooling.get("pooling_mode_mean_tokens") or any(pooling.get(k) for k in
                ("pooling_mode_cls_token", "pooling_mode_max_tokens", "pooling_mode_mean_sqrt_len_tokens")):
            raise ValueError("Only attention mask mean pooling is supported")
        self.max_length = config["max_seq_length"]
        self.overlap = 32
        self.tokenizer = tokenizers.Tokenizer.from_file(str(self.directory / "tokenizer.json"))
        self.tokenizer.no_padding()
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        self.session = ort.InferenceSession(str(self.directory / MODEL_FILE), sess_options=options, providers=["CPUExecutionProvider"])
        self.inputs = {v.name for v in self.session.get_inputs()}
        if not {"input_ids", "attention_mask"} <= self.inputs or not self.inputs <= {"input_ids", "attention_mask", "token_type_ids"}:
            raise ValueError("Unsupported ONNX input mapping")
        if "last_hidden_state" not in {v.name for v in self.session.get_outputs()}:
            raise ValueError("Unsupported ONNX token output")
        self.identity = {"model": manifest["model"], "model_revision": manifest["model_revision"],
            "files": manifest["files"], "adapter_sha256": eb.kb.file_digest(Path(__file__)),
            "dimension": pooling["word_embedding_dimension"],
            "settings": {"input_rendering": "unit.text/utf8-v1", "sequence_length": self.max_length,
                "overlap": self.overlap, "pooling": "attention-mask-mean", "aggregation": "l2-window-mean-l2",
                "document_prefix": "", "query_prefix": "", "output": "last_hidden_state"},
            "runtime": {"onnxruntime": ort.__version__, "tokenizers": tokenizers.__version__,
                        "numpy": np.__version__, "provider": "CPUExecutionProvider"}}
        self.encoder_id = eb.identity(self.identity)
        self.threads = threads
        self.window_count = 0

    def encode(self, text):
        if not isinstance(text, str):
            raise ValueError("Embedding text must be a string")
        self.tokenizer.no_truncation()
        full = self.tokenizer.encode(text, add_special_tokens=False).ids
        self.tokenizer.enable_truncation(max_length=self.max_length, stride=self.overlap)
        first = self.tokenizer.encode(text)
        windows = [first, *first.overflowing]
        reconstructed = []
        vectors = []
        for i, window in enumerate(windows):
            content = [tid for tid, special in zip(window.ids, window.special_tokens_mask) if not special]
            reconstructed.extend(content[self.overlap:] if i else content)
            feed = {"input_ids": self.np.asarray([window.ids], dtype=self.np.int64),
                    "attention_mask": self.np.asarray([window.attention_mask], dtype=self.np.int64)}
            if "token_type_ids" in self.inputs:
                feed["token_type_ids"] = self.np.asarray([window.type_ids], dtype=self.np.int64)
            output = self.session.run(["last_hidden_state"], feed)[0]
            if output.shape != (1, len(window.ids), self.identity["dimension"]):
                raise ValueError("Unexpected ONNX output shape")
            mask = feed["attention_mask"][..., None]
            pooled = (output * mask).sum(axis=1)[0] / mask.sum()
            vectors.append(eb.checked_vector(pooled.tolist(), self.identity["dimension"]))
        if reconstructed != full:
            raise ValueError("Window coverage does not match full token input")
        mean = self.np.asarray(vectors).mean(axis=0).tolist()
        self.window_count += len(windows)
        return {"vector": eb.checked_vector(mean, self.identity["dimension"]),
                "input_sha256": eb.sv.text_hash(text, eb), "characters": len(text),
                "tokens": len(full), "windows": len(windows)}

    def common(self, kind):
        return {"schema_version": 2, "kind": kind, "model": self.identity["model"],
                "model_revision": self.identity["model_revision"], "encoder": self.identity, "encoder_id": self.encoder_id}

    def query(self, text):
        return {**self.common("query-vector"), **self.encode(text)}

    def corpus(self, exported):
        units = exported["units"]
        if len({u["chunk_id"] for u in units}) != len(units) or not units:
            raise ValueError("Export contains empty or duplicate units")
        meta = exported["index"]
        if (meta["units_id"] != eb.identity(sorted(u["chunk_id"] for u in units)) or
                meta["units_content_id"] != eb.identity(sorted(units, key=lambda u: u["chunk_id"]))):
            raise ValueError("Exported unit snapshot mismatch")
        vectors = []
        for unit in units:
            vectors.append({"chunk_id": unit["chunk_id"], **self.encode(unit["text"])})
        data = {**self.common("corpus-vectors"), **{k: meta[k] for k in eb.reval.SNAPSHOT_KEYS},
                "dimension": self.identity["dimension"], "vectors": vectors}
        eb.sv.validate_corpus(data, meta, {u["chunk_id"]: u for u in units}, eb)
        return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--threads", type=int, default=2)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--units", type=Path)
    inputs.add_argument("--query")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    if args.output.resolve() == args.report.resolve() or args.output.exists() or args.report.exists():
        raise ValueError("Output/report must be distinct new files")
    t = time.monotonic()
    encoder = Encoder(args.model_dir, args.threads)
    data = encoder.corpus(eb.reval.read_dataset(args.units)) if args.units else encoder.query(args.query)
    eb.configuration_validator(eb.sv.SCHEMA).validate(data)
    with args.output.open("xb") as output:
        output.write(eb.encode(data))
    import psutil
    process = psutil.Process()
    memory = process.memory_info()
    report = {"schema_version": 1, "producer": VERSION, "state": "completed", "encoder_id": encoder.encoder_id,
              "encoder": encoder.identity, "output_sha256": eb.identity(data), "windows": encoder.window_count,
              "items": len(data["vectors"]) if args.units else 1, "elapsed_seconds": time.monotonic()-t,
              "threads": encoder.threads, "python": platform.python_version(), "device": platform.processor(),
              "rss_bytes": memory.rss, "process_peak_bytes": getattr(memory, "peak_wset", None),
              "available_memory_bytes_at_end": psutil.virtual_memory().available,
              "inference_network_requests": 0, "paid_api_calls": 0,
              "scope": "Local CPU inference execution; not relevance accuracy or engineering verification"}
    with args.report.open("xb") as output:
        output.write(eb.encode(report))
    print(json.dumps({"ok": True, "output": str(args.output), "report": report}, ensure_ascii=False))


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
