"""Inspect typed model proposals against unchanged wishes; no semantic or EDA approval."""
from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import re
import unicodedata

import component_screen as cs
import evidence_base as eb
import module_evidence as me
import range_constraints as rc
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require, strict_loads

SCHEMA_NAME = 'wish-candidates-v1.schema.json'
MAX_RESPONSE_BYTES = 128 * 1024
UNITS = {
    'input_voltage': {'V', 'mV', 'uV'}, 'output_voltage': {'V', 'mV', 'uV'},
    'supply_voltage': {'V', 'mV', 'uV'}, 'output_current': {'A', 'mA', 'uA'},
    'cost': {'CNY'}, 'pcb_layers': {'count'},
}


def parse_response(payload):
    require(type(payload) is bytes and len(payload) <= MAX_RESPONSE_BYTES, 'Candidate response byte budget exceeded')
    value = strict_loads(payload.decode('utf-8'))
    me.schema(SCHEMA_NAME).validate(value)
    require(type(value['schema_version']) is int, 'Candidate version must be integer')
    ids = [c['id'] for c in value['claims']]
    require(len(ids) == len(set(ids)), 'Duplicate candidate ID')
    return value


def occurrences(source, quote):
    """Include overlapping occurrences; never silently choose the first match."""
    result, offset = [], 0
    while True:
        start = source.find(quote, offset)
        if start < 0:
            return result
        result.append(dict(start=start, end=start + len(quote)))
        offset = start + 1


def representation_issues(claim):
    """Internal consistency only. No text entailment, unit conversion or design arithmetic."""
    a, issues = claim['assertion'], []
    if a['kind'] == 'quantity':
        if a['unit'] not in UNITS[a['parameter']]:
            issues.append('parameter-unit-mismatch')
        expected = {'exact': 1, 'upper-bound': 1, 'lower-bound': 1, 'closed-range': 2}
        if a['relation'] in expected and len(a['values']) != expected[a['relation']]:
            issues.append('relation-arity-mismatch')
        if a['relation'] == 'one-of' and (len(a['values']) < 2 or len(set(a['values'])) != len(a['values'])):
            issues.append('alternatives-require-distinct-representations')
        if a['parameter'] == 'pcb_layers' and any(not re.fullmatch(r'[0-9]+', v) for v in a['values']):
            issues.append('layer-count-requires-integer-representation')
        for condition in a['conditions']:
            if condition['quote'] not in claim['quote']:
                issues.append('condition-quote-outside-claim')
    elif a['kind'] == 'lock' and a['entity_quote'] not in claim['quote']:
        issues.append('lock-entity-outside-claim')
    elif a['kind'] == 'dimensions':
        names = [axis['name'] for axis in a['axes'] if axis['name'] != 'unspecified']
        if len(names) != len(set(names)):
            issues.append('repeated-dimension-axis')
    return sorted(set(issues))


def inspect_candidates(source, payload, requirements_id, kernel):
    require(type(source) is str and 0 < len(source) <= 4096 and source.strip(), 'Invalid wish length')
    response = parse_response(payload)
    covered, observations = [False] * len(source), []
    for claim in response['claims']:
        spans = occurrences(source, claim['quote'])
        issues = representation_issues(claim)
        a, calculation = claim['assertion'], None
        if (a['kind'] == 'quantity' and not issues and a['parameter'] not in ('cost', 'pcb_layers')
                and a['relation'] in ('exact', 'closed-range')):
            calculation = rc.invoke_kernel(kernel, dict(schema_version=1, request_id=claim['id'],
                requested=dict(lower=dict(value=a['values'][0], unit=a['unit']),
                               upper=dict(value=a['values'][-1], unit=a['unit'])),
                available=dict(lower=None, upper=None)))
            if calculation['response']['status'] != 'indeterminate':
                issues.append('invalid-numeric-interval')
        anchor = 'unique' if len(spans) == 1 else 'absent' if not spans else 'ambiguous'
        if anchor == 'unique':
            for index in range(spans[0]['start'], spans[0]['end']):
                covered[index] = True
        observations.append(dict(claim_id=claim['id'], source_anchor=anchor, spans=spans,
            representation_issues=issues, numeric_check=calculation,
            semantic_state='not-evaluated', engineering_authorized=False))

    # Return exact contiguous residuals, including punctuation/whitespace surrounding content.
    residuals = []
    for match in re.finditer(r'0+', ''.join('1' if x else '0' for x in covered)):
        text = source[match.start():match.end()]
        if any(not c.isspace() and not unicodedata.category(c).startswith('P') for c in text):
            residuals.append(dict(start=match.start(), end=match.end(), quote=text))

    # Entire unchanged intent is a required unresolved guard, even if quote coverage is complete.
    # Exact quoting cannot detect an omitted constraint inside a broad matching quote.
    # This is the existing consumer contract, not a second store or a semantic approval API.
    items = [dict(id='model-semantic-review-required', priority='required',
        origin=dict(kind='user-declaration', text=source),
        criterion=dict(kind='unimplemented', domain='other', description=source))]
    for index, claim in enumerate(response['claims']):
        if observations[index]['source_anchor'] == 'unique':
            items.append(dict(id=f'model-claim-{index + 1}', priority='required',
                origin=dict(kind='user-declaration', text=claim['quote']),
                criterion=dict(kind='unimplemented', domain='other', description=claim['quote'])))
    spec = dict(schema_version=1, kind='product-requirements', requirements_id=requirements_id,
                product_intent=source, items=items)
    cs.validate_requirements(eb.encode(spec), kernel)
    return dict(schema_version=1, kind='wish-candidate-inspection', source_text=source,
        source_utf8_sha256=hashlib.sha256(source.encode('utf-8')).hexdigest(),
        response_sha256=hashlib.sha256(payload).hexdigest(), response=response,
        observations=observations, residuals=residuals,
        span_convention='Unchanged source Unicode code points, zero-based, end-exclusive; not UTF-16 offsets.',
        quote_coverage='has-residuals' if residuals else 'no-content-residuals',
        coverage_scope='Unique lexical spans only; neither semantic completeness nor entailment.',
        alternatives_scope='Representation uniqueness only; numeric equivalence and feasibility not evaluated.',
        assessment='candidate-unreviewed', selection_decision='not-made', engineering_authorized=False,
        requirements=spec)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--wish-file', type=Path, required=True)
    parser.add_argument('--response-file', type=Path, required=True)
    parser.add_argument('--requirements-id', required=True)
    parser.add_argument('--kernel', type=Path, required=True)
    parser.add_argument('--output-dir', type=Path, required=True)
    args = parser.parse_args()
    source, response, output = [d_path(p) for p in (args.wish_file, args.response_file, args.output_dir)]
    source_bytes, response_bytes = limited_bytes(source, 16384), limited_bytes(response, MAX_RESPONSE_BYTES)
    value = inspect_candidates(source_bytes.decode('utf-8'), response_bytes, args.requirements_id, args.kernel)
    value['source_file_sha256'] = hashlib.sha256(source_bytes).hexdigest()
    require(output.parent.is_dir(), 'Output parent must exist')
    output.mkdir(exist_ok=False)
    (output/'source.txt').write_bytes(source_bytes)
    (output/'response.json').write_bytes(response_bytes)
    (output/'inspection.json').write_bytes(eb.encode(value))
    (output/'requirements.json').write_bytes(eb.encode(value['requirements']))
    print(eb.encode(dict(output_dir=str(output), assessment=value['assessment'],
        engineering_authorized=False)).decode('utf-8'))


if __name__ == '__main__':
    main()
