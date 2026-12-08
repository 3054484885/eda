"""Archive/restore a schematic diagnostic, preserving incomplete/unverified states."""
import argparse
import json
from pathlib import Path

from verify_jlceda_schematic import ROOT, validate_report
from verify_jlceda_tree_roundtrip import archive_roundtrip


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--run-dir", required=True, type=Path)
    args = parser.parse_args()
    summary = archive_roundtrip(args.report, args.run_dir, validate_report,
                                ROOT / "knowledge/config/jlceda-schematic-template-v1.json", "schematic")
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
