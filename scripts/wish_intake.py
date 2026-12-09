"""Bounded explicit power clauses to candidate requirements; never general wish understanding."""
from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
import re

import component_screen as cs
import evidence_base as eb
import range_constraints as rc
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

LABELS = {'输入电压': ('input_voltage', 'V'),
          '输出电压': ('output_voltage', 'V'),
          '输出电流': ('output_current', 'A'),
          '器件供电电压': ('supply_voltage', 'V')}
NUMBER = r'[+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)'
CLAUSE = re.compile(
    rf'(?P<label>{"|".join(LABELS)})\s*[:：]?\s*'
    rf'(?P<lo>{NUMBER})\s*(?P<lu>mV|uV|V|mA|uA|A)?\s*'
    rf'(?:~|～|至|到)\s*(?P<hi>{NUMBER})\s*(?P<hu>mV|uV|V|mA|uA|A)')


def draft_wish(text, requirements_id, kernel):
    """Each nonblank semicolon/newline clause is represented, including unsupported text.

    Offsets are Python Unicode code point offsets, end-exclusive into unchanged text.
    Whole-clause matching prevents qualifiers, negations and alternative scopes being
    silently stripped. Duplicate parameters are all withheld pending clarification.
    """
    require(type(text) is str and 0 < len(text) <= 4096 and text.strip(), 'Invalid wish length')
    pieces = [(m.start(), m.end(), m.group()) for m in re.finditer(r'[^;；\r\n]+', text)
              if m.group().strip()]
    require(0 < len(pieces) <= 32, 'Wish clause budget exceeded; no truncation')
    matches = [CLAUSE.fullmatch(quote.strip()) for _, _, quote in pieces]
    counts = Counter(LABELS[m['label']][0] for m in matches if m)
    items, observations = [], []
    for index, ((start, end, quote), match) in enumerate(zip(pieces, matches), 1):
        item_id = f'clause-{index}'
        reason = 'unsupported-clause'
        criterion = None
        if match:
            parameter, dimension = LABELS[match['label']]
            lo_unit, hi_unit = match['lu'] or match['hu'], match['hu']
            if counts[parameter] > 1:
                reason = 'repeated-parameter-needs-clarification'
            elif len(match['lo']) > 400 or len(match['hi']) > 400:
                reason = 'numeric-representation-budget-exceeded'
            elif lo_unit[-1] != dimension or hi_unit[-1] != dimension:
                reason = 'unit-dimension-mismatch'
            else:
                criterion = dict(kind='range', parameter=parameter,
                    requested=dict(lower=dict(value=match['lo'], unit=lo_unit),
                                   upper=dict(value=match['hi'], unit=hi_unit)), conditions={})
                reason = 'explicit-range-candidate'
        item = dict(id=item_id, priority='required',
                    origin=dict(kind='user-declaration', text=quote), criterion=criterion)
        if criterion is not None:
            # The existing C++ consumer validates exact unit-aware interval ordering.
            # Tool failures propagate; do not relabel an unavailable kernel as bad user input.
            calculation = rc.invoke_kernel(kernel, dict(schema_version=1, request_id=item_id,
                requested=criterion['requested'], available=dict(lower=None, upper=None)))
            if calculation['response']['status'] != 'indeterminate':
                criterion = None
                reason = 'invalid-range'
        if criterion is None:
            item['criterion'] = dict(kind='unimplemented', domain='other', description=quote)
        items.append(item)
        observations.append(dict(requirement_id=item_id, start=start, end=end, quote=quote, reason=reason))
    spec = dict(schema_version=1, kind='product-requirements', requirements_id=requirements_id,
                product_intent=text, items=items)
    cs.validate_requirements(eb.encode(spec), kernel)
    return dict(schema_version=1, kind='wish-intake-draft', assessment='candidate-unreviewed',
        parser_version='explicit-power-clauses-v1', requirements=spec, clauses=observations,
        conditions_policy='No conditions inferred; empty conditions cannot match conditioned evidence.',
        selection_decision='not-made', engineering_authorized=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--wish-file', type=Path, required=True)
    parser.add_argument('--requirements-id', required=True)
    parser.add_argument('--kernel', type=Path, required=True)
    parser.add_argument('--output-dir', type=Path, required=True)
    args = parser.parse_args()
    source, output = d_path(args.wish_file), d_path(args.output_dir)
    value = draft_wish(limited_bytes(source, 16384).decode('utf-8'), args.requirements_id, args.kernel)
    # Validate everything before creating an exclusive, D-only output folder.
    require(output.parent.is_dir(), 'Output parent must exist')
    output.mkdir(exist_ok=False)
    (output/'draft.json').write_bytes(eb.encode(value))
    (output/'requirements.json').write_bytes(eb.encode(value['requirements']))
    print(eb.encode(dict(output_dir=str(output), assessment=value['assessment'])).decode('utf-8'))


if __name__ == '__main__':
    main()
