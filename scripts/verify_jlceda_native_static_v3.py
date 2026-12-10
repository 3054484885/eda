"""Independently reconstruct explicit v3 observations; no collaboration or EDA execution."""
import argparse
import json
from pathlib import Path
from verify_jlceda_native_static_v2 import _rebuild_source_version
from verify_jlceda_probe import require, same_json, strict_loads


def rebuild_source(source):
    return _rebuild_source_version(source, 3)


def validate_report(report):
    require(isinstance(report, dict), 'Native observation report must be object')
    expected = rebuild_source(report.get('source_text'))
    require(same_json(report, expected), 'Native v3 report differs from independent source rebuild')
    return dict(state=expected['state'], source_sha256=expected['source_sha256'], summary=expected['summary'],
                scope='Static bytes including tombstones; no collaboration, host or electrical acceptance')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(validate_report(strict_loads(args.report.read_bytes().decode('utf-8'))), ensure_ascii=False))


if __name__ == '__main__':
    main()
