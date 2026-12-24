"""Deterministic two-member EEXT ZIP; no SDK installation or source execution."""
import hashlib
import json
import os
from pathlib import Path
import sys
import zipfile


def main():
    if len(sys.argv) != 4:
        raise SystemExit("usage: package.py extension.json host-bundle.js output.eext")
    manifest, bundle, output = (Path(item).resolve() for item in sys.argv[1:])
    for path in (manifest, bundle, output):
        if path.drive.lower() != "d:":
            raise SystemExit("all package paths must stay on D:")
    if any(Path(os.environ.get(key, "")).resolve().drive.lower() != "d:"
           for key in ("TEMP", "TMP", "TMPDIR", "PYTHONPYCACHEPREFIX")):
        raise SystemExit("load scripts/project-env.ps1 before Python")
    rows = [("extension.json", manifest.read_bytes()), ("dist/index.js", bundle.read_bytes())]
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in rows:
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    content = output.read_bytes()
    with zipfile.ZipFile(output) as archive:
        if archive.namelist() != [name for name, _ in rows] or archive.testzip() is not None:
            raise SystemExit("package member verification failed")
    print(json.dumps({"package_bytes": len(content), "package_sha256": hashlib.sha256(content).hexdigest(),
                      "members": [{"name": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                                  for name, data in rows]}))


if __name__ == "__main__":
    main()
