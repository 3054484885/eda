"""Read-only, loopback-only evidence browser for one trusted local user."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import evidence_base as eb
import kb


def handler_for(root):
    class Handler(BaseHTTPRequestHandler):
        def send(self, data, content_type="application/json; charset=utf-8", status=200):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            # Reject DNS rebinding to a non-loopback Host; no CORS is enabled.
            hostname = self.headers.get("Host", "").split(":")[0]
            if hostname not in {"127.0.0.1", "localhost"}:
                self.send(b'{"error":"loopback host required"}', status=403)
                return
            route = urlparse(self.path)
            query = parse_qs(route.query)
            try:
                if route.path == "/":
                    self.send((Path(__file__).parent / "evidence_ui/index.html").read_bytes(), "text/html; charset=utf-8")
                elif route.path == "/app.js":
                    self.send((Path(__file__).parent / "evidence_ui/app.js").read_bytes(), "text/javascript; charset=utf-8")
                elif route.path == "/favicon.ico":
                    self.send(b"", "image/x-icon", 204)
                elif route.path == "/api/status":
                    self.send(eb.encode(eb.doctor(root)))
                elif route.path == "/api/search":
                    filters = {k: query[k][0] for k in ["mpn", "manufacturer", "package", "source_kind", "source_record_id"] if query.get(k, [""])[0]}
                    self.send(eb.encode(eb.search(root, query.get("q", [""])[0], 12, filters)))
                elif route.path.startswith("/api/evidence/"):
                    self.send(eb.encode(eb.resolve(root, route.path.rsplit("/", 1)[1])))
                elif route.path.startswith("/asset/"):
                    record, obj = eb.load_record(root, route.path.rsplit("/", 1)[1])
                    with obj.open("rb") as stream:
                        signature = stream.read(8)
                    mime = "application/pdf" if signature.startswith(b"%PDF") else "image/png" if signature.startswith(b"\x89PNG") else "application/octet-stream"
                    self.send(obj.read_bytes(), mime)
                else:
                    self.send(b'{"error":"not found"}', status=404)
            except Exception as exc:
                self.send(eb.encode({"ok": False, "error": str(exc)}), status=400)

        def log_message(self, format, *args):
            pass  # query text may contain private part names
    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=kb.DEFAULT_ROOT)
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler_for(args.root.resolve()))
    print(f"Evidence browser: http://127.0.0.1:{args.port} (read-only, local user only)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
