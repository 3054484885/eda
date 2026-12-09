"""Read-only library number comparison against a replayed package-pin report.

The external report is diagnostic data, not a new authority store or a design
permission. Assets are caller-declared normalized snapshots, not authenticated
live host responses. No source field can be supplied by the assets input.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
from pathlib import Path
import json
import os

from jsonschema import ValidationError

import evidence_base as eb
import kb
import library_pin_correspondence as lpc
import package_pins as pp
from enet_module_store import d_path, limited_bytes

SCHEMA = lpc.ROOT / 'knowledge/schemas/library-assets-input-v1.schema.json'


def build(root: Path, proposal_id: str, assets: dict) -> dict:
    root = d_path(root)
    kb.checked_id(proposal_id)
    with eb.verification_scope(root):
        eb.configuration_validator(SCHEMA).validate(assets)
        payload, proposal = pp.resolve_proposal(root, proposal_id)
        # Reconstruct the entire report before selecting any fields or rows.
        # Unsupported reports still produce a useful explicit shortage.
        fields = payload['fields'] if payload is not None else []
        rows = [dict(page=t['page'], block_id=t['block_id'], **deepcopy(row))
                for t in proposal['tables'] if t['state'] == 'selected'
                for row in t['rows']]
        pins = [dict(number=f['entity'].get('pin'),
                     state='candidate' if f['value_state'] == 'known' else 'unknown')
                for f in fields]
        pins.extend(dict(number=None, state='withheld') for row in rows if row['state'] != 'candidate')
        if not pins:
            pins = [dict(number=None, state='unknown')]
        value = deepcopy(assets)
        value['datasheet_pins'] = pins
        comparison = lpc.build(value)
        source, _ = eb.load_record(root, proposal['source_record_id'])
        metadata = source.get('metadata', {})
        identity = {key: metadata.get(key) or None for key in ('manufacturer', 'mpn')}
        identity['package'] = proposal['package_label']
        identity['document_revision'] = metadata.get('revision') or None
        checks = {}
        for key, expected in assets['expected_identity'].items():
            actual = identity[key]
            known = all(isinstance(v, str) and bool(v.strip()) for v in (expected, actual))
            checks[key] = dict(expected=expected, source=actual,
                               state=('exact' if expected == actual else 'conflict') if known else 'unknown')
        identity_state = ('conflict' if any(c['state'] == 'conflict' for c in checks.values())
                          else 'unknown' if any(c['state'] == 'unknown' for c in checks.values()) else 'exact')
        if identity_state != 'exact':
            comparison['number_equivalent_candidates'] = []
        # Numeric equality cannot upgrade the source report's engineering scope.
        comparison['number_completeness'] = 'not-proven'
        record, _ = eb.load_record(root, proposal_id)
        dependencies = []
        current = proposal_id
        while current is not None:
            dep, _ = eb.load_record(root, current)
            dependencies.append({key: dep[key] for key in ('record_id', 'sha256', 'kind', 'license')})
            current = dep.get('derived_from')
        result = dict(schema_version=1, kind='source-bound-library-number-report',
                      assets_input_sha256=eb.identity(assets), proposal_record_id=proposal_id,
                      proposal_sha256=record['sha256'], dependencies=dependencies,
                      source_identity=identity, identity_checks=checks, identity_state=identity_state,
                      comparison=comparison, source_proposal=proposal, source_assertions=payload,
                      selected_rows=rows, completeness='not-proven',
                      package_applicability=proposal['package_applicability'], design_use='not-authorized',
                      implementation_sha256=kb.file_digest(Path(__file__)),
                      comparison_implementation_sha256=kb.file_digest(Path(lpc.__file__)),
                      assets_schema_sha256=kb.file_digest(SCHEMA),
                      limitations=[
                          'Full source report replay and exact anchors establish provenance, not extraction accuracy.',
                          'Assets are normalized caller input; producer, live host and raw response are not authenticated.',
                          'Exact source metadata and package header do not prove ordering-code applicability.',
                          'No physical pin-pad mapping, electrical validation or design authorization.',
                      ])
        if len(eb.encode(result)) > 32 * 1024 * 1024:
            raise ValueError('Source-bound report exceeds byte budget')
        return deepcopy(result)


def export(root: Path, proposal_id: str, assets_path: Path, output: Path) -> dict:
    root, assets_path = d_path(root), d_path(assets_path)
    output = lpc.checked_output(assets_path, output)
    if output.is_relative_to(root):
        raise ValueError('Output must stay outside explicit knowledge root')
    assets = kb.read_json_from_bytes(limited_bytes(assets_path, lpc.MAX_INPUT_BYTES))
    result = build(root, proposal_id, assets)
    raw = eb.encode(result)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, type=Path)
    parser.add_argument('--proposal', required=True)
    parser.add_argument('--assets', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    try:
        result = export(args.root, args.proposal, args.assets, args.out)
        print(json.dumps(dict(ok=True, identity_state=result['identity_state'],
                              state=result['comparison']['state'], design_use='not-authorized')))
        return 0
    except (ValueError, OSError, RecursionError, ValidationError) as exc:
        print(json.dumps(dict(ok=False, error=str(exc)), ensure_ascii=True))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
