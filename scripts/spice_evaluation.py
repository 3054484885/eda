"""Finite sampled numerical-testbench evaluation, without engineering approval."""
from copy import deepcopy
from decimal import Decimal, localcontext
import json
import math
from pathlib import Path

from jsonschema import Draft202012Validator
from spice_runner import strict_json, MAX_POINTS, MAX_SAMPLES, MAX_FILE

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / 'knowledge/schemas/spice-numerical-evaluation-v1.schema.json'


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def checked_json(value, maximum):
    data = json.dumps(value, allow_nan=False, ensure_ascii=True).encode('ascii')
    require(len(data) <= maximum, 'JSON input byte budget exceeded')
    # Large runner output uses the runner budget; strict_json has a 1 MiB cap.
    if maximum <= 1024*1024:
        strict_json(data)


def finite(value, *, sampled=False):
    require(type(value) in ((int, float) if sampled else (str,)), 'Finite numeric type required')
    if isinstance(value, float):
        require(math.isfinite(value), 'Finite sample required')
    parsed = Decimal(str(value))
    require(parsed.is_finite() and parsed.copy_abs() <= Decimal('1e18'), 'Finite bounded SI value required')
    return parsed


def validate_plan(plan):
    """Validate the plan without a report; analysis/node matching is later."""
    require(type(plan) is dict, 'Plan must be a JSON object')
    checked_json(plan, 1024*1024)
    schema = strict_json(SCHEMA.read_bytes())
    Draft202012Validator.check_schema(schema)
    Draft202012Validator(schema).validate(plan)
    require(type(plan['schema_version']) is int, 'Integer schema version required')
    metrics=plan['metrics']
    require(len({m['id'] for m in metrics}) == len(metrics), 'Duplicate metric id')
    for m in metrics:
        require((m['window'] is None) == (m['statistic']=='operating-point'), 'Statistic/window mismatch')
        if m['bounds'] is not None:
            require(finite(m['bounds']['lower_v']) <= finite(m['bounds']['upper_v']), 'Reversed metric bounds')
        if m['window'] is not None:
            w=m['window']
            require(0 <= finite(w['start_s']) < finite(w['end_s']), 'Invalid window interval')
            if w['max_gap_s'] is not None:
                require(finite(w['max_gap_s']) > 0, 'Positive max_gap_s required')


def evaluate(plan, report, numerical):
    """Caller verifies plan.report_sha256 against original immutable report bytes.

    `numerical` must be independently rebuilt from raw solver artifacts by the
    caller. This API does not hash a reserialized report or accept it as proof.
    """
    require(type(plan) is dict and type(report) is dict, 'JSON objects required')
    validate_plan(plan)
    checked_json(report, MAX_FILE)
    checked_json(numerical, MAX_FILE)
    metrics = plan['metrics']
    require(report.get('kind') == 'spice-model-simulation-report', 'Model simulation report required')
    require(type(report.get('summary')) is dict and type(report.get('diagnostics')) is list, 'Report status shape required')
    request = report.get('request')
    require(type(request) is dict and type(request.get('analysis')) is dict, 'Report analysis required')
    analysis = request['analysis'].get('type')
    require(analysis in ('op', 'tran'), 'Unsupported analysis')
    nodes = request.get('nodes')
    require(type(nodes) is list and all(type(n) is str for n in nodes), 'Report nodes required')
    for m in metrics:
        require(m['node'] in nodes and m['node'] != '0', 'Unsupported sampled node')
        if m['statistic'] == 'operating-point':
            require(analysis == 'op' and m['window'] is None, 'Operating-point requires op and null window')
        else:
            require(analysis == 'tran' and m['window'] is not None, 'Sample statistic requires tran and explicit window')
        if m['bounds'] is not None:
            lower, upper = (finite(m['bounds'][k]) for k in ('lower_v', 'upper_v'))
            require(lower <= upper, 'Reversed metric bounds')
        if m['window'] is not None:
            w = m['window']
            start, end = finite(w['start_s']), finite(w['end_s'])
            require(0 <= start < end, 'Invalid window interval')
            if w['max_gap_s'] is not None:
                require(finite(w['max_gap_s']) > 0, 'Positive max_gap_s required')

    available = (report.get('summary', {}).get('state') == 'completed'
                 and report.get('summary', {}).get('numerical_solution') == 'observed'
                 and report.get('diagnostics') == [] and numerical is not None)
    vectors, times = {}, None
    if numerical is not None:
        require(type(numerical) is dict and numerical.get('analysis') == analysis, 'Numerical analysis mismatch')
        points = numerical.get('points')
        require(type(points) is int and 1 <= points <= MAX_POINTS, 'Numerical points budget')
        raw_vectors = numerical.get('node_voltages_v')
        require(type(raw_vectors) is dict and len(raw_vectors)*points <= MAX_SAMPLES, 'Numerical vector budget')
        require(set(raw_vectors) == set(nodes)-{'0'}, 'Numerical node coverage mismatch')
        for node, values in raw_vectors.items():
            require(type(values) is list and len(values) == points, 'Numerical vector length mismatch')
            vectors[node] = [finite(v, sampled=True) for v in values]
        if analysis == 'op':
            require(points == 1 and numerical.get('time_s') is None, 'Operating point shape mismatch')
        else:
            raw_times = numerical.get('time_s')
            require(type(raw_times) is list and len(raw_times) == points, 'Time vector length mismatch')
            times = [finite(v, sampled=True) for v in raw_times]
            require(times[0] >= 0 and all(b > a for a,b in zip(times,times[1:])), 'Time order mismatch')

    results = []
    with localcontext() as context:
        context.prec = 50
        for m in metrics:
            value, reasons = None, []
            observations = {'selected_samples': 0, 'mean_basis': 'arithmetic-sample-mean-not-time-average', 'interpolation': 'none'}
            if not available:
                reasons.append('simulation-incomplete-diagnostics-or-numerical-unavailable')
            elif analysis == 'op':
                value = vectors[m['node']][0]
                observations['selected_samples'] = 1
            else:
                w=m['window']
                start,end=finite(w['start_s']),finite(w['end_s'])
                indices=[i for i,t in enumerate(times) if start <= t <= end]
                observations['selected_samples']=len(indices)
                observations['global_time_range_s']=[str(times[0]),str(times[-1])]
                gaps=[b-a for a,b in zip(times,times[1:]) if a < end and b > start]
                observations['maximum_covering_gap_s']=str(max(gaps)) if gaps else None
                if times[0] > start or times[-1] < end:
                    reasons.append('window-not-covered')
                if len(indices)<2:
                    reasons.append('insufficient-selected-samples')
                if w['max_gap_s'] is None:
                    reasons.append('sampling-gap-limit-unknown')
                elif gaps and max(gaps)>finite(w['max_gap_s']):
                    reasons.append('sampling-gap-exceeds-limit')
                if indices:
                    values=[vectors[m['node']][i] for i in indices]
                    statistic=m['statistic']
                    value={'sample-min':lambda:min(values),'sample-max':lambda:max(values),
                           'sample-mean':lambda:sum(values)/len(values),'sample-span':lambda:max(values)-min(values),
                           'sample-final':lambda:values[-1]}[statistic]()
                    observations['selected_time_range_s']=[str(times[indices[0]]),str(times[indices[-1]])]
            if m['bounds'] is None:
                reasons.append('threshold-bounds-unknown')
            if reasons or value is None:
                state='unknown'
            else:
                state='pass' if finite(m['bounds']['lower_v']) <= value <= finite(m['bounds']['upper_v']) else 'fail'
                reasons.append('within-closed-bounds' if state=='pass' else 'outside-closed-bounds')
            results.append(dict(id=m['id'],node=m['node'],statistic=m['statistic'],window=deepcopy(m['window']),bounds=deepcopy(m['bounds']),
                                state=state,value_v=str(value) if value is not None else None,observations=observations,reason=reasons))
    counts={state:sum(r['state']==state for r in results) for state in ('pass','fail','unknown')}
    overall='fail' if counts['fail'] else 'unknown' if counts['unknown'] else 'pass'
    model=report.get('mapping',{}).get('model')
    return dict(schema_version=1,kind='spice-numerical-evaluation',evaluation_id=plan['evaluation_id'],scope=plan['scope'],
                report_sha256=plan['report_sha256'],threshold_basis=deepcopy(plan['threshold_basis']),metrics=results,
                model_evidence=deepcopy(model),summary=dict(state=overall,counts=counts,engineering='unverified',
                applicability='not-evaluated',threshold_origin='caller-declared-not-independent'),
                limits=['Actual selected samples only; no interpolation or time-weighted mean.',
                        'Caller must verify original report bytes and rebuild numerical data from raw artifacts.',
                        'Developer numerical-testbench bounds are not independent engineering acceptance.'])
