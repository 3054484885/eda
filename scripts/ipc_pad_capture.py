"""Compare PCB pad observations with IPC test-point records. No electrical approval."""
from __future__ import annotations

import argparse
from collections import defaultdict
from decimal import Decimal
from hashlib import sha256
import json
import re
import sys
from pathlib import Path

from bounded_io import limited_bytes
from epro2_source import (
    MAX_BROWSER_CAPTURE, _artifact_digest, _require_shape,
    d_path, decode_browser_artifact, strict_metadata_json,
)
from ipc356_source import parse_ipc356

MAX_IPC_BYTES = 512 * 1024
MAX_PAD_ROWS = 4096
MAX_REPORTED_LOCATORS = 12


def _id(value):
    return isinstance(value, str) and re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', value) is not None


def _field(value, allow_empty=False):
    return (isinstance(value, str) and len(value.encode('utf-16-le')) <= 256
            and (allow_empty or bool(value.strip()))
            and not re.search(r'[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]', value))


def _pad_index(rows):
    by_address = defaultdict(list)
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_PAD_ROWS:
        raise ValueError('Invalid PCB pad count')
    previous = None
    designs, components = {}, {}
    for index, row in enumerate(rows, 1):
        _require_shape(row, {'component_id', 'primitive_id', 'designator', 'number', 'net', 'x', 'y'})
        component, primitive, designator, number, net = (
            row[key] for key in ('component_id', 'primitive_id', 'designator', 'number', 'net')
        )
        if not all(_field(value) for value in (component, primitive, designator, number)):
            raise ValueError('Invalid PCB pad address')
        if net is not None and not _field(net, allow_empty=True):
            raise ValueError('Invalid PCB pad net')
        if any(type(row[key]) not in (int, float) or abs(row[key]) > 10**9 for key in ('x', 'y')):
            raise ValueError('Invalid PCB pad coordinates')
        identity = (component.encode('utf-16-be'), primitive.encode('utf-16-be'))
        if previous is not None and identity <= previous:
            raise ValueError('Unordered or duplicate PCB pad identity')
        previous = identity
        if designs.setdefault(designator, component) != component or components.setdefault(component, designator) != designator:
            raise ValueError('Ambiguous PCB designator')
        by_address[(designator, number)].append((index, row))
    return by_address


def _relative_positions(pairs, units):
    # Quantized interchange coordinates are tenth-mil (CUST 0) or micrometre (CUST 1).
    scale = Decimal('10') if units == 0 else Decimal('25.4')
    points = [(Decimal(str(pad['x'])) * scale, Decimal(str(pad['y'])) * scale, ipc['x'], ipc['y'])
              for pad, ipc in pairs]
    checks = dict(points=len(points), tolerance_ipc_units=1, matching_orientations=[])
    if len(points) < 3:
        return dict(state='insufficient-coordinate-pairs', **checks)
    x0, y0, _, _ = points[0]
    direction = next(((x-x0, y-y0) for x, y, _, _ in points if (x, y) != (x0, y0)), None)
    if direction is None or not any(direction[0]*(y-y0) != direction[1]*(x-x0) for x, y, _, _ in points):
        return dict(state='insufficient-coordinate-pairs', **checks)
    matching = checks['matching_orientations']
    for sx, sy in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
        offsets_x = [ix-sx*x for x, _, ix, _ in points]
        offsets_y = [iy-sy*y for _, y, _, iy in points]
        if max(offsets_x)-min(offsets_x) <= 2 and max(offsets_y)-min(offsets_y) <= 2:
            matching.append({'x_sign': sx, 'y_sign': sy})
    state = ('relative-position-candidate' if len(matching) == 1
             else 'ambiguous-orientation' if matching else 'position-conflict')
    return dict(state=state, **checks)


def compare_ipc_pads(pads, ipc):
    observed, exported = _pad_index(pads), defaultdict(list)
    ignored = 0
    for row in ipc['records']:
        if row['operation'] == '367' or row['reference'] == 'VIA' or not row['reference'] or not row['pin']:
            ignored += 1
            continue
        exported[(row['reference'], row['pin'])].append(row)
    counts = dict(unique_pairs=0, equal_named_nets=0, conflicting_named_nets=0, unresolved_nets=0,
                  outside_component_scope=ignored)
    address_samples = {}
    for side, entries, other, locator, position in (
        ('pcb', observed, exported, 'pad_rows', lambda item: item[0]),
        ('ipc', exported, observed, 'ipc_lines', lambda item: item['line']),
    ):
        side_only, duplicate = f'{side}_only_keys', f'duplicate_{side}_keys'
        counts.update({side_only: 0, duplicate: 0})
        address_samples.update({side_only: [], duplicate: []})
        for address, rows in entries.items():
            for field, applies in ((side_only, address not in other), (duplicate, len(rows) > 1)):
                if applies:
                    counts[field] += 1
                    if len(address_samples[field]) < MAX_REPORTED_LOCATORS:
                        address_samples[field].append({
                            'occurrences': len(rows),
                            locator: [position(row) for row in rows[:MAX_REPORTED_LOCATORS]],
                        })
    pairs, samples = [], []
    for address, observed_rows in observed.items():
        ipc_rows = exported.get(address, [])
        if len(observed_rows) != 1 or len(ipc_rows) != 1:
            continue
        index, pad = observed_rows[0]
        ipc_row = ipc_rows[0]
        counts['unique_pairs'] += 1
        pairs.append((pad, ipc_row))
        if ipc['has_net_aliases'] or pad['net'] in (None, '', 'N/C') or ipc_row['net'] in ('', 'N/C'):
            counts['unresolved_nets'] += 1
        elif pad['net'] == ipc_row['net']:
            counts['equal_named_nets'] += 1
        else:
            counts['conflicting_named_nets'] += 1
            if len(samples) < MAX_REPORTED_LOCATORS:
                samples.append({'pad_row': index, 'ipc_line': ipc_row['line']})
    return {**counts, 'address_samples': address_samples, 'net_conflict_samples': samples,
            'relative_positions': _relative_positions(pairs, ipc['units'])}


def inspect_ipc_pad_capture(raw):
    if not 1 <= len(raw) <= MAX_BROWSER_CAPTURE:
        raise ValueError('IPC capture byte budget exceeded')
    packet = strict_metadata_json(raw)
    _require_shape(packet, {'kind', 'schema_version', 'receipt', 'ipc_before', 'ipc_after', 'pads_json'})
    if packet['kind'] != 'eda-browser-ipc-pad-capture' or type(packet['schema_version']) is not int or packet['schema_version'] != 1:
        raise ValueError('Unsupported browser IPC capture')
    receipt = packet['receipt']
    fixed = {
        'schema_version': 1, 'kind': 'eda-browser-online-context',
        'origin_authority': 'unknown', 'revision_authority': 'unknown', 'fresh_readback': 'not-run',
        'design_write': 'not-run', 'project_export': 'not-checked', 'engineering_verified': False,
        'state': 'ipc-pad-candidate', 'reason': None, 'design_wide_coverage': 'unverified',
        'physical_mapping': 'not-run', 'ipc_api': 'PCB_ManufactureData.getIpcD356AFile',
    }
    _require_shape(receipt, fixed.keys() | {'extension_version', 'context', 'project_modified_at', 'ipc_before',
                                          'ipc_after', 'ipc_byte_state', 'pad_observation'})
    if receipt['extension_version'] not in ('0.21.0', '0.22.0') or any(
            type(receipt[key]) is not type(value) or receipt[key] != value for key, value in fixed.items()):
        raise ValueError('Unsupported browser IPC receipt state')
    context = receipt['context']
    _require_shape(context, {'project_id', 'pcb_id', 'tab_id', 'document_type'})
    project, pcb, tab = (context[key] for key in ('project_id', 'pcb_id', 'tab_id'))
    if (type(context['document_type']) is not int or context['document_type'] != 3
            or not _id(project) or not _id(pcb) or not (_id(tab) or tab == pcb + '@' + project)):
        raise ValueError('Invalid browser PCB identity')
    timestamp = receipt['project_modified_at']
    if timestamp is not None and not _field(timestamp):
        raise ValueError('Invalid browser modification timestamp')
    stamp = receipt['pad_observation']
    _require_shape(stamp, {'bytes', 'sha256', 'count', 'position_unit'})
    if stamp['position_unit'] != 'mil' or not isinstance(packet['pads_json'], str):
        raise ValueError('Unsupported pad observation units or shape')
    pads_bytes = packet['pads_json'].encode('utf-8')
    if not _artifact_digest(pads_bytes, stamp, MAX_BROWSER_CAPTURE):
        raise ValueError('Pad observation byte digest mismatch')
    pads = strict_metadata_json(pads_bytes)
    if not isinstance(pads, list) or type(stamp['count']) is not int or stamp['count'] != len(pads):
        raise ValueError('Pad observation count mismatch')
    a, b = (decode_browser_artifact(packet[side], receipt[side], MAX_IPC_BYTES)
            for side in ('ipc_before', 'ipc_after'))
    byte_state = 'same-bytes' if a == b else 'different-bytes'
    if receipt['ipc_byte_state'] != byte_state:
        raise ValueError('IPC byte state mismatch')
    before = parse_ipc356(a)
    after = before if byte_state == 'same-bytes' else parse_ipc356(b)
    same_body = before['body_sha256'] == after['body_sha256']
    comparison = compare_ipc_pads(pads, before)
    blockers = []
    if not same_body:
        blockers.append('ipc-noncomment-records-changed')
    if before['coverage']['has_non_primary_images'] or after['coverage']['has_non_primary_images']:
        blockers.append('non-primary-ipc-image')
    if before['coverage']['has_multiple_images'] or after['coverage']['has_multiple_images']:
        blockers.append('multiple-ipc-images')
    blockers.extend(key for key in ('pcb_only_keys', 'ipc_only_keys', 'duplicate_pcb_keys', 'duplicate_ipc_keys',
                                    'conflicting_named_nets') if comparison[key])
    if comparison['relative_positions']['state'] != 'relative-position-candidate':
        blockers.append(comparison['relative_positions']['state'])
    return {
        'schema_version': 1, 'kind': 'jlceda-ipc-pad-capture-check',
        'state': 'blocked' if blockers else 'candidate-checked', 'blockers': blockers,
        'capture_sha256': sha256(raw).hexdigest(), 'ipc_byte_state': byte_state,
        'ipc_noncomment_body': 'same' if same_body else 'different', 'ipc_coverage': before['coverage'],
        'ipc_net_aliases_declared': before['has_net_aliases'],
        'ipc_before': receipt['ipc_before'], 'ipc_after': receipt['ipc_after'],
        'pad_observation': stamp, 'comparison': comparison,
        'host_authenticated': False, 'common_revision': 'unknown', 'design_wide_coverage': 'unverified',
        'physical_mapping': 'not-verified', 'engineering_verified': False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', required=True, help='Private JSON captured on D:')
    args = parser.parse_args()
    try:
        d_path(Path.cwd())
        requested = Path(args.input)
        path = d_path(requested)
        if requested.is_symlink() or not path.is_file():
            raise ValueError('Explicit regular capture file required')
        raw = limited_bytes(path, MAX_BROWSER_CAPTURE)
        checked = inspect_ipc_pad_capture(raw)
        if limited_bytes(path, MAX_BROWSER_CAPTURE) != raw:
            raise ValueError('IPC capture changed during inspection')
        print(json.dumps(checked))
        return 0 if checked['state'] == 'candidate-checked' else 3
    except (OSError, ValueError, RuntimeError) as exc:
        print(json.dumps({'error': str(exc)}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
