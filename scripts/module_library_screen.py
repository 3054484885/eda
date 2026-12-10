"""Screen an explicit ENET module against replayed native page declarations.

Read-only diagnostic consumer. Exact IDs and number agreement do not establish
project synchronization, functional module completeness or design permission.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
from pathlib import Path
import subprocess

from jsonschema.exceptions import ValidationError

import evidence_base as eb
import enet_module_store as em
import kb
import library_page_store as lp
from verify_jlceda_probe import require

SCHEMA = lp.ROOT / 'knowledge/schemas/module-library-screen-plan-v1.schema.json'
MAX_PLAN = 256 * 1024
MAX_OUTPUT = 64 * 1024 * 1024


def validate_plan(plan):
    try:
        eb.configuration_validator(SCHEMA).validate(plan)
    except ValidationError:
        raise ValueError('Module library screen plan schema rejected') from None
    require(type(plan['schema_version']) is int, 'Integer screen version required')
    require(len(eb.encode(plan)) <= MAX_PLAN, 'Screen plan byte budget exceeded')
    for key in ('enet_component_id', 'native_component_id'):
        ids = [r[key] for r in plan['components']]
        require(len(ids) == len(set(ids)), 'Duplicate component binding')
        require(all(len(v.encode('utf-16-le')) // 2 <= 512 and
                    not any(ord(c) < 32 or ord(c) == 127 for c in v) for v in ids),
                'Bounded exact component identity required')


def _native_attribute(component, key):
    rows = [r for r in component['attributes'] if r['key'] == key]
    if len(rows) != 1 or rows[0]['value_state'] != 'present' or type(rows[0]['value']) is not str or not rows[0]['value']:
        return None
    return rows[0]['value']


def _comparison(expected, observed):
    known = all(type(v) is str and bool(v) for v in (expected, observed))
    return dict(enet=expected, native=observed,
                state=('exact' if expected == observed else 'conflict') if known else 'unknown')


def build(root, plan, *, require_active=True):
    root = em.d_path(root)
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    validate_plan(plan)
    with eb.verification_scope(root):
        # Shared locked read snapshot covers both independently reconstructed inputs.
        lp.dependencies(root, [plan['candidate_record_id'], plan['library_record_id']], require_active)
        module = em.resolve_candidate(root, plan['candidate_record_id'], require_active=require_active)
        require(module['candidate']['schema_version'] == 2, 'Explicit observed ENET v2 module required')
        library = lp.resolve(root, plan['library_record_id'], require_active=require_active)
        candidate = module['candidate']
        components = {c['id']: c for c in candidate['components']}
        require(set(components) == {b['enet_component_id'] for b in plan['components']},
                'Bindings must cover exactly the complete selected module')
        by_native = {b['selection']['component_id']: b for b in library['packet']['observation']['bindings']}
        rows = []
        for mapping in plan['components']:
            cid, nid = mapping['enet_component_id'], mapping['native_component_id']
            require(nid in by_native, 'Native component absent from explicit library page')
            source, binding = components[cid], by_native[nid]
            native = binding['component']
            identities = {
                'unique_id': _comparison(cid, _native_attribute(native, 'Unique ID')),
                'designator': _comparison(source['props'].get('Designator'), _native_attribute(native, 'Designator')),
                'symbol': _comparison(source['props'].get('Symbol'), native['symbol_uuid'])}
            shortages = ['identity-' + key + '-' + value['state'] for key, value in identities.items() if value['state'] != 'exact']
            native_numbers = [p['number']['value'] for p in native['pins'] if p['number']['state'] == 'string' and p['number']['value']]
            source_numbers = [p['number'] for p in source['pins']]
            if len(native_numbers) != len(native['pins']):
                shortages.append('native-pin-number-unknown')
            if len(native_numbers) != len(set(native_numbers)):
                shortages.append('native-pin-number-ambiguous')
            if set(native_numbers) != set(source_numbers):
                shortages.append('native-enet-pin-set-difference')
            pin_rows = []
            for pin in source['pins']:
                matches = [p for p in native['pins'] if p['number']['state'] == 'string' and p['number']['value'] == pin['number']]
                selected = matches[0] if len(matches) == 1 else None
                observed_name = selected['name']['value'] if selected and selected['name']['state'] == 'string' else None
                name = _comparison(pin['name'], observed_name)
                if name['state'] != 'exact':
                    shortages.append('pin-name-' + name['state'])
                pin_rows.append(dict(enet_pin=deepcopy(pin), native_pin=deepcopy(selected),
                                     native_match_count=len(matches), name_comparison=name))
            shortages.extend('library-' + s for s in binding['number_comparison']['shortages'])
            if binding['number_comparison']['state'] != 'matching-number-candidate':
                shortages.append('library-number-comparison-incomplete')
            rows.append(dict(mapping=deepcopy(mapping), identity_comparisons=identities,
                             pins=pin_rows, library_binding=deepcopy(binding),
                             shortages=sorted(set(shortages)),
                             state='withheld' if shortages else 'exact-key-number-candidate'))
        result = dict(schema_version=1, kind='jlceda-module-library-screen', plan=deepcopy(plan),
                      provenance=dict(module=deepcopy(module['provenance']),
                                      library=dict(deepcopy(library['provenance']),
                                                   source=deepcopy(library['packet']['source']))),
                      candidate=deepcopy(candidate), components=rows,
                      summary=dict(selected_components=len(rows), withheld_components=sum(r['state']=='withheld' for r in rows),
                                   boundary_nets=candidate['summary']['boundary_net_count'],
                                   external_components=candidate['summary']['external_component_count']),
                      implementation={'screen': kb.file_digest(Path(__file__)), 'plan_schema': kb.file_digest(SCHEMA),
                                      'library_replay': library['packet']['implementation']},
                      assessment='candidate-unverified', project_synchronization='not-authenticated',
                      functional_completeness='not-established',
                      native_symbol_to_footprint_number_agreement='candidate-only',
                      physical_pin_correspondence='not-proven',
                      host_verification='not-run', engineering_verification='not-run', design_use='not-authorized',
                      limitations=['Explicit mapping only; no automatic functional module discovery',
                                   'Exact key/name/number comparisons and native symbol-to-footprint number candidates do not prove physical correspondence, synchronization or engineering correctness',
                                   'All ENET exported boundary peers retained; native network membership not inferred',
                                   'Library observation is same-implementation replay, not independent semantic verification',
                                   'No source license is merged or upgraded; no authoritative records written'])
        require(len(eb.encode(result)) <= MAX_OUTPUT, 'Screen output byte budget exceeded')
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, type=Path)
    parser.add_argument('--plan', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--historical', action='store_true')
    args = parser.parse_args()
    try:
        output = em.d_path(args.output)
        require(not output.exists(), 'Screen output already exists')
        plan = lp.parse_json(em.limited_bytes(em.d_path(args.plan), MAX_PLAN), MAX_PLAN)
        result = build(args.root, plan, require_active=not args.historical)
        # No output is created until the complete input chain and comparisons succeed.
        with output.open('xb') as stream:
            stream.write(eb.encode(result))
        print(json.dumps({'ok': True, 'summary': result['summary'], 'design_use': result['design_use']}))
    except (ValueError, OSError, KeyError, TypeError, RecursionError, subprocess.SubprocessError) as exc:
        print(json.dumps({'ok': False, 'error': type(exc).__name__, 'message': str(exc)[:512]}))
        raise SystemExit(1) from None


if __name__ == '__main__':
    main()
