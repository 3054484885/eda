"""Archive/restore a library diagnostic, preserving incomplete/unverified states."""
import argparse
import json
from pathlib import Path

from verify_jlceda_library import ROOT, validate_report
from verify_jlceda_tree_roundtrip import archive_roundtrip
from enet_module_store import d_path, limited_bytes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--run-dir", required=True, type=Path)
    args = parser.parse_args()
    report = d_path(args.report)
    limited_bytes(report, 32 * 1024 * 1024)
    summary = archive_roundtrip(report, args.run_dir, validate_report,
                                ROOT / "knowledge/config/jlceda-library-template-v1.json", "library")
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
