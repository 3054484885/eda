"""Real PDF rendering and loopback HTTP transport experiment, with NO model.

Writes private artifacts only to a new checkout .runtime directory on D:.
The fixed server response verifies transport, never recognition accuracy.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import sys
import threading

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.llm_provider import ChatCompletionRequest, MAX_REQUEST_BYTES, complete_json
from scripts.visual_evidence import MAX_PDF_BYTES, build_visual_messages


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, required=True)
    parser.add_argument("--pages", type=int, nargs="+", required=True)
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    run = args.run_dir.resolve()
    source = args.pdf.resolve()
    if (not run.is_relative_to(checkout / ".runtime") or run.exists()
            or (sys.platform == "win32" and (run.drive.upper() != "D:" or source.drive.upper() != "D:"))):
        parser.error("Use a D: source and a new directory inside this checkout .runtime")
    with source.open("rb") as stream:
        pdf_bytes = stream.read(MAX_PDF_BYTES + 1)
    messages, manifest = build_visual_messages(pdf_bytes, args.pages, task="Transport experiment only; do not infer any circuit or parameter.")
    captured = {}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_REQUEST_BYTES:
                self.send_error(413)
                return
            raw = self.rfile.read(size)
            body = json.loads(raw)
            parts = body["messages"][2]["content"]
            hashes = [hashlib.sha256(base64.b64decode(part["image_url"]["url"].split(",", 1)[1])).hexdigest()
                      for part in parts if part["type"] == "image_url"]
            captured.update(request_sha256=hashlib.sha256(raw).hexdigest(), image_sha256=hashes,
                            path=self.path, model=body["model"])
            data = json.dumps({"model": "transport-fixture-no-model", "choices": [{"message": {
                "content": json.dumps({"transport_received": True})}}]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        result = complete_json(ChatCompletionRequest(
            endpoint=f"http://127.0.0.1:{server.server_port}/v1", model="transport-fixture-no-model",
            messages=messages, json_schema={"type": "object", "required": ["transport_received"],
                "properties": {"transport_received": {"const": True}}, "additionalProperties": False},
        ))
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
    if captured["image_sha256"] != [page["image_sha256"] for page in manifest["pages"]]:
        raise RuntimeError("Transport changed image bytes")
    run.mkdir(parents=True, exist_ok=False)
    for page, part in zip(manifest["pages"], messages[0]["content"][2::2]):
        (run / f'{page["evidence_id"]}.png').write_bytes(base64.b64decode(part["image_url"]["url"].split(",", 1)[1]))
    (run / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    receipt = {"ok": True, "source_path": str(source), "source_sha256": manifest["source_sha256"],
               "physical_pages": args.pages, "transport": captured, "response": result.content,
               "model_inference": "not-run", "engineering_verified": False,
               "store_mutated": False, "eda_write": "not-run"}
    (run / "receipt.json").write_text(json.dumps(receipt, indent=2), encoding="utf-8")
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    main()
