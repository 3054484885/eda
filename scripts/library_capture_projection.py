"""Project verified library traces into source-bound number diagnostics.

Only one explicit symbol subpart is compared with the complete returned footprint.
The full capture remains embedded; no geometry or physical mapping is inferred.
"""
from __future__ import annotations

import argparse
from collections import Counter
from copy import deepcopy
import json
import os
from pathlib import Path

from jsonschema import Draft202012Validator, ValidationError

import evidence_base as eb
import kb
import library_pin_correspondence as lpc
import library_source_correspondence as source
from enet_module_store import d_path, limited_bytes
from pin_candidates import pin_identifier
from verify_jlceda_library import validate_report as validate_capture
from verify_jlceda_probe import require, same_json, strict_loads

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / 'knowledge/schemas/library-capture-projection-v1.schema.json'
MAX_BYTES = 32 * 1024 * 1024
LIMITATIONS = [
    'Capture consistency and declared capture method do not authenticate a live host or producer.',
    'Expected manufacturer, MPN and package are caller declarations, not inferred from library UUIDs.',
    'Only the selected symbol subpart is projected; the footprint is the complete returned inventory.',
    'Coordinates, names, electrical types and other raw properties remain in the capture, not the normalized number input.',
    'Withheld numbers become null only in the lossy input; exact raw numbers, reasons and locations remain here.',
    'Equal number strings do not establish physical pin-pad correspondence or package applicability.',
    'No design authorization, EDA mutation, ERC/DRC, simulation or engineering validation.',
]


def validator():
    return Draft202012Validator(json.loads(SCHEMA.read_text('utf-8')))


def project(report: dict, request: dict) -> dict:
    contract = validator()
    # Validate the consumer request against the same artifact as the result.
    request_validator = Draft202012Validator({'$defs': contract.schema['$defs'], '$ref': '#/$defs/request'})
    request_validator.validate(request)
    require(len(eb.encode(report)) <= MAX_BYTES, 'Capture exceeds byte budget')
    checked = validate_capture(report)
    result = dict(schema_version=1, kind='library-capture-projection',
                  capture_report=deepcopy(report), capture_report_sha256=lpc.canonical_hash(report),
                  request=deepcopy(request), capture_validation=checked,
                  state='capture-incomplete', selected_subpart=None,
                  selection_scope='selected-subpart-vs-full-returned-footprint',
                  subparts=[], footprint=None, normalized_assets=None, shortages=[],
                  implementation_sha256=kb.file_digest(Path(__file__)),
                  schema_sha256=kb.file_digest(SCHEMA),
                  assets_schema_sha256=kb.file_digest(source.SCHEMA),
                  physical_pin_correspondence='not-proven', completeness='not-proven',
                  design_use='not-authorized', producer_assurance='caller-declared-not-authenticated',
                  limitations=list(LIMITATIONS))
    if checked['state'] != 'observed':
        result['shortages'] = ['capture-incomplete-no-partial-assets']
        contract.validate(result)
        require(len(eb.encode(result)) <= MAX_BYTES, 'Projection exceeds byte budget')
        return result

    reads = report['invocation']['value']['reads']
    device = next(r['value'] for r in reads if r['operation'] == 'device-before')
    links = device['association']
    geometries = [(i, r) for i, r in enumerate(reads) if r['operation'] == 'symbol-geometry']
    names = device['subPartNames'] or [None]
    selected = request['subpart']
    if selected is None and len(names) == 1:
        selected = names[0]
    elif selected is not None:
        require(selected in names, 'Requested subpart is not in the verified inventory')
    selection_ready = len(names) == 1 or selected is not None
    result['selected_subpart'] = selected
    result['state'] = 'projected-candidate' if selection_ready else 'selection-required'
    if not selection_ready:
        result['shortages'].append('explicit-subpart-selection-required')
    if len(names) > 1:
        result['shortages'].append('unselected-subparts-not-merged')

    # Count presence across parts separately from duplicates within each part.
    part_presence = Counter(number for _, row in geometries
                            for number in {p['pinNumber'] for p in row['value']['pins']})

    def rows(items, symbolic):
        number_key, id_key = ('pinNumber', 'pinId') if symbolic else ('padNumber', 'padId')
        counts = Counter(item[number_key] for item in items)
        mapped = []
        for i, item in enumerate(items):
            number = item[number_key]
            reasons = []
            if not number:
                reasons.append('empty-number')
            elif not pin_identifier(number):
                reasons.append('unsupported-single-pin-number')
            if counts[number] > 1:
                reasons.append('duplicate-number-within-geometry')
            if symbolic and part_presence[number] > 1:
                reasons.append('shared-number-across-subparts')
            mapped.append(dict(item_index=i, item_id=item[id_key], raw_number=number,
                               state='withheld' if reasons else 'candidate', reasons=reasons,
                               normalized_number=None if reasons else number))
        return mapped

    for part, (index, row) in zip(names, geometries):
        mapped = rows(row['value']['pins'], True)
        result['subparts'].append(dict(subpart=part, trace_index=index,
                                       selected=selection_ready and part == selected, pins=mapped))
        if not mapped:
            result['shortages'].append('empty-symbol-geometry')
        result['shortages'].extend('symbol-' + reason for item in mapped for reason in item['reasons'])
    fp_index, fp_row = next((i, r) for i, r in enumerate(reads) if r['operation'] == 'footprint-geometry')
    pads = rows(fp_row['value']['pads'], False)
    result['footprint'] = dict(trace_index=fp_index, pads=pads)
    if not pads:
        result['shortages'].append('empty-footprint-geometry')
    result['shortages'].extend('footprint-' + reason for item in pads for reason in item['reasons'])
    chosen = next((p for p in result['subparts'] if p['selected']), None)
    if selection_ready and (not chosen['pins'] or not pads):
        result['state'] = 'empty-inventory'
    elif selection_ready:
        def identity(v):
            output = dict(uuid=v['uuid'], library_uuid=v['libraryUuid'])
            require(all(isinstance(s, str) and bool(s.strip()) and s == s.strip()
                        for s in output.values()), 'Non-exact asset identity')
            return output
        assets = dict(schema_version=1, expected_identity=deepcopy(request['expected_identity']),
                      device=dict(identity=identity(device), symbol_ref=identity(links['symbol']),
                                  footprint_ref=identity(links['footprint'])),
                      symbol=dict(identity=identity(links['symbol']),
                                  pins=[dict(number=p['normalized_number']) for p in chosen['pins']]),
                      footprint=dict(identity=identity(links['footprint']),
                                     pads=[dict(number=p['normalized_number']) for p in pads]))
        assets['capture'] = dict(method=request['capture_method'], host_version=report['request']['cli_version'],
                                 captured_at=None, response_sha256={
                                     k: lpc.canonical_hash(assets[k]) for k in ('device', 'symbol', 'footprint')})
        # Retain each asset's own library UUID. There is no common-library assumption.
        Draft202012Validator(json.loads(source.SCHEMA.read_text('utf-8'))).validate(assets)
        result['normalized_assets'] = assets
    result['shortages'] = sorted(set(result['shortages']))
    contract.validate(result)
    require(len(eb.encode(result)) <= MAX_BYTES, 'Projection exceeds byte budget')
    return deepcopy(result)


def validate_projection(value: dict) -> dict:
    validator().validate(value)
    rebuilt = project(value['capture_report'], value['request'])
    require(same_json(value, rebuilt), 'Projection must match complete current replay')
    return rebuilt


def compare_source(root: Path, proposal_id: str, projection: dict) -> dict:
    """Consume only a full replayed projection; never accept caller-normalized assets."""
    root = d_path(root)
    kb.checked_id(proposal_id)
    checked = validate_projection(projection)
    assets = checked['normalized_assets']
    comparison = source.build(root, proposal_id, assets) if assets is not None else None
    return dict(schema_version=1, kind='capture-source-number-diagnostic',
                projection=checked, proposal_record_id=proposal_id, source_comparison=comparison,
                source_binding='replayed' if comparison is not None else 'not-run',
                state='compared-candidate' if comparison is not None else 'withheld',
                selection_scope=checked['selection_scope'], shortages=checked['shortages'],
                completeness='not-proven', physical_pin_correspondence='not-proven',
                design_use='not-authorized')


def export(report_path: Path, request_path: Path, output: Path, *, root=None, proposal_id=None) -> dict:
    report_path, request_path = d_path(report_path), d_path(request_path)
    output = lpc.checked_output(report_path, d_path(output))
    require(output != request_path, 'Output must not overwrite request')
    require((root is None) == (proposal_id is None), 'Root and proposal must be supplied together')
    if root is not None:
        root = d_path(root)
        require(not output.is_relative_to(root), 'Output must stay outside explicit knowledge root')
    report = strict_loads(limited_bytes(report_path, MAX_BYTES).decode('utf-8'))
    request = strict_loads(limited_bytes(request_path, 64 * 1024).decode('utf-8'))
    projection = project(report, request)
    result = compare_source(root, proposal_id, projection) if root is not None else projection
    raw = eb.encode(result)
    require(len(raw) <= MAX_BYTES, 'Diagnostic exceeds byte budget')
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--request', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--root', type=Path)
    parser.add_argument('--proposal')
    args = parser.parse_args()
    try:
        value = export(args.report, args.request, args.out, root=args.root, proposal_id=args.proposal)
    except (ValueError, OSError, RecursionError, TypeError, KeyError, ValidationError) as exc:
        print(json.dumps(dict(ok=False, error=str(exc)), ensure_ascii=True))
        return 1
    print(json.dumps(dict(ok=True, state=value['state'], design_use=value['design_use']), ensure_ascii=True))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
