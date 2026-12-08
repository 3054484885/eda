"""Evidence-bound DC port profiles and one pair proposal; never edits an EDA design."""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

import evidence_base as eb
import kb
import module_evidence as me
import range_constraints as rc
from enet_module_store import d_path, limited_bytes, MAX_REPORT_BYTES, resolve_candidate
from verify_jlceda_probe import require, strict_loads

PROFILE_ROLE = 'power-port-profile-v1'
CONNECTION_ROLE = 'power-connection-v1'
LIMITS = [
    'Explicit pin anchors and field applicability are caller declarations, not automatic module recognition or authenticated review.',
    'Rule-supported recommended fields preserve source/category/conditions; qualification does not prove port applicability or a complete derating model.',
    'One isolated source/sink pair, direct common reference, nonnegative steady-state DC only; no multi-load budget or parallel sources.',
    'Source full output voltage envelope must fit sink accepted input; guaranteed continuous current lower bound must cover worst demand upper bound.',
    'Each side conditions match its own evidence; a caller declares the combined scenario applicable, not an automatic cross-condition proof.',
    'Exported net boundaries and unknown intentional NC are preserved; no physical pin-pad, module completeness or interface function validation.',
    'No final component selection, EDA modification, simulation, ERC/DRC, thermal/transient/EMI or manufacturing acceptance.',
    'Executable hash is provenance for caller-trusted code, not authentication; replay needs the same executable.',
    'Stored decimal representations are compared exactly; prior upstream numeric rounding cannot be recovered.',
]


def _plan(payload, name):
    require(type(payload) is bytes and len(payload) <= MAX_REPORT_BYTES, 'Invalid plan bytes or byte budget')
    value = strict_loads(payload.decode('utf-8'))
    me.schema(name + '-plan-v1.schema.json').validate(value)
    require(type(value['schema_version']) is int, 'Plan version must be integer')
    return value


def _dependencies(root, seeds, require_active):
    records = eb.verified_records(root)
    by_id = {r['record_id']: r for r in records}
    active = {r['record_id'] for r in eb.active_records(records)}
    excluded = kb.evaluation_record_ids(records)
    ids = set()
    for seed in seeds:
        current, trail = seed, set()
        while current is not None:
            require(current in by_id and current not in excluded, 'Missing or evaluation-excluded power dependency')
            require(current not in trail, 'Power dependency cycle')
            require(not require_active or current in active, 'Power dependency superseded; use explicit historical access')
            trail.add(current)
            ids.add(current)
            current = by_id[current].get('derived_from')
    return [{k: by_id[rid][k] for k in ('record_id', 'sha256', 'kind', 'source_uri', 'license')} for rid in sorted(ids)]


def _fact(candidate, packet, anchor):
    component = next((c for c in candidate['components'] if c['id'] == anchor['component_id']), None)
    require(component is not None, 'Unknown port component')
    pin = next((p for p in component['pins'] if p['id'] == anchor['pin_id']), None)
    require(pin is not None, 'Unknown exact export pin')
    net = next((n for n in candidate['nets'] if n['name'] == pin['net']), None)
    reasons = []
    if pin['connection_state'] != 'net-reported' or net is None:
        reasons.append('port-net-unresolved')
    if net is not None and (net['scope'] == 'boundary-export' or net['external_pins']):
        reasons.append('port-boundary-unmodeled')
    for association in packet['associations']:
        link = association['link']
        if (link['component_id'], link['pin_id']) == (anchor['component_id'], anchor['pin_id']):
            if association['field_unit']['field']['value_state'] == 'nc':
                reasons.append('port-nc-evidence-present')
                break
    return dict(anchor=deepcopy(anchor), pin=deepcopy(pin), net=deepcopy(net),
                eligible=not reasons, reason_codes=reasons)


def _restrict(qualification, quantity, allowed, units):
    qualification = deepcopy(qualification)
    association = qualification['association']
    if association is not None:
        field = association['field_unit']['field']
        if field['field'] not in allowed:
            qualification['reason_codes'].append('port-parameter-role-mismatch')
        if field['unit'] not in units:
            qualification['reason_codes'].append('port-quantity-dimension-mismatch')
    qualification['eligible'] = not qualification['reason_codes']
    return qualification, quantity if qualification['eligible'] else None


def _build_profile(root, payload, require_active):
    plan = _plan(payload, 'power-port-profile')
    packet_id = plan['packet_record_id']
    resolved = me.resolve_packet(root, packet_id, require_active=require_active)
    packet = resolved['packet']
    candidate = resolve_candidate(root, packet['candidate_record_id'], require_active=require_active)['candidate']
    positive, reference = (_fact(candidate, packet, plan[k]) for k in ('positive', 'reference'))
    if positive['net'] is not None and reference['net'] is not None and positive['net']['name'] == reference['net']['name']:
        for fact in (positive, reference):
            fact['eligible'] = False
            fact['reason_codes'].append('positive-reference-same-export-net')
    direction = plan['direction']
    voltage = rc.qualify_evidence(root, packet_id, plan['positive']['component_id'],
            {k: plan['voltage'][k] for k in ('lower', 'upper')}, plan['conditions'], require_active=require_active)
    voltage_q, voltage_qual = {}, {}
    families = ('output_voltage',) if direction == 'source' else ('input_voltage', 'supply_voltage') if direction == 'sink' else ()
    if plan['voltage']['meaning'] != ('output-envelope' if direction == 'source' else 'acceptable-input' if direction == 'sink' else ''):
        families = ()
    for side, suffix in (('lower', '_minimum'), ('upper', '_maximum')):
        voltage_qual[side], voltage_q[side] = _restrict(voltage['qualifications'][side], voltage['available'][side],
                {family + suffix for family in families}, ('V', 'mV', 'uV'))
    side = 'lower' if direction == 'source' else 'upper'
    current = rc.qualify_evidence(root, packet_id, plan['positive']['component_id'],
            {k: plan['current']['bound'] if k == side else None for k in ('lower', 'upper')},
            plan['conditions'], require_active=require_active)
    expected_current = {'source': ('guaranteed-continuous-capacity', 'guaranteed_continuous_output_current_minimum'),
                        'sink': ('worst-continuous-demand', 'worst_continuous_input_current_maximum')}.get(direction)
    allowed = {expected_current[1]} if expected_current and plan['current']['meaning'] == expected_current[0] else set()
    current_qual, current_q = _restrict(current['qualifications'][side], current['available'][side], allowed, ('A', 'mA', 'uA'))
    deps = _dependencies(root, [packet_id, resolved['provenance']['plan_record_id']] +
                         [d['record_id'] for d in packet['dependencies']], require_active)
    result = dict(schema_version=1, kind='power-port-profile', plan=plan,
                  canonical_plan_sha256=hashlib.sha256(eb.encode(plan)).hexdigest(),
                  packet_identity={k: resolved['provenance'][k] for k in ('packet_record_id', 'plan_record_id')},
                  positive=positive, reference=reference, quantities=dict(voltage=voltage_q, current=current_q),
                  qualifications=dict(voltage=voltage_qual, current=current_qual), dependencies=deps,
                  assessment='candidate-unreviewed', engineering_approval='not-evaluated', limits=LIMITS.copy())
    return _validate(result, 'power-port-profile-v1')


def _validate(value, schema_name):
    me.schema(schema_name + '.schema.json').validate(value)
    require(len(eb.encode(value)) <= MAX_REPORT_BYTES, 'Power output byte budget exceeded')
    return value


def _hash(kernel):
    kernel = d_path(kernel)
    require(kernel.is_file(), 'Power kernel executable missing')
    return hashlib.sha256(kernel.read_bytes()).hexdigest()


def invoke_kernel(kernel, request):
    kernel = d_path(kernel)
    me.schema('power-pair-request-v1.schema.json').validate(request)
    require(type(request['schema_version']) is int, 'Integer power request version required')
    before = _hash(kernel)
    payload = eb.encode(request)
    require(len(payload) <= 4 * 1024 * 1024, 'Power request byte budget')
    done = subprocess.run([str(kernel)], input=payload, capture_output=True, timeout=10, shell=False, cwd=kernel.parent)
    require(len(done.stdout) <= 4 * 1024 * 1024, 'Power response byte budget')
    response = strict_loads(done.stdout.decode('utf-8'))
    me.schema('power-pair-result-v1.schema.json').validate(response)
    require(type(response['schema_version']) is int, 'Integer power response version required')
    require(response['request_id'] == request['request_id'], 'Power request identity mismatch')
    require(done.returncode == (2 if response['status'] == 'invalid' else 0), 'Power exit/status mismatch')
    require(_hash(kernel) == before, 'Power executable changed during calculation')
    return dict(request=request, response=response, executable_sha256=before,
                request_sha256=hashlib.sha256(payload).hexdigest())


def _applicable(profile):
    plan = profile['plan']
    return (plan['applicability']['state'] == plan['current']['derating']['state'] == 'caller-declared-applicable'
            and bool(plan['conditions']) and profile['positive']['eligible'] and profile['reference']['eligible'])


def _build_connection(root, payload, kernel, require_active):
    plan = _plan(payload, 'power-connection')
    require(plan['source']['instance_id'] != plan['sink']['instance_id'], 'Pair requires two distinct isolated instance identities')
    before = _hash(kernel)
    profiles = {side: _resolve(root, plan[side]['profile_record_id'], None, require_active, profile=True)['profile']
                for side in ('source', 'sink')}
    for side in ('source', 'sink'):
        require(profiles[side]['plan']['direction'] == side, 'Power direction mismatch')
    applicable = plan['scenario']['state'] == 'caller-declared-applicable' and all(_applicable(p) for p in profiles.values())
    source, sink = (profiles[k] for k in ('source', 'sink'))
    request = dict(schema_version=1, request_id=plan['connection_id'],
        source=dict(voltage=source['quantities']['voltage'], guaranteed_current=source['quantities']['current']),
        sink=dict(voltage=sink['quantities']['voltage'], worst_current=sink['quantities']['current']),
        model_state='caller-declared-applicable' if applicable else 'incomplete')
    calculation = invoke_kernel(kernel, request)
    require(calculation['executable_sha256'] == before == _hash(kernel), 'Power executable replaced within operation')
    seeds = [plan[k]['profile_record_id'] for k in ('source', 'sink')]
    seeds.extend(d['record_id'] for p in profiles.values() for d in p['dependencies'])
    result = dict(schema_version=1, kind='power-connection', plan=plan,
                  canonical_plan_sha256=hashlib.sha256(eb.encode(plan)).hexdigest(),
                  source=source, sink=sink, calculation=calculation,
                  dependencies=_dependencies(root, seeds, require_active),
                  assessment='candidate-unreviewed', engineering_approval='not-evaluated', limits=LIMITS.copy())
    return _validate(result, 'power-connection-v1')


def build_profile(root, plan_bytes, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        return deepcopy(_build_profile(root, plan_bytes, require_active))


def build_connection(root, plan_bytes, kernel, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        return deepcopy(_build_connection(root, plan_bytes, kernel, require_active))


def _import(root, plan_path, kernel, profile):
    root, plan_path = d_path(root), d_path(plan_path)
    eb.require_write_scope(root)
    payload = limited_bytes(plan_path, MAX_REPORT_BYTES)
    with tempfile.TemporaryDirectory() as temporary:
        path = d_path(temporary) / 'power.json'
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                value = _build_profile(root, payload, True) if profile else _build_connection(root, payload, kernel, True)
            role = PROFILE_ROLE if profile else CONNECTION_ROLE
            parent = value['plan']['packet_record_id'] if profile else value['plan']['source']['profile_record_id']
            uri = ('power-port-profile://' + value['plan']['profile_id']) if profile else ('power-connection://' + value['plan']['connection_id'])
            path.write_bytes(eb.encode(value))
            record_id = kb._add(root, path, uri, kind='pipeline-run', derived_from=parent,
                                license=me.COMPOSITE_LICENSE, metadata={'role': role})
    return dict(record_id=record_id, assessment='candidate-unreviewed', indexes='rebuild-required')


def import_profile(root, plan_path):
    return _import(root, plan_path, None, True)


def import_connection(root, plan_path, kernel):
    return _import(root, plan_path, kernel, False)


def _resolve(root, record_id, kernel, require_active, *, profile):
    records = eb.verified_records(root)
    active = {r['record_id'] for r in eb.active_records(records)}
    require(record_id not in kb.evaluation_record_ids(records), 'Evaluation-excluded power record')
    require(not require_active or record_id in active, 'Power record superseded; use explicit historical access')
    record, path = eb.load_record(root, record_id)
    role = PROFILE_ROLE if profile else CONNECTION_ROLE
    require(record['kind'] == 'pipeline-run' and record.get('metadata') == {'role': role}, 'Wrong power role')
    require(record['license'] == me.COMPOSITE_LICENSE, 'Wrong power composite license')
    value = strict_loads(limited_bytes(path, MAX_REPORT_BYTES).decode('utf-8'))
    _validate(value, 'power-port-profile-v1' if profile else 'power-connection-v1')
    plan = value['plan']
    parent = plan['packet_record_id'] if profile else plan['source']['profile_record_id']
    uri = 'power-port-profile://' + plan['profile_id'] if profile else 'power-connection://' + plan['connection_id']
    require(record.get('derived_from') == parent and record['source_uri'] == uri, 'Wrong power parent or source URI')
    expected = _build_profile(root, eb.encode(plan), require_active) if profile else _build_connection(root, eb.encode(plan), kernel, require_active)
    require(eb.encode(value) == eb.encode(expected), 'Power record differs from evidence/kernel recomputation')
    return dict(**{('profile' if profile else 'connection'): deepcopy(value)},
        provenance=dict(record_id=record_id, active=record_id in active and all(d['record_id'] in active for d in value['dependencies']),
                        historical_access=not require_active,
                        dependency_states=[dict(record_id=d['record_id'], active=d['record_id'] in active) for d in value['dependencies']]))


def resolve_profile(root, record_id, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        return deepcopy(_resolve(root, record_id, None, require_active, profile=True))


def resolve_connection(root, record_id, kernel, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        return deepcopy(_resolve(root, record_id, kernel, require_active, profile=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--kernel', type=Path)
    commands = parser.add_subparsers(dest='command', required=True)
    for kind in ('profile', 'connection'):
        for operation in ('build', 'import', 'resolve'):
            command = commands.add_parser(kind + '-' + operation)
            if operation == 'resolve':
                command.add_argument('--record', required=True)
                command.add_argument('--historical', action='store_true')
            else:
                command.add_argument('--plan', type=Path, required=True)
    args = parser.parse_args()
    profile = args.command.startswith('profile-')
    if not profile:
        require(args.kernel is not None, 'Explicit caller-trusted power kernel required')
    operation = args.command.split('-')[-1]
    if operation == 'resolve':
        result = resolve_profile(args.root, args.record, require_active=not args.historical) if profile else resolve_connection(
            args.root, args.record, args.kernel, require_active=not args.historical)
    elif operation == 'import':
        result = import_profile(args.root, args.plan) if profile else import_connection(args.root, args.plan, args.kernel)
    else:
        payload = limited_bytes(d_path(args.plan), MAX_REPORT_BYTES)
        result = build_profile(args.root, payload) if profile else build_connection(args.root, payload, args.kernel)
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))


if __name__ == '__main__':
    main()
