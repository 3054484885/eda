"""Replay declared wish corrections into provenance-bound candidate screening inputs.

Review identities are unauthenticated declarations. Exact quotes and numeric range
diagnostics never remove the complete original-wish guard or authorize engineering.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
from decimal import Decimal
import json
from pathlib import Path
import tempfile

import component_screen as cs
import evidence_base as eb
import kb
import module_evidence as me
import wish_candidate_store as store
import wish_candidates as wc
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import ROOT, require, strict_loads

SCHEMA = 'wish-requirement-review-v1.schema.json'
ROLE = 'wish-derived-requirements-v1'
MAX_BYTES = 4 * 1024 * 1024


def _implementation():
    names = ['scripts/wish_requirements.py', 'knowledge/schemas/' + SCHEMA]
    return {**store._implementation(), **{name: kb.file_digest(ROOT/name) for name in names}}


def _parse(payload):
    require(type(payload) is bytes and len(payload) <= MAX_BYTES, 'Review byte budget exceeded')
    value = strict_loads(payload.decode('utf-8'))
    def safe_float(token):
        require(len(token) <= 400, 'Review numeric token byte budget exceeded')
        require(Decimal(token) == Decimal(json.dumps(float(token), allow_nan=False)),
                'Review numeric precision would be lost; use a decimal string')
        return float(token)
    # Strict parsing above rejects duplicate keys/non-finite data. This additional
    # pass rejects numeric values whose decimal identity would change on archival.
    json.loads(payload.decode('utf-8'), parse_float=safe_float)
    me.schema(SCHEMA).validate(value)
    require(type(value['schema_version']) is int, 'Review version must be integer')
    wc.parse_response(eb.encode(value['corrected_response']))
    return value


def _corrected(plan, original, source):
    old = {claim['id']: claim for claim in original['claims']}
    corrected = plan['corrected_response']
    new = {claim['id']: claim for claim in corrected['claims']}
    ids = [item['claim_id'] for item in plan['decisions']]
    require(len(ids) == len(set(ids)) and set(ids) == set(old), 'Every original claim requires exactly one decision')
    require(corrected['questions'] == original['questions'], 'Original model questions must be preserved unchanged')
    assigned = set()
    origins = {}
    for decision in plan['decisions']:
        claim_id = decision['claim_id']
        require(decision['claim_sha256'] == eb.identity(old[claim_id]), 'Original claim hash mismatch')
        targets = decision['replacement_claim_ids']
        require(not assigned.intersection(targets), 'Replacement claim assigned more than once')
        require(set(targets) <= set(new), 'Replacement claim missing from corrected response')
        if decision['action'] == 'retain':
            require(targets == [claim_id] and eb.encode(new[claim_id]) == eb.encode(old[claim_id]),
                    'Retain must preserve exact original claim and identity')
        else:
            require(not set(targets).intersection(old), 'Replacement must use distinct new claim identities')
        for target in targets:
            origins[target] = dict(kind=decision['action'], original_claim_id=claim_id,
                                   original_claim_sha256=decision['claim_sha256'])
        assigned.update(targets)
    for claim in corrected['claims']:
        if claim['id'] not in assigned:
            require(claim['id'] not in old, 'Additional claim cannot reuse an original identity')
            origins[claim['id']] = dict(kind='additional', original_claim_id=None, original_claim_sha256=None)
        # New review declarations need a unique source anchor. Retained model mistakes
        # may keep absent/ambiguous quotes, but cannot become numeric criteria.
        if origins[claim['id']]['kind'] != 'retain':
            require(len(wc.occurrences(source, claim['quote'])) == 1, 'New corrected claim requires unique original-wish quote')
    return origins


def _projection(inspection, requirements_id, diagnostic_conditions):
    source = inspection['source_text']
    items = [deepcopy(inspection['requirements']['items'][0])]
    mapping = []
    assumptions = {item['claim_id']: item for item in diagnostic_conditions}
    require(len(assumptions) == len(diagnostic_conditions), 'Repeated diagnostic condition target')
    applied = set()
    for index, (claim, observation) in enumerate(zip(inspection['response']['claims'], inspection['observations'])):
        a = claim['assertion']
        numeric = (observation['source_anchor'] == 'unique' and not observation['representation_issues']
                   and a['kind'] == 'quantity' and a['parameter'] not in ('cost', 'pcb_layers')
                   and a['relation'] in ('exact', 'closed-range') and not a['conditions'])
        item_id = 'review-claim-' + str(index + 1)
        assumption = assumptions.get(claim['id'])
        if assumption is not None:
            require(numeric, 'Diagnostic conditions require an eligible unconditional numeric claim')
            applied.add(claim['id'])
        criterion = (dict(kind='range', parameter=a['parameter'],
                          requested=dict(lower=dict(value=a['values'][0], unit=a['unit']),
                                         upper=dict(value=a['values'][-1], unit=a['unit'])),
                          conditions=deepcopy(assumption['conditions']) if assumption is not None else {})
                     if numeric else dict(kind='unimplemented', domain='other', description=claim['quote']))
        items.append(dict(id=item_id, priority='required',
                          origin=dict(kind='system-assumption', text=claim['quote']), criterion=criterion))
        mapping.append(dict(requirement_id=item_id, claim_id=claim['id'],
                            projection='range-diagnostic-only' if numeric else 'unimplemented',
                            diagnostic_condition_assumption=deepcopy(assumption),
                            assumption_authentication='caller-declared-unverified'))
    require(applied == set(assumptions), 'Diagnostic condition target missing from corrected claims')
    return dict(schema_version=1, kind='product-requirements', requirements_id=requirements_id,
                product_intent=source, items=items), mapping


def _build(root, plan, kernel, require_active):
    _parse(eb.encode(plan))
    trusted = _implementation()
    kernel_hash = kb.file_digest(d_path(kernel))
    resolved = store.resolve_inspection(root, plan['inspection_record_id'], kernel, require_active=require_active)
    record, _ = eb.load_record(root, plan['inspection_record_id'])
    require(record['sha256'] == plan['inspection_sha256'], 'Review inspection hash mismatch')
    previous = resolved['inspection']['result']
    origins = _corrected(plan, previous['response'], previous['source_text'])
    corrected = wc.inspect_candidates(previous['source_text'], eb.encode(plan['corrected_response']),
                                      plan['requirements_id'], kernel)
    spec, mapping = _projection(corrected, plan['requirements_id'], plan['diagnostic_conditions'])
    cs.validate_requirements(eb.encode(spec), kernel)
    refs = [plan['inspection_record_id']] + [d['record_id'] for d in resolved['plan']['dependencies']]
    dependencies = store._dependencies(root, refs, require_active)
    require(kernel_hash == kb.file_digest(d_path(kernel)), 'Trusted kernel changed during review reconstruction')
    require(trusted == _implementation(), 'Review implementation changed during reconstruction')
    value = dict(schema_version=1, kind='wish-derived-requirements', review_plan=deepcopy(plan),
                 dependencies=dependencies, implementation=trusted, kernel_sha256=kernel_hash,
                 corrected_inspection=corrected, claim_origins=origins, projection_mapping=mapping,
                 requirements=spec, reviewer_authentication='caller-declared-unverified',
                 semantic_state='not-evaluated', assessment='candidate-unreviewed',
                 engineering_authorized=False, selection_decision='not-made')
    require(len(eb.encode(value)) <= MAX_BYTES, 'Derived requirements byte budget exceeded')
    return value


def _uri(requirements_id):
    return 'wish-derived-requirements://' + requirements_id


def _record(root, record_id, value):
    record, _ = eb.load_record(root, record_id)
    require(record['kind'] == 'pipeline-run' and record.get('metadata') == {'role': ROLE}, 'Wrong derived requirements role')
    require(record['source_uri'] == _uri(value['review_plan']['requirements_id']), 'Wrong derived requirements URI')
    require(record.get('derived_from') == value['review_plan']['inspection_record_id'], 'Wrong inspection parent')
    require(record['license'] == me.COMPOSITE_LICENSE, 'Wrong derived requirements license')
    require(record['status'] == 'unverified' and record['filename'] == 'requirements.json', 'Wrong derived requirements status or filename')
    require(record.get('supersedes', []) == [], 'Derived requirements identity is single assignment')
    return record


def import_review(root, plan_path, kernel):
    root, plan_path, kernel = d_path(root), d_path(plan_path), d_path(kernel)
    eb.require_write_scope(root)
    plan = _parse(limited_bytes(plan_path, MAX_BYTES))
    with tempfile.TemporaryDirectory() as temporary:
        path = d_path(temporary)/'requirements.json'
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                value = _build(root, plan, kernel, True)
                by_id, _, _ = store._records(root)
                matches = [r for r in by_id.values() if r['source_uri'] == _uri(plan['requirements_id'])]
                if matches:
                    require(len(matches) == 1, 'Conflicting derived requirements identities')
                    existing = resolve_requirements(root, matches[0]['record_id'], kernel)
                    require(eb.encode(existing['derived_requirements']) == eb.encode(value),
                            'Derived requirements ID already assigned; use a new requirements_id')
                    return dict(record_id=matches[0]['record_id'], assessment='candidate-unreviewed',
                                engineering_authorized=False, indexes='rebuild-required')
            path.write_bytes(eb.encode(value))
            record_id = kb._add(root, path, _uri(plan['requirements_id']), kind='pipeline-run',
                                derived_from=plan['inspection_record_id'], license=me.COMPOSITE_LICENSE,
                                metadata={'role': ROLE})
    return dict(record_id=record_id, assessment='candidate-unreviewed', engineering_authorized=False,
                indexes='rebuild-required')


def resolve_requirements(root, record_id, kernel, *, require_active=True):
    root, kernel = me.policy(root, require_active), d_path(kernel)
    with eb.verification_scope(root):
        dependencies = store._dependencies(root, [record_id], require_active)
        _, path = eb.load_record(root, record_id)
        payload = limited_bytes(path, MAX_BYTES)
        stored = strict_loads(payload.decode('utf-8'))
        require(type(stored) is dict and type(stored.get('schema_version')) is int and
                stored['schema_version'] == 1 and stored.get('kind') == 'wish-derived-requirements',
                'Wrong derived requirements contract')
        _record(root, record_id, stored)
        expected = _build(root, stored['review_plan'], kernel, require_active)
        require(payload == eb.encode(expected), 'Derived requirements differ from authoritative review reconstruction')
        _, active, _ = store._records(root)
        return deepcopy(dict(derived_requirements=stored,
                             provenance=dict(record_id=record_id, historical_access=not require_active,
                                             active=all(d['record_id'] in active for d in dependencies + stored['dependencies']))))


def screen_requirements(root, record_id, screen_id, packet_ids, kernel, *, require_active=True, version=2):
    root, kernel = me.policy(root, require_active), d_path(kernel)
    require(type(version) is int and version in (1, 2), 'Unsupported explicit screening version')
    store._id(screen_id)
    require(type(packet_ids) is list and len(packet_ids) <= cs.MAX_PACKETS and
            all(type(rid) is str for rid in packet_ids) and packet_ids == sorted(set(packet_ids)),
            'Packet references must be sorted, unique and within budget')
    with eb.verification_scope(root):
        resolved = resolve_requirements(root, record_id, kernel, require_active=require_active)
        derived = resolved['derived_requirements']
        kernel_hash = kb.file_digest(kernel)
        require(kernel_hash == derived['kernel_sha256'], 'Screen kernel differs from reviewed requirement kernel')
        candidates, dependencies = cs.screen_candidates(root, screen_id, packet_ids, derived['requirements'],
                                                        kernel, require_active, version=version)
        states = [me.resolve_packet(root, pid, require_active=require_active)['provenance'] for pid in packet_ids]
        require(kernel_hash == kb.file_digest(kernel), 'Trusted kernel changed during screening')
        return deepcopy(dict(schema_version=1, kind='wish-requirement-screen', screen_id=screen_id,
                             screening_version=version, requirements_record_id=record_id,
                             requirements_sha256=eb.load_record(root, record_id)[0]['sha256'],
                             derived_requirements=derived, requirement_provenance=resolved['provenance'],
                             packet_record_ids=packet_ids, packet_dependencies=dependencies, packet_states=states,
                             candidates=candidates, shortlist=[], selection_decision='not-made',
                             semantic_state='not-evaluated', assessment='candidate-unreviewed', engineering_authorized=False,
                             provenance=dict(active=resolved['provenance']['active'] and all(s['active'] for s in states),
                                             historical_access=not require_active),
                             persistence='returned-diagnostic-not-archived', pool_completeness='not-certified'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--kernel', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    p = commands.add_parser('import-review'); p.add_argument('--plan', type=Path, required=True)
    for name in ('resolve', 'screen'):
        p = commands.add_parser(name)
        p.add_argument('--record', required=True)
        p.add_argument('--historical', action='store_true')
        if name == 'screen':
            p.add_argument('--screen-id', required=True)
            p.add_argument('--packet', action='append', default=[])
            p.add_argument('--screen-version', type=int, choices=(1, 2), default=2)
    args = parser.parse_args()
    if args.command == 'import-review':
        value = import_review(args.root, args.plan, args.kernel)
    elif args.command == 'resolve':
        value = resolve_requirements(args.root, args.record, args.kernel, require_active=not args.historical)
    else:
        value = screen_requirements(args.root, args.record, args.screen_id, args.packet, args.kernel,
                                    require_active=not args.historical, version=args.screen_version)
    print(json.dumps(value, ensure_ascii=True, allow_nan=False))


if __name__ == '__main__':
    main()
