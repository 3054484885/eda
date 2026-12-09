"""Associate explicit module components with authoritative datasheet fields; no design approval."""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import tempfile

from jsonschema import Draft202012Validator

import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes, MAX_REPORT_BYTES, resolve_candidate
from verify_jlceda_enet import utf16
from verify_jlceda_probe import ROOT, require, same_json, strict_loads

COMPOSITE_LICENSE = 'LicenseRef-Composite-See-Dependencies'
LIMITS = [
    'Explicit property selectors and field references are caller declarations, not automatic recognition.',
    'Exact strings establish association consistency only; property semantics and manufacturer identity are not authenticated.',
    'Export pin identity equality does not establish a physical pin-to-pad mapping.',
    'Field categories, conditions, uncertainty and unauthenticated review are preserved, not evaluated as module operating limits.',
    'No functional completeness, design reuse approval, simulation, ERC/DRC or host persistence acceptance.',
]


def schema(name):
    return Draft202012Validator(strict_loads((ROOT/'knowledge/schemas'/name).read_text('utf-8')))


def policy(root, require_active):
    root = d_path(root)
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    return root


def _build(root, plan_bytes, require_active):
    require(type(plan_bytes) is bytes and len(plan_bytes) <= MAX_REPORT_BYTES, 'Plan byte budget exceeded or invalid bytes')
    plan = strict_loads(plan_bytes.decode('utf-8'))
    version=plan.get('schema_version')
    require(type(version) is int and version in (1,2,3,4), 'Unsupported module evidence plan version')
    schema(f'module-evidence-plan-v{version}.schema.json').validate(plan)
    require(type(plan['schema_version']) is int, 'Plan version must be an integer')
    require(plan['binding_id'].strip(), 'Blank binding identity')
    records = eb.verified_records(root)
    by_id = {r['record_id']: r for r in records}
    active = {r['record_id'] for r in eb.active_records(records)}
    excluded = kb.evaluation_record_ids(records)
    dependency_ids = set()

    def depend(record_id):
        trail = set()
        current = record_id
        while current is not None:
            require(current in by_id and current not in excluded, 'Missing or evaluation-excluded dependency')
            require(current not in trail, 'Dependency cycle')
            require(not require_active or current in active, 'Dependency superseded; history requires explicit access: ' + current)
            trail.add(current)
            dependency_ids.add(current)
            current = by_id[current].get('derived_from')

    depend(plan['candidate_record_id'])
    resolved = resolve_candidate(root, plan['candidate_record_id'], require_active=require_active)
    candidate = resolved['candidate']
    components = {c['id']: c for c in candidate['components']}
    associations, seen, assertion_sets = [], set(), {}
    for link in plan['links']:
        require(type(link['field_index']) is int, 'Field index must be an integer, not boolean')
        target = (link['component_id'], link['pin_id'], link['field_record_id'], link['field_index'])
        require(target not in seen, 'Duplicate association target')
        seen.add(target)
        require(link['component_id'] in components, 'Association requires a selected module component')
        component = components[link['component_id']]
        if link['pin_id'] is not None:
            require(any(p['id'] == link['pin_id'] for p in component['pins']), 'Unknown selected export pin')
        fid = link['field_record_id']
        depend(fid)
        record, path = eb.load_record(root, fid)
        require(record['kind'] == 'field-assertions', 'Association requires field-assertions record')
        if fid not in assertion_sets:
            assertions = strict_loads(limited_bytes(path, MAX_REPORT_BYTES).decode('utf-8'))
            require(type(assertions.get('schema_version')) is int and assertions['schema_version'] in (2, 3, 4), 'Only field assertions v2/v3/v4 supported')
            eb.validate_assertions(root, assertions)
            assertion_sets[fid] = assertions
        assertions = assertion_sets[fid]
        require(link['field_index'] < len(assertions['fields']), 'Field index out of range')
        field = assertions['fields'][link['field_index']]
        unit = eb.make_field_unit_v2(root, record, assertions, field)
        depend(unit['source_record_id'])
        for support in unit['supports']:
            if support.get('preview_record_id'):
                depend(support['preview_record_id'])
        comparison = {}
        for key in ('manufacturer', 'mpn', 'package'):
            selector = link['identity_properties'][key]
            raw = component['props'].get(selector) if selector is not None else None
            expected = field['entity'][key]
            known = isinstance(raw, str) and bool(raw.strip()) and isinstance(expected, str) and bool(expected.strip())
            state = ('exact' if raw == expected else 'mismatch') if known else 'unknown'
            comparison[key] = dict(property_key=selector, property_present=selector is not None and selector in component['props'],
                                   export_value=raw, field_value=expected, state=state)
        target_pin, field_pin = link['pin_id'], field['entity'].get('pin')
        pin_state = ('not-requested' if field_pin is None else 'unknown') if target_pin is None else (
            'unknown' if field_pin is None else ('exact' if target_pin == field_pin else 'mismatch'))
        states = [c['state'] for c in comparison.values()] + [pin_state]
        state = 'identity-conflict' if 'mismatch' in states else (
            'identity-unresolved' if 'unknown' in states else 'exact-identities')
        association=dict(link=link, identity_comparison=comparison,
                                 pin_comparison=dict(export_pin=target_pin, field_pin=field_pin, state=pin_state),
                                 association_state=state, field_unit=unit)
        if version in (2,3):
            proposal_id=link['pin_proposal_record_id']
            guard=dict(state='not-applicable',proposal_record_id=proposal_id,completeness='unavailable',
                       row_states=[],reasons=[],design_use='not-authorized')
            is_pin=field['category']=='pin' or field['entity'].get('pin') is not None
            if proposal_id is not None:
                require(is_pin, 'Pin report can only bind a pin field')
                depend(proposal_id)
                proposal_record,proposal_path=eb.load_record(root,proposal_id)
                require(proposal_record['kind']=='pipeline-run','Pin report must be a pipeline-run')
                proposal_value=eb.read_json(proposal_path)
                require(type(proposal_value) is dict,'Pin report must be a JSON object')
                adapter=proposal_value.get('adapter')
                if version==2:
                    require(adapter=='interpreted-pin-table-v1','Plan v2 requires interpreted pin report')
                    import interpreted_pins
                    expected,report=interpreted_pins.resolve_proposal(root,proposal_id)
                else:
                    require(adapter=='explicit-package-pin-table-v1','Plan v3 requires exact package-column pin report')
                    import package_pins
                    expected,report=package_pins.resolve_proposal(root,proposal_id)
                require(same_json(assertions,expected), 'Field set differs from complete pin proposal payload')
                row_states=[dict(page=t['page'],block_id=t['block_id'],row=r['row'],state=r['state'])
                            for t in report['tables'] for r in t['rows']]
                if version==3:
                    row_states=[dict(page=t['page'],block_id=t['block_id'],row=r['row'],state=r['state'])
                                for t in report['tables'] if t['state']=='selected' for r in t['rows']]
                guard.update(state='bound-candidate',completeness=report['completeness'],row_states=row_states)
                guard['reasons'].append('pin-map-incomplete')
                if any(r['state']!='candidate' for r in guard['row_states']):
                    guard['reasons'].append('unresolved-body-rows')
            elif is_pin:
                guard.update(state='missing-report')
                guard['reasons'].append('missing-pin-report')
            if is_pin:
                if state!='exact-identities':guard['reasons'].append(state)
                if field['value_state']!='known':guard['reasons'].append('field-not-known')
                guard['reasons'].append('candidate-not-engineering-verified')
            association['pin_consumption']=guard
        associations.append(association)
    native_associations = []
    if version == 4:
        import pinout_scope
        native_seen, reports = set(), {}
        for link in plan['native_pinouts']:
            cid, rid = link['component_id'], link['scope_record_id']
            require(cid in components, 'Native pinout requires a selected module component')
            require((cid, rid) not in native_seen, 'Duplicate native pinout association')
            native_seen.add((cid, rid))
            depend(rid)
            if rid not in reports:
                reports[rid] = pinout_scope.resolve(root, rid)
            report = reports[rid]
            # Full replay checks the provider's native bytes, structure and scope.
            # Include explicit non-linear references as well as derived_from ancestry.
            for parent in (report['pinout_record_id'], report['source_record_id'],
                           report['pinout']['structure_record_id']):
                depend(parent)
            component, scope = components[cid], report['scope']
            comparison = {}
            for key, labels in (('mpn', scope['device_labels']),
                                ('package', [scope['package']['label']] if scope['package']['label'] else [])):
                selector = link['identity_properties'][key]
                raw = component['props'].get(selector) if selector is not None else None
                known = isinstance(raw, str) and bool(raw.strip()) and bool(labels)
                state = ('literal-match' if raw in labels else 'literal-difference') if known else 'unknown'
                comparison[key] = dict(property_key=selector,
                                       property_present=selector is not None and selector in component['props'],
                                       export_value=raw, source_labels=labels, state=state)
            pins, represented = [], set()
            for pin in component['pins']:
                indices = [i for i, row in enumerate(scope['inventory']) if row['number'] == pin['number']]
                represented.update(indices)
                state = 'number-not-observed'
                if len(indices) > 1:
                    state = 'ambiguous-number'
                elif indices:
                    row = scope['inventory'][indices[0]]
                    if row['state'] not in ('geometry-candidate', 'pad-caption-label-candidate'):
                        state = 'source-row-unresolved'
                    else:
                        state = 'literal-match' if row['name'] == pin['name'] else 'name-difference'
                pins.append(dict(export_pin_id=pin['id'], export_number=pin['number'],
                                 export_name=pin['name'], inventory_indices=indices, state=state))
            native_associations.append(dict(link=link, report=report, identity_comparison=comparison,
                pin_comparisons=pins, unrepresented_inventory_indices=[i for i in range(len(scope['inventory'])) if i not in represented],
                state='candidate-unreviewed', applicability='not-evaluated', design_use='not-authorized'))
    linked = {a['link']['component_id'] for a in associations + native_associations}
    packet = dict(schema_version=version, kind='module-evidence-packet',
                  source_plan_sha256=hashlib.sha256(plan_bytes).hexdigest(), candidate_record_id=plan['candidate_record_id'],
                  candidate_source_report_sha256=candidate['source_report_sha256'], associations=associations,
                  dependencies=[{k: by_id[rid][k] for k in ('record_id', 'sha256', 'kind', 'source_uri', 'license')} for rid in sorted(dependency_ids)],
                  coverage=dict(selected_component_ids=sorted(components, key=utf16), linked_component_ids=sorted(linked, key=utf16),
                                unlinked_component_ids=sorted(set(components)-linked, key=utf16)),
                  assessment='candidate-unreviewed', operating_condition_compatibility='not-evaluated',
                  physical_pin_verification='not-run', electrical_verification='not-run', limits=LIMITS.copy())
    if version == 4:
        packet['native_pinout_associations'] = native_associations
        packet['limits'] += [
            'Native diagram and export comparisons are literal observations, not order applicability or physical mapping.',
            'No suffix expansion, package alias inference or NC connection permission; unresolved provider rows remain visible.',
            'Historical module access does not bypass the native provider active-source replay policy.',
        ]
    schema(f'module-evidence-packet-v{version}.schema.json').validate(packet)
    require(len(eb.encode(packet)) <= MAX_REPORT_BYTES, 'Reconstructed packet exceeds byte budget')
    return packet


def build_packet(root, plan_bytes, *, require_active=True):
    root = policy(root, require_active)
    with eb.verification_scope(root):
        return deepcopy(_build(root, plan_bytes, require_active))


def import_packet(root, plan_path):
    root, path = d_path(root), d_path(plan_path)
    eb.require_write_scope(root)
    plan_bytes = limited_bytes(path, MAX_REPORT_BYTES)
    # Read and build while holding the same store lock as the following writes.
    with tempfile.TemporaryDirectory() as temporary:
        folder = d_path(temporary)
        plan_file, packet_file = folder/'plan.json', folder/'packet.json'
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                packet = _build(root, plan_bytes, True)
                plan = strict_loads(plan_bytes.decode('utf-8'))
            plan_file.write_bytes(plan_bytes)
            packet_file.write_bytes(eb.encode(packet))
            plan_id = kb._add(root, plan_file, 'module-evidence-plan://' + plan['binding_id'], kind='pipeline-run',
                              derived_from=plan['candidate_record_id'], license=COMPOSITE_LICENSE,
                              metadata={'role': f'module-evidence-plan-v{plan["schema_version"]}'})
            packet_id = kb._add(root, packet_file, 'module-evidence-packet://' + plan_id, kind='pipeline-run',
                                derived_from=plan_id, license=COMPOSITE_LICENSE, metadata={'role': f'module-evidence-packet-v{plan["schema_version"]}'})
    return dict(plan_record_id=plan_id, packet_record_id=packet_id, assessment='candidate-unreviewed', indexes='rebuild-required')


def resolve_packet(root, record_id, *, require_active=True):
    root = policy(root, require_active)
    with eb.verification_scope(root):
        records = eb.verified_records(root)
        active = {r['record_id'] for r in eb.active_records(records)}
        excluded = kb.evaluation_record_ids(records)
        record, path = eb.load_record(root, record_id)
        require(record['kind'] == 'pipeline-run' and record.get('metadata') in
                ({'role': f'module-evidence-packet-v{v}'} for v in (1,2,3,4)), 'Wrong packet role')
        version=int(record['metadata']['role'][-1])
        plan_id = record.get('derived_from')
        require(plan_id is not None, 'Missing plan parent')
        parent, plan_path = eb.load_record(root, plan_id)
        require(parent['kind'] == 'pipeline-run' and parent.get('metadata') == {'role': f'module-evidence-plan-v{version}'}, 'Wrong plan role')
        require(record['license'] == parent['license'] == COMPOSITE_LICENSE, 'Wrong composite license declaration')
        require(not ({record_id, plan_id} & excluded), 'Evaluation-excluded packet or plan')
        require(not require_active or {record_id, plan_id} <= active, 'Packet or plan superseded; history requires explicit access')
        plan_bytes = limited_bytes(plan_path, MAX_REPORT_BYTES)
        packet = strict_loads(limited_bytes(path, MAX_REPORT_BYTES).decode('utf-8'))
        expected = _build(root, plan_bytes, require_active)
        require(expected['schema_version']==version, 'Packet role/version mismatch')
        require(parent.get('derived_from') == expected['candidate_record_id'], 'Plan candidate parent mismatch')
        require(same_json(packet, expected), 'Packet differs from authoritative evidence reconstruction')
        deps_active = all(d['record_id'] in active for d in packet['dependencies'])
        return deepcopy(dict(packet=packet, provenance=dict(packet_record_id=record_id, plan_record_id=plan_id,
                    active=record_id in active and plan_id in active and deps_active,
                    dependency_states=[dict(record_id=d['record_id'], active=d['record_id'] in active) for d in packet['dependencies']],
                    dependencies_active=deps_active, historical_access=not require_active)))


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
    root = d_path(args.root)
    if args.command == 'build':
        result = build_packet(root, limited_bytes(d_path(args.plan), MAX_REPORT_BYTES))
    elif args.command == 'import':
        result = import_packet(root, args.plan)
    else:
        result = resolve_packet(root, args.record, require_active=not args.historical)
    print(json.dumps(result, ensure_ascii=True))


if __name__ == '__main__':
    main()
