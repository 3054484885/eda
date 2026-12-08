"""Evidence-backed interval checks; numerical coverage is never design approval."""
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
from enet_module_store import d_path, limited_bytes, MAX_REPORT_BYTES
from verify_jlceda_probe import require, same_json, strict_loads

ROLE = 'range-constraint-evaluation-v1'
LIMITS = [
    'Caller selects the component, parameter fields and operating conditions; no automatic parameter discovery.',
    'Only rule-supported recommended component-level min/max fields with matching identities and explicit equal conditions enter arithmetic.',
    'Exact condition JSON equality is a declaration comparison, not a temperature/load range or applicability proof.',
    'Arithmetic compares stored decimal representations; earlier numeric JSON rounding cannot be recovered.',
    'No engineering approval, chip selection, module reuse approval, simulation, ERC/DRC or host modification.',
    'Recomputation requires the same caller-trusted local kernel executable; its hash is provenance, not code authentication.',
]


def invoke_kernel(kernel, request):
    """Explicit local executable, no shell or executable paths from source evidence."""
    kernel = d_path(kernel)
    require(kernel.is_file(), 'Kernel executable missing')
    me.schema('range-request-v1.schema.json').validate(request)
    require(type(request['schema_version']) is int, 'Integer request version required')
    payload = eb.encode(request)
    require(len(payload) <= 4 * 1024 * 1024, 'Kernel request byte budget')
    before = hashlib.sha256(kernel.read_bytes()).hexdigest()
    result = subprocess.run([str(kernel)], input=payload, capture_output=True, timeout=10,
                            cwd=kernel.parent, shell=False)
    require(len(result.stdout) <= 4 * 1024 * 1024, 'Kernel response byte budget')
    response = strict_loads(result.stdout.decode('utf-8'))
    me.schema('range-result-v1.schema.json').validate(response)
    require(type(response['schema_version']) is int, 'Integer response version required')
    require(response['request_id'] == request['request_id'], 'Kernel request identity mismatch')
    require(result.returncode == (2 if response['status'] == 'invalid' else 0), 'Kernel exit/status mismatch')
    require(before == hashlib.sha256(kernel.read_bytes()).hexdigest(), 'Kernel changed during calculation')
    return dict(request=request, response=response, executable_sha256=before,
                request_sha256=hashlib.sha256(payload).hexdigest())


def qualify_evidence(root, packet_record_id, component_id, bounds, conditions, *, require_active=True):
    """Shared R8 qualification, without a synthetic numerical query.

    Returned eligibility is field/identity/condition consistency only. It does
    not prove that a caller's chosen field applies to a circuit output port.
    """
    root = me.policy(root, require_active)
    validator = me.schema('range-constraint-plan-v1.schema.json')
    for key, value in (('bounds', bounds), ('conditions', conditions), ('component_id', component_id)):
        validator.evolve(schema=validator.schema['properties'][key]).validate(value)
    with eb.verification_scope(root):
        return deepcopy(_qualify(root, packet_record_id, component_id, bounds, conditions, require_active))


def _qualify(root, packet_record_id, component_id, bounds, conditions, require_active):
    resolved = me.resolve_packet(root, packet_record_id, require_active=require_active)
    packet = resolved['packet']
    require(component_id in packet['coverage']['selected_component_ids'], 'Unknown selected component')
    available, qualifications, units = {}, {}, []
    for side in ('lower', 'upper'):
        endpoint = bounds[side]
        reasons, association, quantity = [], None, None
        if endpoint is None:
            reasons.append('bound-not-declared')
        else:
            index = endpoint['association_index']
            require(type(index) is int and 0 <= index < len(packet['associations']), 'Invalid association index')
            association = packet['associations'][index]
            require(association['link']['component_id'] == component_id, 'Bound component mismatch')
            unit = association['field_unit']
            field = unit['field']
            require(field['field'] == endpoint['expected_field'], 'Bound parameter name mismatch')
            suffix = '_minimum' if side == 'lower' else '_maximum'
            if not field['field'].endswith(suffix): reasons.append('unsupported-bound-role')
            if association['association_state'] != 'exact-identities': reasons.append('identity-not-exact')
            if association['link']['pin_id'] is not None or field['entity'].get('pin') is not None:
                reasons.append('pin-scoped-field-unsupported')
            if field['category'] != 'recommended': reasons.append('not-recommended-rating')
            if field['value_state'] != 'known': reasons.append('value-not-known')
            if field['assessment'] == 'rejected': reasons.append('rejected-field')
            if unit['semantic_check']['state'] != 'rule-supported': reasons.append('semantic-support-incomplete')
            if not conditions or not field['conditions']:
                reasons.append('conditions-unspecified')
            elif not same_json(conditions, field['conditions']): reasons.append('condition-declarations-differ')
            value = field['value']
            if type(value) not in (str, int, float): reasons.append('not-a-decimal-value')
            if field['unit'] not in ('V', 'mV', 'uV', 'A', 'mA', 'uA'):
                reasons.append('unsupported-evidence-unit')
            if not reasons:
                quantity = dict(value=str(value), unit=field['unit'])
                units.append((side, field, unit))
        available[side] = quantity
        qualifications[side] = dict(eligible=not reasons, reason_codes=reasons,
                                   association=deepcopy(association))
    if len(units) == 2:
        lower, upper = units
        if lower[1]['field'][:-len('_minimum')] != upper[1]['field'][:-len('_maximum')]:
            raise ValueError('Different parameter families for lower and upper bounds')
        # Do not construct an interval from different revisions/documents or entities.
        if not same_json(lower[1]['entity'], upper[1]['entity']) or lower[2]['source_record_id'] != upper[2]['source_record_id']:
            for side in ('lower', 'upper'):
                available[side] = None
                qualifications[side]['eligible'] = False
                qualifications[side]['reason_codes'].append('bound-source-or-revision-conflict')
    return dict(resolved=resolved, available=available, qualifications=qualifications)


def _build(root, plan_bytes, kernel, require_active):
    require(type(plan_bytes) is bytes and len(plan_bytes) <= MAX_REPORT_BYTES, 'Invalid plan bytes or byte budget')
    plan = strict_loads(plan_bytes.decode('utf-8'))
    me.schema('range-constraint-plan-v1.schema.json').validate(plan)
    require(type(plan['schema_version']) is int, 'Plan version must be integer')
    qualified = qualify_evidence(root, plan['packet_record_id'], plan['component_id'],
                                 plan['bounds'], plan['conditions'], require_active=require_active)
    resolved, available, qualifications = (qualified[k] for k in ('resolved', 'available', 'qualifications'))
    calculation = invoke_kernel(kernel, dict(schema_version=1, request_id=plan['check_id'],
                                              requested=plan['requested'], available=available))
    result = dict(schema_version=1, kind='range-constraint-evaluation', plan=plan,
                  canonical_plan_sha256=hashlib.sha256(eb.encode(plan)).hexdigest(),
                  packet_identity={k: resolved['provenance'][k] for k in ('packet_record_id', 'plan_record_id')},
                  qualifications=qualifications,
                  calculation=calculation, assessment='candidate-unreviewed',
                  engineering_approval='not-evaluated', condition_compatibility='not-evaluated',
                  limits=LIMITS.copy())
    me.schema('range-constraint-evaluation-v1.schema.json').validate(result)
    require(len(eb.encode(result)) <= MAX_REPORT_BYTES, 'Evaluation byte budget exceeded')
    return result


def build_evaluation(root, plan_bytes, kernel, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        return deepcopy(_build(root, plan_bytes, kernel, require_active))


def import_evaluation(root, plan_path, kernel):
    root, plan_path = d_path(root), d_path(plan_path)
    eb.require_write_scope(root)
    plan_bytes = limited_bytes(plan_path, MAX_REPORT_BYTES)
    with tempfile.TemporaryDirectory() as tmp:
        path = d_path(tmp)/'evaluation.json'
        with kb.store_lock(root):
            with eb.verification_scope(root, _locked=True):
                evaluation = _build(root, plan_bytes, kernel, True)
            path.write_bytes(eb.encode(evaluation))
            plan = evaluation['plan']
            record_id = kb._add(root, path, 'range-constraint://' + plan['check_id'], kind='pipeline-run',
                                derived_from=plan['packet_record_id'], license=me.COMPOSITE_LICENSE,
                                metadata={'role': ROLE})
    return dict(record_id=record_id, assessment='candidate-unreviewed', indexes='rebuild-required')


def resolve_evaluation(root, record_id, kernel, *, require_active=True):
    root = me.policy(root, require_active)
    with eb.verification_scope(root):
        records = eb.verified_records(root)
        active = {r['record_id'] for r in eb.active_records(records)}
        require(record_id not in kb.evaluation_record_ids(records), 'Evaluation-excluded constraint record')
        require(not require_active or record_id in active, 'Superseded constraint record')
        record, path = eb.load_record(root, record_id)
        require(record['kind'] == 'pipeline-run' and record.get('metadata') == {'role': ROLE}, 'Wrong constraint role')
        require(record['license'] == me.COMPOSITE_LICENSE, 'Wrong composite license')
        stored = strict_loads(limited_bytes(path, MAX_REPORT_BYTES).decode('utf-8'))
        me.schema('range-constraint-evaluation-v1.schema.json').validate(stored)
        require(record.get('derived_from') == stored['plan']['packet_record_id'], 'Wrong packet parent')
        expected = _build(root, eb.encode(stored['plan']), kernel, require_active)
        require(same_json(stored, expected), 'Constraint differs from evidence/kernel recomputation')
        current_provenance = me.resolve_packet(root, stored['plan']['packet_record_id'], require_active=require_active)['provenance']
        return deepcopy(dict(evaluation=stored, provenance=dict(record_id=record_id,
                             active=record_id in active and current_provenance['active'],
                             historical_access=not require_active, packet=current_provenance)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--kernel', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('build', 'import'):
        commands.add_parser(name).add_argument('--plan', type=Path, required=True)
    resolve = commands.add_parser('resolve')
    resolve.add_argument('--record', required=True)
    resolve.add_argument('--historical', action='store_true')
    args = parser.parse_args()
    if args.command == 'build': result = build_evaluation(args.root, limited_bytes(d_path(args.plan), MAX_REPORT_BYTES), args.kernel)
    elif args.command == 'import': result = import_evaluation(args.root, args.plan, args.kernel)
    else: result = resolve_evaluation(args.root, args.record, args.kernel, require_active=not args.historical)
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))


if __name__ == '__main__':
    main()
