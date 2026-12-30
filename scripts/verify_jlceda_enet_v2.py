"""Independent observed-export v2 verifier; absent pin props remain unknown."""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
from jsonschema import Draft202012Validator
from verify_jlceda_enet import _build_graph, pointer, utf16, valid_unicode
from verify_jlceda_probe import ROOT, require, same_json, strict_loads

PROFILE = ROOT / 'knowledge/config/jlceda-enet-profile-v2.json'

def build_graph(value, profile):
    return _build_graph(value, profile, optional_pin_props=True)

def check_depth(value):
    pending = [(value, 1)]
    while pending:
        item, depth = pending.pop()
        if isinstance(item, (dict, list)):
            require(depth <= 48, 'JSON container depth exceeds 48')
            children = item.values() if isinstance(item, dict) else item
            pending.extend((child, depth+1) for child in children)


def normalize_source(source_text):
    require(isinstance(source_text, str), 'Source must be text')
    profile = strict_loads(PROFILE.read_text('utf-8'))
    result = dict(schema_version=2, kind='jlceda-enet-normalization', profile_id=profile['profile_id'],
                  source_text=source_text, source_sha256=hashlib.sha256(source_text.encode('utf-8')).hexdigest(),
                  state='unavailable', graph=None, error='empty-source', limits=profile['limits'])
    if len(source_text.encode('utf-8')) > 4*1024*1024:
        result.update(state='invalid', error='source-limit')
        return result
    if source_text == '':
        return result
    try:
        value = strict_loads(source_text)
        check_depth(value)
    except (ValueError, RecursionError):
        result.update(state='invalid', error='invalid-json')
        return result
    if not isinstance(value, dict) or value.get('version') != '2.0.0':
        result.update(state='unsupported', error='unsupported-profile')
        return result
    try:
        graph = build_graph(value, profile)
    except (ValueError, UnicodeError, RecursionError):
        result.update(state='invalid', error='invalid-profile-data')
        return result
    result.update(state='normalized', error=None, graph=graph)
    return result

def validate_report(report):
    schema = strict_loads((ROOT / 'knowledge/schemas/jlceda-enet-normalization-v2.schema.json').read_text('utf-8'))
    Draft202012Validator(schema).validate(report)
    require(same_json(report, normalize_source(report['source_text'])), 'Report differs from independent source normalization')
    return dict(state=report['state'], source_sha256=report['source_sha256'],
                summary=report['graph']['summary'] if report['graph'] else None,
                scope='Export membership only; not physical connectivity, ERC, DRC or host persistence')

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(validate_report(strict_loads(args.report.read_bytes().decode('utf-8'))), ensure_ascii=False))

if __name__ == '__main__':
    main()
