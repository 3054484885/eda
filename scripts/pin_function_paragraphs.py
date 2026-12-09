"""Explicit page/heading scoped paragraph candidates, never physical pin numbers.

All blocks on the selected page remain in original order, including continuations,
headers and footers. No automatic column stitching, variant filtering or NC inference.
"""
from __future__ import annotations

import argparse
from collections import Counter
from copy import deepcopy
import json
from pathlib import Path
import re

from jsonschema import Draft202012Validator, ValidationError

import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes
import library_pin_correspondence as lpc
from package_pins import active_chain
from verify_jlceda_probe import require, same_json

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT/'knowledge/schemas/pin-function-paragraph-v1.schema.json'
ADAPTER = 'explicit-pin-function-paragraph-v1'
MAX_BYTES = 32 * 1024 * 1024
LIMITS = [
    'Caller explicitly selects one page and an exact PIN FUNCTIONS heading; no automatic section discovery.',
    'Uppercase paragraph prefix recognition only; no semantic function, parameter, pin number or package extraction.',
    'Complete original page blocks are retained; column order and paragraph continuations are not repaired.',
    'Raw qualifiers and complete descriptions are retained; variants, negation, NC and applicability are not interpreted.',
    'Duplicate names are withheld; no name-to-number or name-to-library matching.',
    'Source metadata and heading scope are unauthenticated declarations, not engineering truth.',
    'No model, OCR, cross-page reconstruction, completeness proof or design authorization.',
]


def _propose(root, structure_id, request):
    request_schema = json.loads(SCHEMA.read_text('utf-8'))['$defs']['request']
    Draft202012Validator(request_schema).validate(request)
    active_chain(root, structure_id)
    doc, source = eb.load_structure(root, structure_id)
    structure, _ = eb.load_record(root, structure_id)
    pages = [p for p in doc['pages'] if p['page'] == request['page']]
    require(len(pages) == 1, 'Requested source page missing or ambiguous')
    page = pages[0]
    headings = [b for b in page['blocks'] if b['id'] == request['heading_block_id']]
    require(len(headings) == 1 and headings[0].get('text', '').strip() == 'PIN FUNCTIONS',
            'Explicit PIN FUNCTIONS heading missing or conflicting')
    heading = headings[0]

    def anchor(block):
        return dict(structure_record_id=structure_id, page=page['page'],
                    block_id=block['id'], quote=block.get('text', ''))

    # Explicitly bounded by page and heading; retain all excluded blocks too.
    rows = []
    for i, block in enumerate(page['blocks']):
        text = block.get('text', '')
        match = None
        if block['bbox'][1] >= heading['bbox'][3] and block['id'] != heading['id']:
            match = re.match(r'^([A-Z][A-Z0-9_/-]{0,31})(?: (\([^()\r\n]{1,160}\)))?:[ \t]+(?=\S)', text)
        rows.append(dict(block_index=i, block_id=block['id'], bbox=deepcopy(block['bbox']), text=text,
                         state='name-candidate' if match else 'uninterpreted',
                         name=match[1] if match else None, qualifier=match[2] if match else None,
                         number=None, reason='prefix-only-requires-review' if match else 'no-supported-prefix-or-outside-heading-body',
                         evidence=anchor(block)))
    counts = Counter(r['name'] for r in rows if r['state'] == 'name-candidate')
    for row in rows:
        if row['name'] is not None and counts[row['name']] > 1:
            row.update(state='duplicate-name', reason='same-name-multiple-blocks-no-merge')
    metadata = source.get('metadata', {})
    value = dict(schema_version=1, adapter=ADAPTER, request=deepcopy(request),
                 structure_record_id=structure_id, structure_sha256=structure['sha256'],
                 source_record_id=source['record_id'], source_sha256=source['sha256'],
                 implementation_sha256=kb.file_digest(Path(__file__)), schema_sha256=kb.file_digest(SCHEMA),
                 source_identity={k: metadata.get(k) or None for k in ('manufacturer', 'mpn', 'device_family', 'package', 'revision')},
                 heading_evidence=anchor(heading), blocks=rows,
                 counts=dict(blocks=len(rows), candidates=sum(r['state'] == 'name-candidate' for r in rows),
                             duplicates=sum(r['state'] == 'duplicate-name' for r in rows),
                             uninterpreted=sum(r['state'] == 'uninterpreted' for r in rows)),
                 status='candidates' if any(r['state'] == 'name-candidate' for r in rows) else 'unsupported',
                 pin_numbers='not-extracted', applicability='not-evaluated', completeness='not-proven',
                 design_use='not-authorized', limitations=list(LIMITS))
    eb.configuration_validator(SCHEMA).validate(value)
    eb.resolve_anchor(root, value['heading_evidence'])
    for row in rows:
        if row['evidence']['quote']:
            eb.resolve_anchor(root, row['evidence'])
    require(len(eb.encode(value)) <= MAX_BYTES, 'Paragraph report exceeds byte budget')
    return deepcopy(value)


def propose(root, structure_id, request):
    root = d_path(root)
    kb.checked_id(structure_id)
    with eb.verification_scope(root):
        return _propose(root, structure_id, request)


def derive(root, structure_id, request_path):
    root, request_path = d_path(root), d_path(request_path)
    request = kb.read_json_from_bytes(limited_bytes(request_path, 64 * 1024))
    value = propose(root, structure_id, request)
    rid = eb.save_artifact(root, value, f'run://{ADAPTER}/{eb.identity(value)}', 'pipeline-run', structure_id)
    return dict(record_id=rid, counts=value['counts'], status=value['status'], design_use='not-authorized')


def resolve(root, record_id):
    root = d_path(root)
    kb.checked_id(record_id)
    with eb.verification_scope(root):
        active_chain(root, record_id)
        record, path = eb.load_record(root, record_id)
        require(record['kind'] == 'pipeline-run', 'Expected paragraph pipeline-run')
        value = kb.read_json_from_bytes(limited_bytes(path, MAX_BYTES))
        eb.configuration_validator(SCHEMA).validate(value)
        require(record['derived_from'] == value['structure_record_id'], 'Paragraph parent mismatch')
        expected = _propose(root, value['structure_record_id'], value['request'])
        require(same_json(value, expected), 'Paragraph report differs from complete current replay')
        return expected


def query(root, record_id, name):
    require(isinstance(name, str) and bool(name) and name == name.strip(), 'Exact nonblank name required')
    value = resolve(root, record_id)
    return dict(record_id=record_id, source_identity=value['source_identity'],
                matches=[b for b in value['blocks'] if b['name'] == name],
                page_context=value['blocks'], heading_evidence=value['heading_evidence'],
                pin_numbers='not-extracted', applicability='not-evaluated', design_use='not-authorized')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, type=Path)
    sub = parser.add_subparsers(dest='command', required=True)
    add = sub.add_parser('derive')
    add.add_argument('--structure', required=True)
    add.add_argument('--request', required=True, type=Path)
    for command in ('resolve', 'query'):
        part = sub.add_parser(command)
        part.add_argument('--record', required=True)
        part.add_argument('--out', required=True, type=Path)
        if command == 'query':
            part.add_argument('--name', required=True)
    args = parser.parse_args()
    try:
        root = d_path(args.root)
        if args.command == 'derive':
            value = derive(root, args.structure, args.request)
        else:
            output = lpc.checked_output(root, d_path(args.out))
            require(not output.is_relative_to(root), 'Output must stay outside explicit store')
            value = query(root, args.record, args.name) if args.command == 'query' else resolve(root, args.record)
            output.parent.mkdir(parents=True, exist_ok=True)
            with output.open('xb') as stream:
                stream.write(eb.encode(value))
        print(json.dumps(dict(ok=True, **value) if args.command == 'derive' else dict(ok=True, design_use='not-authorized')))
        return 0
    except (ValueError, OSError, KeyError, TypeError, RecursionError, ValidationError) as exc:
        print(json.dumps(dict(ok=False, error=str(exc)), ensure_ascii=True))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
