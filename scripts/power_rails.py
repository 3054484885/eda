"""Evidence-bound declared component-port star budgets; never writes an EDA design."""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

import evidence_base as eb
import kb
import module_evidence as me
import power_connections as pc
from enet_module_store import d_path, limited_bytes, MAX_REPORT_BYTES, resolve_candidate
from verify_jlceda_probe import require, strict_loads

ROLE = 'power-rail-v1'
MAX_KERNEL_BYTES = 4 * 1024 * 1024
LIMITS = [
    'One source and 1..256 independent logical sink instances, one direct common positive/reference star only; no EDA connection is created.',
    'Every profile is restricted to a single selected component with both anchors on that component; this is not a whole multi-component module budget.',
    'Coverage, single input/output, absence of internal generation/shared demand and net available capacity are unauthenticated caller model declarations, not inferred pin roles or engineering proof.',
    'Every sink full accepted input envelope must contain the source full output envelope; all declared worst continuous demands are simultaneous and summed exactly by C++20.',
    'Unknown demand keeps the complete total null; known subtotal can establish a violated guaranteed budget but never fills missing demand with zero.',
    'The same profile used by distinct instance IDs represents separate copies; logical instance IDs do not prove physical isolation or complete real-world load coverage.',
    'Each side conditions match its own original evidence; combined scenario and derating applicability are declarations, not automatic cross-condition analysis.',
    'No multiple inputs/outputs, shared budgets, internal sink generation, negative rails, parallel sources, backfeed, drop, transient, thermal or EMI analysis.',
    'No final selection, automatic module recognition, EDA writes, ERC/DRC, SPICE/PCB simulation, manufacturing or industrial acceptance.',
    'Hash and exact replay establish provenance/consistency for caller-trusted code, not code or reviewer authentication; replay needs the same executable.',
]


def _validate(value):
    me.schema('power-rail-v1.schema.json').validate(value)
    require(len(eb.encode(value)) <= MAX_REPORT_BYTES, 'Rail output byte budget exceeded')
    return value


def invoke_kernel(kernel, request):
    """The executable is a caller argument, never obtained from evidence content."""
    kernel = d_path(kernel)
    me.schema('power-rail-request-v1.schema.json').validate(request)
    require(type(request['schema_version']) is int, 'Integer rail request version required')
    before = pc._hash(kernel)
    payload = eb.encode(request)
    require(len(payload) <= MAX_KERNEL_BYTES, 'Rail request byte budget exceeded')
    done = subprocess.run([str(kernel)], input=payload, capture_output=True, timeout=10,
                          shell=False, cwd=kernel.parent)
    require(len(done.stdout) <= MAX_KERNEL_BYTES, 'Rail response byte budget exceeded')
    response = strict_loads(done.stdout.decode('utf-8'))
    me.schema('power-rail-result-v1.schema.json').validate(response)
    require(type(response['schema_version']) is int, 'Integer rail response version required')
    require(response['request_id'] == request['request_id'], 'Rail request identity mismatch')
    require(done.returncode == (2 if response['status'] == 'invalid' else 0), 'Rail exit/status mismatch')
    require(pc._hash(kernel) == before, 'Rail executable changed during calculation')
    return dict(request=request, response=response, executable_sha256=before,
                request_sha256=hashlib.sha256(payload).hexdigest())


def _coverage(profile, candidate, declaration, side):
    components = [component['id'] for component in candidate['components']]
    require(len(components) == 1, 'unsupported: rail requires one selected component per profile')
    component_id = components[0]
    require(all(profile[key]['anchor']['component_id'] == component_id for key in ('positive', 'reference')),
            'unsupported: rail anchors must belong to the same single selected component')
    unsupported = (('output_scope', 'multiple-outputs'), ('capacity_scope', 'shared-budget'),
                   ('existing_loads', 'unaccounted')) if side == 'source' else (
                   ('input_scope', 'multiple-inputs'), ('demand_scope', 'shared-demand'),
                   ('internal_generation', 'present'))
    for key, value in unsupported:
        require(declaration[key] != value, 'unsupported: ' + side + ' ' + key + '=' + value)
    reasons = []
    if declaration['state'] != 'caller-declared-complete':
        reasons.append('coverage-not-declared-complete')
    reasons.extend('coverage-unknown-' + key for key, _ in unsupported if declaration[key] == 'unknown')
    if not pc._applicable(profile):
        reasons.append('profile-model-incomplete')
    return dict(component_id=component_id, selected_component_ids=components,
                model_state='incomplete' if reasons else 'caller-declared-applicable', reason_codes=reasons)


def _build(root, payload, kernel, require_active):
    plan = pc._plan(payload, 'power-rail')
    refs = [plan['source'], *plan['sinks']]
    # JSON Schema's regex $ can match before a final newline. IDs cross a
    # strict native boundary, so reject the exact string rather than strip it.
    for identity in [plan['rail_id'], *(ref['instance_id'] for ref in refs)]:
        require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', identity) is not None,
                'Invalid exact rail or instance identity')
    owners = {}
    for index, ref in enumerate(refs):
        instance_id = ref['instance_id']
        require(instance_id not in owners,
                'Repeated rail instance ' + instance_id + ' at entries ' + str(owners.get(instance_id)) + '/' + str(index))
        owners[instance_id] = index
    before = pc._hash(kernel)
    # These caches are local to this single locked verification operation. They
    # never survive its end and never use profile identity to deduplicate loads.
    profiles, candidates = {}, {}

    def compile_port(ref, side):
        rid = ref['profile_record_id']
        if rid not in profiles:
            profiles[rid] = pc._resolve(root, rid, None, require_active, profile=True)['profile']
        profile = profiles[rid]
        require(profile['plan']['direction'] == side, 'Rail profile direction mismatch')
        packet_id = profile['plan']['packet_record_id']
        if packet_id not in candidates:
            packet = me.resolve_packet(root, packet_id, require_active=require_active)['packet']
            candidates[packet_id] = resolve_candidate(root, packet['candidate_record_id'],
                                                    require_active=require_active)['candidate']
        coverage = _coverage(profile, candidates[packet_id], ref['coverage'], side)
        return dict(instance_id=ref['instance_id'], profile_record_id=rid,
                    coverage=deepcopy(ref['coverage']), coverage_assessment=coverage, profile=deepcopy(profile))

    source = compile_port(plan['source'], 'source')
    sinks = [compile_port(ref, 'sink') for ref in plan['sinks']]
    all_ports = [source, *sinks]
    applicable = (plan['scenario']['state'] == 'caller-declared-applicable' and
                  all(port['coverage_assessment']['model_state'] == 'caller-declared-applicable' for port in all_ports))
    request = dict(schema_version=1, request_id=plan['rail_id'],
        source=dict(instance_id=source['instance_id'], voltage=source['profile']['quantities']['voltage'],
                    guaranteed_current=source['profile']['quantities']['current']),
        sinks=[dict(instance_id=sink['instance_id'], voltage=sink['profile']['quantities']['voltage'],
                    worst_current=sink['profile']['quantities']['current']) for sink in sinks],
        model_state='caller-declared-applicable' if applicable else 'incomplete')
    calculation = invoke_kernel(kernel, request)
    require(calculation['executable_sha256'] == before == pc._hash(kernel), 'Rail executable replaced within operation')
    seeds = [port['profile_record_id'] for port in all_ports]
    seeds.extend(dep['record_id'] for port in all_ports for dep in port['profile']['dependencies'])
    result = _validate(dict(schema_version=1, kind='power-rail', plan=plan,
        canonical_plan_sha256=hashlib.sha256(eb.encode(plan)).hexdigest(), source=source, sinks=sinks,
        calculation=calculation, dependencies=pc._dependencies(root, seeds, require_active),
        assessment='candidate-unreviewed', engineering_approval='not-evaluated', limits=LIMITS.copy()))
    require(pc._hash(kernel) == before, 'Rail executable changed before operation completion')
    return result


def build_rail(root, plan_bytes, kernel, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        return deepcopy(_build(root, plan_bytes, kernel, require_active))


def import_rail(root, plan_path, kernel):
    root, plan_path = d_path(root), d_path(plan_path)
    eb.require_write_scope(root)
    payload = limited_bytes(plan_path, MAX_REPORT_BYTES)
    with tempfile.TemporaryDirectory() as temporary:
        path = d_path(temporary) / 'rail.json'
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                value = _build(root, payload, kernel, True)
            path.write_bytes(eb.encode(value))
            record_id = kb._add(root, path, 'power-rail://' + value['plan']['rail_id'], kind='pipeline-run',
                derived_from=value['plan']['source']['profile_record_id'], license=me.COMPOSITE_LICENSE,
                metadata={'role': ROLE})
    return dict(record_id=record_id, assessment='candidate-unreviewed', indexes='rebuild-required')


def resolve_rail(root, record_id, kernel, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        records = eb.verified_records(root)
        active = {record['record_id'] for record in eb.active_records(records)}
        require(record_id not in kb.evaluation_record_ids(records), 'Evaluation-excluded rail record')
        require(not require_active or record_id in active, 'Rail record superseded; use explicit historical access')
        record, path = eb.load_record(root, record_id)
        require(record['kind'] == 'pipeline-run' and record.get('metadata') == {'role': ROLE}, 'Wrong rail role')
        require(record['license'] == me.COMPOSITE_LICENSE, 'Wrong rail composite license')
        value = _validate(strict_loads(limited_bytes(path, MAX_REPORT_BYTES).decode('utf-8')))
        plan = value['plan']
        require(record.get('derived_from') == plan['source']['profile_record_id'] and
                record['source_uri'] == 'power-rail://' + plan['rail_id'], 'Wrong rail parent or source URI')
        expected = _build(root, eb.encode(plan), kernel, require_active)
        require(eb.encode(value) == eb.encode(expected), 'Rail record differs from evidence/kernel recomputation')
        return dict(rail=deepcopy(value), provenance=dict(record_id=record_id,
            active=record_id in active and all(dep['record_id'] in active for dep in value['dependencies']),
            historical_access=not require_active,
            dependency_states=[dict(record_id=dep['record_id'], active=dep['record_id'] in active)
                               for dep in value['dependencies']]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--kernel', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    for operation in ('build', 'import', 'resolve'):
        command = commands.add_parser('rail-' + operation)
        if operation == 'resolve':
            command.add_argument('--record', required=True)
            command.add_argument('--historical', action='store_true')
        else:
            command.add_argument('--plan', type=Path, required=True)
    args = parser.parse_args()
    if args.command == 'rail-resolve':
        result = resolve_rail(args.root, args.record, args.kernel, require_active=not args.historical)
    elif args.command == 'rail-import':
        result = import_rail(args.root, args.plan, args.kernel)
    else:
        result = build_rail(args.root, limited_bytes(d_path(args.plan), MAX_REPORT_BYTES), args.kernel)
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))


if __name__ == '__main__':
    main()
