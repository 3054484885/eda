"""Reconstruct explicit SPICE-model/datasheet associations from immutable evidence.

This module never executes models or declares pin mapping engineering verified.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import tempfile

import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes
from module_evidence import COMPOSITE_LICENSE, policy, schema
from verify_jlceda_probe import require, same_json, strict_loads
from spice_model_inventory import build_inventory

MAX_PLAN = 1024 * 1024
MAX_PACKET = 16 * 1024 * 1024
MAX_MODEL = 2 * 1024 * 1024
MAX_ASSERTION_INPUTS = 32 * 1024 * 1024
LIMITS = [
    'Model-port to physical-pin correspondence and target MPN applicability are caller declarations.',
    'Lexical port references do not establish electrical modeling, pin function, or NC.',
    'Quotes and exact field identities establish traceability, not semantic or human verification.',
    'Model revision, claimed simulator and datasheet revision are separate source claims.',
    'No model execution, simulator compatibility, operating-condition compatibility or engineering acceptance.',
]


def _build(root, plan_bytes, require_active):
    require(type(plan_bytes) is bytes and len(plan_bytes) <= MAX_PLAN, 'Invalid plan or byte budget')
    plan = strict_loads(plan_bytes.decode('utf-8'))
    schema('spice-model-evidence-plan-v1.schema.json').validate(plan)
    require(type(plan['schema_version']) is int, 'Version must be integer')
    records = eb.verified_records(root)
    by_id = {r['record_id']: r for r in records}
    active = {r['record_id'] for r in eb.active_records(records)}
    excluded = kb.evaluation_record_ids(records)
    dependencies = set()

    def depend(record_id):
        trail = set()
        current = record_id
        while current is not None:
            require(current in by_id and current not in excluded, 'Missing or evaluation-excluded dependency')
            require(current not in trail, 'Dependency cycle')
            require(not require_active or current in active, 'Dependency superseded; explicit history required')
            dependencies.add(current)
            trail.add(current)
            current = by_id[current].get('derived_from')

    model_id = plan['model_record_id']
    depend(model_id)
    model_record, model_path = eb.load_record(root, model_id)
    require(model_record['kind'] == 'pipeline-run', 'Model must be non-searchable pipeline-run evidence')
    model_bytes = limited_bytes(model_path, MAX_MODEL)
    inventory = build_inventory(model_bytes, plan['encoding'])
    require(len(eb.encode(inventory)) <= MAX_PACKET, 'Inventory exceeds packet byte budget')
    matches = [s for s in inventory['subcircuits'] if s['name'] == plan['subcircuit']]
    require(len(matches) == 1, 'Exact, unique subcircuit identity required')
    selected = matches[0]
    issues = []

    def issue(code, **details):
        issues.append(dict(code=code, **details))

    if inventory['summary']['inventory'] != 'complete':
        issue('model-inventory-requires-review', inventory_state=inventory['summary']['inventory'])
    # Span/quote checks preserve declared values; no inferred model revision.
    lines = model_bytes.decode(plan['encoding'], errors='strict').splitlines()
    claims, seen_claims = [], set()
    for claim in plan['model_claims']:
        require(claim['field'] not in seen_claims, 'Duplicate model claim field')
        seen_claims.add(claim['field'])
        start, end = claim['line_start'], claim['line_end']
        require(type(start) is int and type(end) is int and 1 <= start <= end <= len(lines), 'Invalid model claim lines')
        span = '\n'.join(lines[start-1:end])
        require(claim['quote'] in span and claim['value'] in claim['quote'], 'Model claim must occur in selected source lines/quote')
        claims.append(dict(claim, source_span_sha256=hashlib.sha256(span.encode('utf-8')).hexdigest(),
                           support='literal-presence-only', authentication='unverified'))
    claim_values = {c['field']: c['value'] for c in claims}
    part = claim_values.get('part')
    if part is None:
        issue('model-part-unknown')
    elif part != plan['device']['mpn']:
        issue('model-part-not-exact-target-mpn', model_part=part, target_mpn=plan['device']['mpn'])
    for name in ('revision', 'simulator', 'analysis', 'datasheet_revision'):
        if name not in claim_values:
            issue('model-claim-unknown', field=name)
    if 'datasheet_revision' in claim_values and claim_values['datasheet_revision'] != plan['device']['document_revision']:
        issue('model-datasheet-revision-differs', model_value=claim_values['datasheet_revision'], target_value=plan['device']['document_revision'])

    assertion_sets = {}
    assertion_bytes = 0
    unit_bytes = 0
    def field_unit(ref):
        nonlocal assertion_bytes, unit_bytes
        fid, index = ref['field_record_id'], ref['field_index']
        require(type(index) is int, 'Field index must be integer')
        depend(fid)
        record, path = eb.load_record(root, fid)
        require(record['kind'] == 'field-assertions', 'Expected field assertions')
        if fid not in assertion_sets:
            raw = limited_bytes(path, MAX_PACKET)
            assertion_bytes += len(raw)
            require(assertion_bytes <= MAX_ASSERTION_INPUTS, 'Cumulative assertion input byte budget exceeded')
            assertions = strict_loads(raw.decode('utf-8'))
            require(type(assertions.get('schema_version')) is int and assertions['schema_version'] in (2, 3), 'Only field v2/v3 supported')
            eb.validate_assertions(root, assertions)
            assertion_sets[fid] = assertions
        assertions = assertion_sets[fid]
        require(index < len(assertions['fields']), 'Field index out of range')
        unit = eb.make_field_unit_v2(root, record, assertions, assertions['fields'][index])
        unit_bytes += len(eb.encode(unit))
        require(unit_bytes <= MAX_PACKET, 'Cumulative field unit byte budget exceeded')
        depend(unit['source_record_id'])
        for support in unit['supports']:
            depend(support['structure_record_id'])
            depend(support['source_record_id'])
            if support.get('preview_record_id'):
                depend(support['preview_record_id'])
        entity = unit['field']['entity']
        comparisons = {key: ('exact' if entity.get(key) == value else 'unknown' if entity.get(key) is None else 'conflict')
                       for key, value in plan['device'].items()}
        if any(v != 'exact' for v in comparisons.values()):
            issue('datasheet-identity-unresolved', reference=ref, comparisons=comparisons)
        if unit['field']['value_state'] != 'known':
            issue('datasheet-field-not-known', reference=ref, value_state=unit['field']['value_state'])
        if unit['semantic_check']['state'] in ('contradicted', 'unknown'):
            issue('datasheet-field-semantic-diagnostic', reference=ref, state=unit['semantic_check']['state'])
        return dict(reference=ref, field_unit=unit, identity_comparison=comparisons)

    expected_ports = [p['name'] for p in selected['ports']]
    requested = [p['model_port'] for p in plan['ports']]
    require(len(set(requested)) == len(requested) and set(requested) == set(expected_ports), 'Explicit exactly-once coverage of every model port required')
    links = {p['model_port']: p for p in plan['ports']}
    ports, physical_pins = [], {}
    for port in selected['ports']:
        link = links[port['name']]
        binding = None
        if link['datasheet_field'] is None:
            issue('model-port-pin-unknown', model_port=port['name'])
        else:
            binding = field_unit(link['datasheet_field'])
            field = binding['field_unit']['field']
            require(field['field'] == 'pin_name' and field['category'] == 'pin', 'Port link requires pin_name/category pin')
            pin = field['entity'].get('pin')
            if not isinstance(pin, str) or not pin.strip():
                issue('physical-pin-identity-unknown', model_port=port['name'])
            else:
                physical_pins.setdefault(pin, []).append(port['name'])
        if not port['lexical_body_reference']:
            issue('model-port-lexically-unreferenced', model_port=port['name'])
        ports.append(dict(model_port=port, declaration=link, binding=binding,
                          correspondence='caller-declared-unverified' if binding else 'unknown'))
    for pin, model_ports in physical_pins.items():
        if len(model_ports) > 1:
            issue('multiple-model-ports-same-physical-pin', pin=pin, model_ports=model_ports)
    operating, seen_refs = [], set()
    for ref in plan['operating_fields']:
        key = (ref['field_record_id'], ref['field_index'])
        require(key not in seen_refs, 'Duplicate operating field reference')
        seen_refs.add(key)
        operating.append(field_unit(ref))
    if not operating:
        issue('operating-evidence-not-supplied')
    packet = dict(schema_version=1, kind='spice-model-evidence-packet',
                  plan_sha256=hashlib.sha256(plan_bytes).hexdigest(), model_record_id=model_id,
                  device=plan['device'], selected_subcircuit=selected['name'], inventory=inventory,
                  model_claims=claims, ports=ports, operating_fields=operating, issues=issues,
                  dependencies=[{k: by_id[rid][k] for k in ('record_id', 'sha256', 'kind', 'source_uri', 'license')}
                                for rid in sorted(dependencies)],
                  summary=dict(association='rejected' if inventory['summary']['inventory'] == 'rejected' else
                               'requires-review' if issues else 'traceable-candidate',
                               mapping_verification='not-run', condition_compatibility='not-evaluated',
                               simulator_compatibility='unknown', execution='not-run', engineering='unverified'),
                  limits=LIMITS.copy())
    require(len(eb.encode(packet)) <= MAX_PACKET, 'Reconstructed packet exceeds byte budget')
    return packet


def build_packet(root, plan_bytes, *, require_active=True):
    root = policy(root, require_active)
    with eb.verification_scope(root):
        return deepcopy(_build(root, plan_bytes, require_active))


def import_packet(root, plan_path):
    root, path = d_path(root), d_path(plan_path)
    eb.require_write_scope(root)
    plan_bytes = limited_bytes(path, MAX_PLAN)
    with tempfile.TemporaryDirectory() as temporary:
        folder = d_path(temporary)
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                packet = _build(root, plan_bytes, True)
            plan_file, packet_file = folder/'plan.json', folder/'packet.json'
            plan_file.write_bytes(plan_bytes)
            packet_file.write_bytes(eb.encode(packet))
            plan = strict_loads(plan_bytes.decode('utf-8'))
            plan_id = kb._add(root, plan_file, 'spice-model-plan://' + plan['binding_id'], kind='pipeline-run',
                              derived_from=plan['model_record_id'], license=COMPOSITE_LICENSE,
                              metadata={'role': 'spice-model-evidence-plan-v1'})
            packet_id = kb._add(root, packet_file, 'spice-model-packet://' + plan_id, kind='pipeline-run',
                                derived_from=plan_id, license=COMPOSITE_LICENSE,
                                metadata={'role': 'spice-model-evidence-packet-v1'})
    return dict(plan_record_id=plan_id, packet_record_id=packet_id,
                summary=packet['summary'], indexes='rebuild-required')


def resolve_packet(root, record_id, *, require_active=True):
    root = policy(root, require_active)
    with eb.verification_scope(root):
        records = eb.verified_records(root)
        active = {r['record_id'] for r in eb.active_records(records)}
        excluded = kb.evaluation_record_ids(records)
        record, path = eb.load_record(root, record_id)
        require(record['kind'] == 'pipeline-run' and record.get('metadata') == {'role': 'spice-model-evidence-packet-v1'}, 'Wrong packet role')
        plan_id = record.get('derived_from')
        require(plan_id is not None, 'Missing plan parent')
        parent, plan_path = eb.load_record(root, plan_id)
        require(parent['kind'] == 'pipeline-run' and parent.get('metadata') == {'role': 'spice-model-evidence-plan-v1'}, 'Wrong plan role')
        require(record['license'] == parent['license'] == COMPOSITE_LICENSE, 'Wrong composite license')
        require(not ({record_id, plan_id} & excluded), 'Evaluation-excluded packet/plan')
        require(not require_active or {record_id, plan_id} <= active, 'Packet/plan superseded; explicit history required')
        plan_bytes = limited_bytes(plan_path, MAX_PLAN)
        packet = strict_loads(limited_bytes(path, MAX_PACKET).decode('utf-8'))
        expected = _build(root, plan_bytes, require_active)
        require(parent.get('derived_from') == expected['model_record_id'], 'Plan model parent mismatch')
        require(same_json(packet, expected), 'Packet differs from authoritative reconstruction')
        dependencies_active = all(d['record_id'] in active for d in packet['dependencies'])
        return deepcopy(dict(packet=packet, provenance=dict(packet_record_id=record_id, plan_record_id=plan_id,
                    dependencies_active=dependencies_active, active={record_id, plan_id} <= active and dependencies_active,
                    historical_access=not require_active)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('build', 'import'):
        command = commands.add_parser(name)
        command.add_argument('--plan', type=Path, required=True)
    command = commands.add_parser('resolve')
    command.add_argument('--record', required=True)
    command.add_argument('--historical', action='store_true')
    args = parser.parse_args()
    if args.command == 'build':
        result = build_packet(args.root, limited_bytes(d_path(args.plan), MAX_PLAN))
    elif args.command == 'import':
        result = import_packet(args.root, args.plan)
    else:
        result = resolve_packet(args.root, args.record, require_active=not args.historical)
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))


if __name__ == '__main__':
    main()
