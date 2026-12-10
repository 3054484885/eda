"""Discover exact net-pair neighbours in a replayed ENET; never infer ownership."""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
from pathlib import Path

import evidence_base as eb
import enet_module_store as em
import kb
from library_page_store import dependencies
from verify_jlceda_enet_v2 import utf16
from verify_jlceda_probe import require, strict_loads

MAX_PLAN = 1024 * 1024
MAX_OUTPUT = 32 * 1024 * 1024


def validate_plan(plan):
    require(type(plan) is dict and set(plan) == {'schema_version', 'kind', 'candidate_record_id', 'net_pairs'},
            'Exact peripheral plan keys required')
    require(type(plan['schema_version']) is int and plan['schema_version'] == 1 and
            plan['kind'] == 'enet-peripheral-discovery', 'Explicit peripheral discovery v1 required')
    kb.checked_id(plan['candidate_record_id'])
    pairs = plan['net_pairs']
    require(type(pairs) is list and 1 <= len(pairs) <= 32, 'One to 32 net pairs required')
    seen = set()
    for pair in pairs:
        require(type(pair) is list and len(pair) == 2 and
                all(type(n) is str and n.strip() and len(n.encode('utf-8')) <= 4096 for n in pair),
                'Two exact nonempty net names required')
        require(pair[0] != pair[1], 'Distinct nets required')
        key = tuple(sorted(pair, key=utf16))
        require(key not in seen, 'Duplicate unordered net pair')
        seen.add(key)


def build(root, plan, *, require_active=True):
    root = em.d_path(root)
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    validate_plan(plan)
    with eb.verification_scope(root):
        dependencies(root, [plan['candidate_record_id']], require_active)
        resolved = em.resolve_candidate(root, plan['candidate_record_id'], require_active=require_active)
        candidate = resolved['candidate']
        require(candidate['schema_version'] == 2, 'Observed ENET v2 candidate required')
        _, report_path = eb.load_record(root, resolved['provenance']['report_record_id'])
        # resolve_candidate has verified this complete report against raw bytes.
        graph = strict_loads(em.limited_bytes(report_path, em.MAX_REPORT_BYTES).decode('utf-8'))['graph']
        selected = set(candidate['selection']['component_ids'])
        touched = {n['name'] for n in candidate['nets']}
        pairs = []
        for pair in plan['net_pairs']:
            require(set(pair) <= touched, 'Both nets must touch the selected seed')
            pair_set = set(pair)
            rows = []
            for component in graph['components']:
                if component['id'] in selected:
                    continue
                nets = {p['net'] for p in component['pins'] if p['net']}
                if not pair_set <= nets:
                    continue
                extra = sorted(nets - pair_set, key=utf16)
                empty = [p['id'] for p in component['pins'] if not p['net']]
                rows.append(dict(component=deepcopy(component),
                    topology='pair-only-export' if not extra and not empty else 'additional-or-unconnected-pins',
                    extra_nets=extra, unconnected_pin_ids=empty,
                    ownership='not-established', role='unknown', operating_conditions='unknown'))
            # Complete seed-net fanout remains visible even when results are empty.
            pairs.append(dict(nets=list(pair), candidates=rows, candidate_count=len(rows),
                pair_only_count=sum(r['topology'] == 'pair-only-export' for r in rows),
                seed_net_context=[deepcopy(n) for n in candidate['nets'] if n['name'] in pair_set]))
        result = dict(schema_version=1, kind='enet-peripheral-discovery-result',
            plan=deepcopy(plan), provenance=deepcopy(resolved['provenance']),
            seed_component_ids=sorted(selected, key=utf16), pairs=pairs,
            implementation={name:kb.file_digest(Path(__file__).with_name(name)) for name in
                ('module_peripheral_candidates.py', 'enet_module_store.py', 'enet_module.py',
                 'verify_jlceda_enet_v2.py', 'library_page_store.py')},
            assessment='topology-candidates-only', design_use='not-authorized',
            functional_completeness='not-established',
            limitations=['Exact exported net membership only; net names do not prove electrical continuity.',
                'Pair-only includes loads, protection and remote decoupling; not capacitor or regulator ownership recognition.',
                'No recursive selection, reference-circuit comparison, geometry, conditions, model or EDA write.',
                'No OS resource isolation or transactional file output.'])
        require(len(eb.encode(result)) <= MAX_OUTPUT, 'Peripheral output byte budget exceeded')
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True, type=Path)
    parser.add_argument('--plan', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--historical', action='store_true')
    args = parser.parse_args()
    try:
        root, output = em.d_path(args.root), em.d_path(args.output)
        require(not output.is_relative_to(root), 'Output must be outside authority store')
        require(not output.exists(), 'Output already exists')
        plan = strict_loads(em.limited_bytes(em.d_path(args.plan), MAX_PLAN).decode('utf-8'))
        result = build(root, plan, require_active=not args.historical)
        with output.open('xb') as stream:
            stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True, counts=[p['candidate_count'] for p in result['pairs']],
                              design_use=result['design_use'])))
    except (ValueError, OSError, KeyError, TypeError, RecursionError) as exc:
        print(json.dumps(dict(ok=False, error=type(exc).__name__, message=str(exc)[:512])))
        raise SystemExit(1) from None


if __name__ == '__main__': main()
