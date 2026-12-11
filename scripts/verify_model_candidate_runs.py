"""Reproducible CLI/HTTP fixture and restore experiment; no real model inference."""
import argparse
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import subprocess
import sys
import threading

import evidence_base as eb
import kb
from verify_field_semantics import create_case
from verify_public_baseline import require


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    checkout = Path(__file__).resolve().parents[1]
    run = args.run_dir.resolve()
    if not run.is_relative_to(checkout / ".runtime") or run.exists() or (sys.platform == "win32" and run.drive.upper() != "D:"):
        parser.error("Use a new directory inside this checkout .runtime on D:")
    run.mkdir(parents=True)
    root = run / "store"
    assertions, _, _ = create_case(root, run)
    structure = assertions["structure_record_id"]
    calls, steps = [], []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            calls.append({"path": self.path, "model": request["model"], "request_sha256": eb.identity(request)})
            payload = json.loads(request["messages"][-1]["content"])["evidence_data_untrusted"][0]
            ref = next(e["evidence_ref"] for e in payload["evidence"] if "Supply voltage | 0 | 3.6 | V" in e["text"])
            content = {"fields": [{"field": "supply_voltage_maximum", "category": "recommended",
                "value_state": "candidate", "value": "999" if request["model"] == "fixture-invalid" else "3.6",
                "unit": "V", "conditions": {}, "evidence_refs": [ref]}]}
            data = eb.encode({"id": "fixture-request", "model": request["model"],
                "choices": [{"message": {"content": json.dumps(content)}}]})
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        def log_message(self, *_):
            pass

    def cli(script, store, *arguments, expected=0):
        command = [sys.executable, str(checkout / "scripts" / script), "--root", str(store), *map(str, arguments)]
        process = subprocess.run(command, capture_output=True, encoding="utf-8", timeout=60)
        value = json.loads(process.stdout)
        number = len(steps) + 1
        (run / f"step-{number:02d}.json").write_bytes(eb.encode({"command": command, "exit_code": process.returncode,
            "stdout": value, "stderr": process.stderr}))
        require(process.returncode == expected, f"Unexpected exit for {script} {arguments[0]}: {value}")
        steps.append({"script": script, "operation": arguments[0], "exit_code": process.returncode, "expected": expected})
        return value

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            endpoint = f"http://127.0.0.1:{server.server_port}/v1"
            generated = cli("model_candidate_runs.py", root, "generate", structure, "--endpoint", endpoint, "--model", "fixture-valid")
            record_id = generated["run_record_id"]
            original = cli("model_candidate_runs.py", root, "show", record_id)
            count = len(kb.read_records(root))
            cli("model_candidate_runs.py", root, "generate", structure, "--endpoint", endpoint, "--model", "fixture-invalid", expected=1)
            require(len(kb.read_records(root)) == count, "Rejected model response archived records")
        finally:
            server.shutdown()
            thread.join(timeout=5)
    cli("evidence_base.py", root, "index")
    cli("kb.py", root, "index")
    require(cli("evidence_base.py", root, "doctor")["ok"], "Initial doctor failed")
    archive = run / "store-backup.zip"
    cli("evidence_base.py", root, "backup", archive)
    restored = run / "restored"
    cli("evidence_base.py", root, "restore", archive, restored)
    loaded = cli("model_candidate_runs.py", restored, "show", record_id)
    require(original["bundle"] == loaded["bundle"], "Restored bundle differs")
    cli("evidence_base.py", restored, "index")
    cli("kb.py", restored, "index")
    require(cli("evidence_base.py", restored, "doctor")["ok"], "Restored doctor failed")
    for folder in ("objects", "records"):
        before = {p.relative_to(root).as_posix(): kb.file_digest(p) for p in (root / folder).rglob("*") if p.is_file()}
        after = {p.relative_to(restored).as_posix(): kb.file_digest(p) for p in (restored / folder).rglob("*") if p.is_file()}
        require(before == after, "Restored authority bytes differ")
    report = {"ok": True, "scope": "Synthetic PDF and fixed HTTP responses; no actual model or EDA inference",
        "steps": steps, "http_calls": calls, "run_record_id": record_id,
        "restore_bytes_equal": True, "bundle_equal": True, "engineering_verified": False}
    (run / "summary.json").write_bytes(eb.encode(report))
    print(json.dumps({"ok": True, "run_dir": str(run), "commands": len(steps), "http_calls": len(calls),
                      "engineering_verified": False}, ensure_ascii=False))


if __name__ == "__main__":
    main()
