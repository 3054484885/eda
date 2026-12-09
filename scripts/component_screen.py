"""Discover local module evidence and screen frozen candidates against declared requirements."""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import tempfile

import evidence_base as eb
import kb
import module_evidence as me
import range_constraints as rc
from enet_module_store import d_path, limited_bytes, MAX_REPORT_BYTES
from verify_jlceda_probe import require, same_json, strict_loads

REQUIREMENTS_ROLE = 'product-requirements-v1'
SCREEN_ROLE = 'component-screen-result-v1'
PACKET_ROLE = 'module-evidence-packet-v1'
MAX_PACKETS = 32
MAX_COMPONENTS = 64
LIMITS = [
    'Structured requirements and parameter names are caller declarations, not automatic natural-language understanding.',
    'Local discovery enumerates archived R7 packets; it does not search online communities or manufacturer catalogs.',
    'Archived screening covers only the frozen input pool; completeness is not certified for the historic store or the open world.',
    'Exact parameter suffix binding is a lexical convention, not proof of parameter or circuit function semantics.',
    'Duplicate bound associations remain ambiguous; no first-result choice or score hides missing evidence.',
    'Range-covered means all declared required range checks are covered, not functional, procurement or engineering approval.',
    'Unimplemented hard requirements block the provisional range shortlist; preferences cannot cancel hard failures.',
    'No chip selection decision, cost optimization, lock enforcement, simulation, EDA write or physical pin-pad mapping.',
]


def validate_requirements(payload, kernel):
    require(type(payload) is bytes and len(payload) <= MAX_REPORT_BYTES, 'Invalid requirements byte budget')
    spec = strict_loads(payload.decode('utf-8'))
    me.schema('product-requirements-v1.schema.json').validate(spec)
    require(type(spec['schema_version']) is int, 'Requirements version must be integer')
    seen, checks = set(), []
    for item in spec['items']:
        require(item['id'] not in seen, 'Duplicate requirement ID')
        seen.add(item['id'])
        if item['origin']['kind'] == 'user-declaration':
            require(item['origin']['text'] in spec['product_intent'], 'User declaration quote absent from product intent')
        criterion = item['criterion']
        if criterion['kind'] == 'range':
            calculation = rc.invoke_kernel(kernel, dict(schema_version=1, request_id=item['id'],
                requested=criterion['requested'], available=dict(lower=None, upper=None)))
            require(calculation['response']['status'] == 'indeterminate',
                    'Invalid requirement interval: ' + item['id'] + ': ' + ','.join(calculation['response']['reason_codes']))
            checks.append(dict(requirement_id=item['id'], calculation=calculation))
    return spec, checks


def import_requirements(root, path, kernel):
    root, path = d_path(root), d_path(path)
    eb.require_write_scope(root)
    spec, _ = validate_requirements(limited_bytes(path, MAX_REPORT_BYTES), kernel)
    with tempfile.TemporaryDirectory() as tmp:
        source = d_path(tmp)/'requirements.json'
        source.write_bytes(eb.encode(spec))
        record_id = kb.add(root, source, 'product-requirements://' + spec['requirements_id'],
                           kind='pipeline-run', license='LicenseRef-Caller-Declared-Requirements',
                           metadata={'role': REQUIREMENTS_ROLE})
    return dict(record_id=record_id, origin_authentication='caller-declared-unverified', indexes='rebuild-required')


def _requirements(root, record_id, kernel, require_active):
    records = eb.verified_records(root)
    require(record_id not in kb.evaluation_record_ids(records), 'Evaluation-excluded requirements')
    active = {r['record_id'] for r in eb.active_records(records)}
    require(not require_active or record_id in active, 'Requirements superseded; history requires explicit access')
    record, path = eb.load_record(root, record_id)
    require(record['kind'] == 'pipeline-run' and record.get('metadata') == {'role': REQUIREMENTS_ROLE}, 'Wrong requirements role')
    require(record.get('derived_from') is None, 'Requirements intake must be a root declaration')
    require(record['license'] == 'LicenseRef-Caller-Declared-Requirements', 'Wrong requirements license declaration')
    spec, checks = validate_requirements(limited_bytes(path, MAX_REPORT_BYTES), kernel)
    require(record['source_uri'] == 'product-requirements://' + spec['requirements_id'], 'Requirements URI mismatch')
    return spec, checks, record_id in active


def _discover(root, version=1):
    require(type(version) is int and version in (1, 2), 'Unsupported screen version')
    records = eb.verified_records(root)
    active = {r['record_id'] for r in eb.active_records(records)}
    excluded = kb.evaluation_record_ids(records)
    found, stale, old, isolated = [], [], [], 0
    for record in sorted(records, key=lambda r: r['record_id']):
        roles = (PACKET_ROLE,) if version == 1 else (PACKET_ROLE, 'module-evidence-packet-v4')
        if record['kind'] != 'pipeline-run' or record.get('metadata') not in ({'role': role} for role in roles):
            continue
        rid = record['record_id']
        if rid in excluded:
            isolated += 1
        elif rid not in active:
            old.append(rid)
        else:
            # Historical read still verifies bytes, reconstruction and evaluation
            # isolation; stale extra datasheet dependencies are separately observed.
            packet = me.resolve_packet(root, rid, require_active=False)
            if packet['provenance']['active']:
                found.append(rid)
            else:
                stale.append(rid)
    require(len(found) <= MAX_PACKETS, 'Local packet budget exceeded; no silent truncation')
    return dict(packet_record_ids=found, stale_dependency_packet_ids=stale,
                superseded_packet_ids=old, evaluation_excluded_packet_count=isolated,
                coverage='current-local-enumeration-not-certified-complete',
                corrupt_policy='raise-without-partial-result')


def discover_packets(root, *, version=1):
    root = me.policy(root, True)
    with eb.verification_scope(root):
        return deepcopy(_discover(root, version))


def screen_candidates(root, screen_id, packet_ids, spec, kernel, require_active, *, version=1):
    """Shared candidate consumer; callers must first verify their requirement authority."""
    require(type(version) is int and version in (1, 2), 'Unsupported screen version')
    excluded = kb.evaluation_record_ids(eb.verified_records(root))
    require(not (set(packet_ids) & excluded), 'Evaluation-excluded candidate packet')
    candidates, dependencies = [], []
    component_count = 0
    for packet_id in packet_ids:
        packet = me.resolve_packet(root, packet_id, require_active=require_active)['packet']
        require(packet['schema_version'] in ((1,) if version == 1 else (1, 4)),
                'Packet version requires an explicitly supported screening contract')
        component_ids = packet['coverage']['selected_component_ids']
        component_count += len(component_ids)
        require(component_count <= MAX_COMPONENTS, 'Component budget exceeded; no silent truncation')
        dependencies.append(dict(packet_record_id=packet_id, dependencies=packet['dependencies']))
        for component_id in component_ids:
            associations = [(i, a) for i, a in enumerate(packet['associations']) if a['link']['component_id'] == component_id]
            identity_observations = [dict(field_record_id=a['link']['field_record_id'],
                field_index=a['link']['field_index'], entity=a['field_unit']['field']['entity'],
                association_state=a['association_state']) for _, a in associations]
            checks = []
            for item in spec['items']:
                criterion = item['criterion']
                binding = dict(lower=[], upper=[])
                evaluation = None
                if criterion['kind'] == 'unimplemented':
                    status = 'unimplemented'
                else:
                    bounds = {}
                    for side, suffix in (('lower', '_minimum'), ('upper', '_maximum')):
                        field_name = criterion['parameter'] + suffix
                        matches = [i for i, a in associations if a['field_unit']['field']['field'] == field_name]
                        binding[side] = matches
                        bounds[side] = (dict(association_index=matches[0], expected_field=field_name)
                                        if len(matches) == 1 else None)
                    check_plan = dict(schema_version=1, kind='range-constraint-plan',
                        check_id=eb.identity(dict(screen_id=screen_id, packet=packet_id,
                                                 component=component_id, requirement=item['id'])),
                        packet_record_id=packet_id, component_id=component_id, requested=criterion['requested'],
                        bounds=bounds, conditions=criterion['conditions'])
                    evaluation = rc.build_evaluation(root, eb.encode(check_plan), kernel, require_active=require_active)
                    status = evaluation['calculation']['response']['status']
                checks.append(dict(requirement_id=item['id'], priority=item['priority'], status=status,
                                   binding=binding, range_evaluation=evaluation))
            required = [c for c in checks if c['priority'] == 'required']
            counts = dict(required=len(required), **{'required_'+s:sum(c['status'] == s for c in required)
                            for s in ('covered','outside','indeterminate','invalid','unimplemented')})
            state = ('no-required-criteria' if not required else
                     'check-invalid' if counts['required_invalid'] else
                     'ruled-out-by-range' if counts['required_outside'] else
                     'needs-evidence' if counts['required_indeterminate'] or counts['required_unimplemented'] else
                     'range-covered')
            candidate = dict(packet_record_id=packet_id, component_id=component_id,
                                   identity_observations=identity_observations, checks=checks,
                                   decision_state=state, counts=counts)
            if version == 2:
                observations = []
                for index, association in enumerate(packet.get('native_pinout_associations', [])):
                    if association['link']['component_id'] != component_id:
                        continue
                    report, reasons = association['report'], ['applicability-not-evaluated']
                    scope = report['scope']
                    identity_states = {c['state'] for c in association['identity_comparison'].values()}
                    if 'literal-difference' in identity_states: reasons.append('identity-literal-difference')
                    if 'unknown' in identity_states: reasons.append('identity-unknown')
                    pin_states = {p['state'] for p in association['pin_comparisons']}
                    if 'name-difference' in pin_states: reasons.append('pin-literal-difference')
                    if 'number-not-observed' in pin_states: reasons.append('pin-number-not-observed')
                    if pin_states & {'ambiguous-number', 'source-row-unresolved'}: reasons.append('pin-source-unresolved')
                    if association['unrepresented_inventory_indices']: reasons.append('source-pins-unrepresented')
                    if scope['side_sequence'] != 'caption-sequence-candidate': reasons.append('side-sequence-unresolved')
                    if scope['exposed_pad']['state'] != 'pad-caption-label-candidate': reasons.append('exposed-pad-unresolved')
                    observations.append(dict(packet_association_index=index,
                        scope_record_id=association['link']['scope_record_id'],
                        source_record_id=report['source_record_id'], source_sha256=report['source_sha256'],
                        identity_comparison=deepcopy(association['identity_comparison']),
                        pin_comparisons=deepcopy(association['pin_comparisons']),
                        unrepresented_inventory_indices=association['unrepresented_inventory_indices'].copy(),
                        side_sequence=scope['side_sequence'], exposed_pad_state=scope['exposed_pad']['state'],
                        applicability=association['applicability'], reason_codes=reasons))
                candidate.update(range_decision_state=state, native_review_state='required' if observations else 'not-supplied',
                                 native_evidence=observations)
                if observations and state == 'range-covered': candidate['decision_state'] = 'needs-native-review'
            candidates.append(candidate)
    return candidates, dependencies


def _build(root, plan_bytes, kernel, require_active):
    require(type(plan_bytes) is bytes and len(plan_bytes) <= MAX_REPORT_BYTES, 'Invalid screening plan byte budget')
    plan = strict_loads(plan_bytes.decode('utf-8'))
    version = plan.get('schema_version')
    require(type(version) is int and version in (1, 2), 'Unsupported screen plan version')
    me.schema(f'component-screen-plan-v{version}.schema.json').validate(plan)
    require(plan['packet_record_ids'] == sorted(plan['packet_record_ids']), 'Frozen packet references must be sorted')
    spec, input_checks, _ = _requirements(root, plan['requirements_record_id'], kernel, require_active)
    candidates, dependencies = screen_candidates(root, plan['screen_id'], plan['packet_record_ids'], spec, kernel, require_active, version=version)
    result = dict(schema_version=version, kind='component-screen-result', plan=plan,
        canonical_plan_sha256=hashlib.sha256(eb.encode(plan)).hexdigest(), requirements=spec,
        input_validation=input_checks, packet_dependencies=dependencies, candidates=candidates,
        shortlist=[{k: c[k] for k in ('packet_record_id', 'component_id')} for c in candidates if c['decision_state'] == 'range-covered'],
        pool_scope='frozen-local-inputs', pool_completeness='not-certified',
        origin_authentication='caller-declared-unverified', selection_decision='not-made',
        engineering_approval='not-evaluated', assessment='candidate-unreviewed', limits=LIMITS.copy())
    binary_hashes = {c['calculation']['executable_sha256'] for c in input_checks}
    binary_hashes.update(check['range_evaluation']['calculation']['executable_sha256']
                         for candidate in candidates for check in candidate['checks']
                         if check['range_evaluation'] is not None)
    require(len(binary_hashes) <= 1, 'Kernel changed between screening calculations')
    if version == 2:
        result['limits'] += [
            'Native observations require applicability review even when all literal comparisons match; covered intervals do not resolve them.',
            'Native provider replay requires active sources even during historical screening; no partial discovery on replay failure.',
            'A component without native observations is not assessed for pin applicability by this screening.',
        ]
    me.schema(f'component-screen-result-v{version}.schema.json').validate(result)
    require(len(eb.encode(result)) <= MAX_REPORT_BYTES, 'Screening result byte budget exceeded')
    return result


def screen_frozen(root, plan_bytes, kernel, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        return deepcopy(_build(root, plan_bytes, kernel, require_active))


def _automatic(root, requirements_record_id, screen_id, kernel, version=1):
    # Validate all requirements before discovering candidates, even for an empty store.
    _requirements(root, requirements_record_id, kernel, True)
    discovery = _discover(root, version)
    plan = dict(schema_version=version, kind='component-screen-plan', screen_id=screen_id,
                requirements_record_id=requirements_record_id, packet_record_ids=discovery['packet_record_ids'])
    return _build(root, eb.encode(plan), kernel, True), discovery


def screen_current(root, requirements_record_id, screen_id, kernel, *, version=1):
    root = me.policy(root, True)
    with eb.verification_scope(root):
        result, discovery = _automatic(root, requirements_record_id, screen_id, kernel, version)
        return deepcopy(dict(result=result, discovery=discovery))


def import_screen(root, requirements_record_id, screen_id, kernel, *, version=1):
    root = d_path(root)
    eb.require_write_scope(root)
    with tempfile.TemporaryDirectory() as tmp:
        path = d_path(tmp)/'screening.json'
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                result, discovery = _automatic(root, requirements_record_id, screen_id, kernel, version)
            path.write_bytes(eb.encode(result))
            record_id = kb._add(root, path, 'component-screen://' + screen_id, kind='pipeline-run',
                derived_from=requirements_record_id, license=me.COMPOSITE_LICENSE, metadata={'role':f'component-screen-result-v{version}'})
    return dict(record_id=record_id, discovery=discovery, assessment='candidate-unreviewed', indexes='rebuild-required')


def resolve_screen(root, record_id, kernel, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        records = eb.verified_records(root)
        active = {r['record_id'] for r in eb.active_records(records)}
        require(record_id not in kb.evaluation_record_ids(records), 'Evaluation-excluded screening result')
        require(not require_active or record_id in active, 'Screening result superseded')
        record, path = eb.load_record(root, record_id)
        require(record['kind'] == 'pipeline-run' and record.get('metadata') in
                ({'role': f'component-screen-result-v{v}'} for v in (1, 2)), 'Wrong screen role')
        version = int(record['metadata']['role'][-1])
        require(record['license'] == me.COMPOSITE_LICENSE, 'Wrong composite license declaration')
        stored = strict_loads(limited_bytes(path, MAX_REPORT_BYTES).decode('utf-8'))
        me.schema(f'component-screen-result-v{version}.schema.json').validate(stored)
        require(record.get('derived_from') == stored['plan']['requirements_record_id'], 'Wrong requirements parent')
        require(record['source_uri'] == 'component-screen://' + stored['plan']['screen_id'], 'Wrong screening URI')
        expected = _build(root, eb.encode(stored['plan']), kernel, require_active)
        require(same_json(stored, expected), 'Screening differs from frozen evidence recomputation')
        states = [dict(me.resolve_packet(root, pid, require_active=require_active)['provenance'])
                  for pid in stored['plan']['packet_record_ids']]
        return deepcopy(dict(result=stored, provenance=dict(record_id=record_id,
            active=record_id in active and stored['plan']['requirements_record_id'] in active and all(s['active'] for s in states),
            historical_access=not require_active, packet_states=states)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--kernel', type=Path, required=True)
    parser.add_argument('--screen-version', type=int, choices=(1, 2), default=1,
                        help='Explicit contract for discovery/build/import; resolve uses archived role')
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('import-requirements').add_argument('--file', type=Path, required=True)
    commands.add_parser('discover')
    for name in ('build', 'import'):
        p = commands.add_parser(name)
        p.add_argument('--requirements', required=True)
        p.add_argument('--screen-id', required=True)
    p = commands.add_parser('resolve')
    p.add_argument('--record', required=True)
    p.add_argument('--historical', action='store_true')
    args = parser.parse_args()
    if args.command == 'import-requirements': value = import_requirements(args.root, args.file, args.kernel)
    elif args.command == 'discover': value = discover_packets(args.root, version=args.screen_version)
    elif args.command == 'build': value = screen_current(args.root, args.requirements, args.screen_id, args.kernel, version=args.screen_version)
    elif args.command == 'import': value = import_screen(args.root, args.requirements, args.screen_id, args.kernel, version=args.screen_version)
    else: value = resolve_screen(args.root, args.record, args.kernel, require_active=not args.historical)
    print(json.dumps(value, ensure_ascii=True, allow_nan=False))


if __name__ == '__main__': main()
