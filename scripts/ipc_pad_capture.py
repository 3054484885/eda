"""Compare PCB pad observations with IPC records or saved PCB declarations."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from decimal import Decimal
from hashlib import sha256
import json
import sys
from pathlib import Path

from bounded_io import limited_bytes
from epro2_source import (
    MAX_BROWSER_CAPTURE, _artifact_digest, _require_shape,
    d_path, decode_browser_artifact_pair, strict_metadata_json, valid_browser_field as _field, valid_browser_id as _id,
)
from ipc356_source import parse_ipc356

MAX_IPC_BYTES = 512 * 1024
MAX_PAD_ROWS = 4096
MAX_REPORTED_LOCATORS = 12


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


def _position(pad, ipc, scale):
    return Decimal(str(pad['x'])) * scale, Decimal(str(pad['y'])) * scale, ipc['x'], ipc['y']


def _translation_bounds(points, sx, sy):
    offsets_x = [ix - sx * x for x, _, ix, _ in points]
    offsets_y = [iy - sy * y for _, y, _, iy in points]
    return ((max(offsets_x) - 1, min(offsets_x) + 1), (max(offsets_y) - 1, min(offsets_y) + 1))


def _relative_positions(pairs, scale):
    points = [_position(pad, ipc, scale) for pad, ipc in pairs]
    checks = dict(points=len(points), tolerance_ipc_units=1, matching_orientations=[])
    if len(points) < 3:
        return dict(state='insufficient-coordinate-pairs', **checks), None
    x0, y0, _, _ = points[0]
    direction = next(((x-x0, y-y0) for x, y, _, _ in points if (x, y) != (x0, y0)), None)
    if direction is None or not any(direction[0]*(y-y0) != direction[1]*(x-x0) for x, y, _, _ in points):
        return dict(state='insufficient-coordinate-pairs', **checks), None
    matching = checks['matching_orientations']
    bounds = None
    for sx, sy in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
        candidate = _translation_bounds(points, sx, sy)
        if all(lower <= upper for lower, upper in candidate):
            matching.append({'x_sign': sx, 'y_sign': sy})
            bounds = candidate
    state = ('relative-position-candidate' if len(matching) == 1
             else 'ambiguous-orientation' if matching else 'position-conflict')
    return dict(state=state, **checks), bounds if len(matching) == 1 else None


def _repeat_positions(observed, exported, relative, bounds, scale, unavailable):
    addresses = [key for key in observed.keys() | exported.keys()
                 if max(len(observed.get(key, ())), len(exported.get(key, ()))) > 1]
    result = dict(state='calibration-unavailable', groups=len(addresses), state_counts={}, samples=[])
    resolved = []
    if unavailable:
        result['state'] = unavailable
        return result, []
    if bounds is None:
        return result, []
    orientation, = relative['matching_orientations']
    sx, sy = orientation['x_sign'], orientation['y_sign']
    common = bounds
    counts = Counter()
    for address in sorted(addresses):
        pads, rows = observed.get(address, ()), exported.get(address, ())
        matches = []
        if len(pads) == len(rows) == 2:
            for order in (rows, rows[::-1]):
                offsets = _translation_bounds([_position(pad, row, scale) for (_, pad), row in zip(pads, order)], sx, sy)
                allowed = tuple((max(lo, low), min(hi, high)) for (lo, hi), (low, high) in zip(bounds, offsets))
                if all(lo <= hi for lo, hi in allowed):
                    matches.append((order, allowed))
            state = ('unique-position-candidate' if len(matches) == 1 else
                     'ambiguous-position' if matches else 'position-conflict')
        else:
            state = 'unsupported-group-size'
        counts[state] += 1
        sample = dict(state=state, pad_rows=[index for index, _ in pads[:MAX_REPORTED_LOCATORS]],
                      ipc_lines=[row['line'] for row in rows[:MAX_REPORTED_LOCATORS]])
        if len(matches) == 1:
            order, allowed = matches[0]
            common = tuple((max(lo, low), min(hi, high)) for (lo, hi), (low, high) in zip(common, allowed))
            resolved.extend((index, pad, row) for (index, pad), row in zip(pads, order))
            sample['pairs'] = [dict(pad_row=index, ipc_line=row['line']) for (index, _), row in zip(pads, order)]
        if len(result['samples']) < MAX_REPORTED_LOCATORS:
            result['samples'].append(sample)
    if any(lo > hi for lo, hi in common):
        result['state'] = 'shared-translation-conflict'
    else:
        result['state'] = 'position-candidates' if counts['unique-position-candidate'] == len(addresses) else 'incomplete'
    if result['state'] != 'position-candidates':
        for sample in result['samples']:
            sample.pop('pairs', None)
    result['state_counts'] = dict(counts)
    return result, resolved if result['state'] == 'position-candidates' else []


def compare_ipc_pads(pads, ipc, *, repeat_body_stable=True, observation_v1=False):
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
    samples = []
    unresolved_reasons, unresolved_samples = Counter(), []
    singleton_pairs = [(rows[0][0], rows[0][1], exported[key][0])
                       for key, rows in observed.items() if len(rows) == len(exported.get(key, ())) == 1]
    pairs = [(pad, row) for _, pad, row in singleton_pairs]
    # Quantized interchange coordinates are tenth-mil (CUST 0) or micrometre (CUST 1).
    scale = Decimal('10') if ipc['units'] == 0 else Decimal('25.4')
    relative, bounds = _relative_positions(pairs, scale)
    repeated, resolved = None, []
    if counts['duplicate_pcb_keys'] or counts['duplicate_ipc_keys']:
        unavailable = None
        if not repeat_body_stable:
            unavailable = 'ipc-body-changed'
        elif ipc['coverage']['has_non_primary_images'] or ipc['coverage']['has_multiple_images']:
            unavailable = 'ipc-image-scope-unsupported'
        repeated, resolved = _repeat_positions(observed, exported, relative, bounds, scale, unavailable)
    counts['unique_pairs'] = len(singleton_pairs)
    checked_pairs = singleton_pairs + (resolved if observation_v1 else [])
    if observation_v1:
        counts.update(resolved_repeat_pairs=len(resolved), matched_entity_pairs=len(checked_pairs),
                      unresolved_repeat_nets=0)
    for ordinal, (index, pad, ipc_row) in enumerate(checked_pairs):
        pcb_net, ipc_net = pad['net'], ipc_row['net']
        if ipc['has_net_aliases'] or pcb_net in (None, '', 'N/C') or ipc_net in ('', 'N/C'):
            counts['unresolved_nets'] += 1
            if ordinal >= len(singleton_pairs):
                counts['unresolved_repeat_nets'] += 1
            reasons = [reason for reason, applies in (
                ('ipc-alias-table', ipc['has_net_aliases']),
                ('ipc-empty', ipc_net == ''),
                ('ipc-nc-token', ipc_net == 'N/C'),
                ('pcb-null', pcb_net is None),
                ('pcb-empty', pcb_net == ''),
                ('pcb-nc-token', pcb_net == 'N/C'),
            ) if applies]
            unresolved_reasons.update(reasons)
            if len(unresolved_samples) < MAX_REPORTED_LOCATORS:
                unresolved_samples.append({'pad_row': index, 'ipc_line': ipc_row['line'], 'reasons': reasons})
        elif pcb_net == ipc_net:
            counts['equal_named_nets'] += 1
        else:
            counts['conflicting_named_nets'] += 1
            if len(samples) < MAX_REPORTED_LOCATORS:
                samples.append({'pad_row': index, 'ipc_line': ipc_row['line']})
    if counts['conflicting_named_nets']:
        named_net_state = 'named-conflict'
    elif not counts['unique_pairs']:
        named_net_state = 'no-unique-pairs'
    elif not counts['equal_named_nets']:
        named_net_state = 'no-named-pairs'
    elif counts['unresolved_nets']:
        named_net_state = 'partial'
    else:
        named_net_state = 'all-unique-pairs-agree'
    comparison = {**counts, 'address_samples': address_samples, 'net_conflict_samples': samples,
                  'relative_positions': relative, 'named_net_evidence': {
                      'state': named_net_state, 'unresolved_reasons': dict(sorted(unresolved_reasons.items())),
                      'unresolved_samples': unresolved_samples,
                  }}
    if repeated is not None:
        comparison['repeat_positions'] = repeated
    if observation_v1:
        comparison['observation_policy'] = 'observation-v1'
    return comparison


def _comparison_blockers(comparison, *exports):
    blockers = [label for key, label in (('has_non_primary_images', 'non-primary-ipc-image'),
                                         ('has_multiple_images', 'multiple-ipc-images'))
                if any(export['coverage'][key] for export in exports)]
    duplicate_keys = () if comparison.get('resolved_repeat_pairs') else ('duplicate_pcb_keys', 'duplicate_ipc_keys')
    blockers.extend(key for key in ('pcb_only_keys', 'ipc_only_keys', *duplicate_keys,
                                    'conflicting_named_nets') if comparison[key])
    if comparison.get('unresolved_repeat_nets'):
        blockers.append('unresolved_repeat_nets')
    if comparison['relative_positions']['state'] != 'relative-position-candidate':
        blockers.append(comparison['relative_positions']['state'])
    return blockers


def _compare_ipc_pair(encoded, receipt, pads, byte_state_error, *, observation_v1=False):
    a, b = decode_browser_artifact_pair(encoded, receipt, 'ipc_before', 'ipc_after', MAX_IPC_BYTES)
    byte_state = 'same-bytes' if a == b else 'different-bytes'
    if receipt.get('ipc_byte_state') != byte_state:
        raise ValueError(byte_state_error)
    before = parse_ipc356(a)
    after = before if byte_state == 'same-bytes' else parse_ipc356(b)
    same_body = before['body_sha256'] == after['body_sha256']
    comparison = compare_ipc_pads(pads, before, repeat_body_stable=same_body, observation_v1=observation_v1)
    blockers = ([] if same_body else ['ipc-noncomment-records-changed']) + _comparison_blockers(comparison, before, after)
    observed = dict(ipc_byte_state=byte_state, ipc_noncomment_body='same' if same_body else 'different',
                    ipc_coverage=before['coverage'], ipc_net_aliases_declared=before['has_net_aliases'])
    return observed, comparison, blockers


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
    if receipt['extension_version'] not in ('0.21.0', '0.22.0', '0.23.0', '0.24.0', '0.25.0', '0.26.0') or any(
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
    observation, comparison, blockers = _compare_ipc_pair(packet, receipt, pads, 'IPC byte state mismatch')
    return {
        'schema_version': 1, 'kind': 'jlceda-ipc-pad-capture-check',
        'state': 'blocked' if blockers else 'candidate-checked', 'blockers': blockers,
        'capture_sha256': sha256(raw).hexdigest(), **observation,
        'ipc_before': receipt['ipc_before'], 'ipc_after': receipt['ipc_after'],
        'pad_observation': stamp, 'comparison': comparison,
        'host_authenticated': False, 'common_revision': 'unknown', 'design_wide_coverage': 'unverified',
        'physical_mapping': 'not-verified', 'engineering_verified': False,
    }


def _typed_pad_rows(raw, project, pcb):
    packet = strict_metadata_json(raw)
    if (not isinstance(packet, dict) or packet.get('type') != 'response' or packet.get('version') != 'v1'
            or packet.get('ok') is not True or packet.get('mutationContextAvailable') is not True
            or type(packet.get('seqAbandoned')) is not int or packet['seqAbandoned'] != 0):
        raise ValueError('Expected a complete v1 typed PCB response')
    tab = None
    for name in ('context', 'mutationContext'):
        context = packet.get(name)
        identity = (project, pcb, 'pcb')
        if (not isinstance(context, dict)
                or tuple(context.get(k) for k in ('projectUuid', 'documentUuid', 'documentType')) != identity):
            raise ValueError('Typed pad project or PCB identity mismatch')
        observed_tab = context.get('tabId')
        if not (_id(observed_tab) or observed_tab == pcb + '@' + project) or (tab and tab != observed_tab):
            raise ValueError('Typed pad tab identity mismatch')
        tab = observed_tab

    result = packet.get('result')
    if not isinstance(result, dict) or result.get('partial') is not False or result.get('incomplete') is not False:
        raise ValueError('Incomplete typed PCB pad response')
    components = result.get('components')
    if (not isinstance(components, list) or not 1 <= len(components) <= MAX_PAD_ROWS
            or type(result.get('count')) is not int or result['count'] != len(components)):
        raise ValueError('Invalid typed PCB component count')
    rows, designators, identities = [], {}, {}
    for component_index, component in enumerate(components, 1):
        if not isinstance(component, dict):
            raise ValueError('Invalid typed PCB component')
        component_id, designator, pads = (component.get(k) for k in ('primitiveId', 'designator', 'pads'))
        if (not _field(component_id) or not _field(designator) or component_id in designators
                or not isinstance(pads, list) or len(rows) + len(pads) > MAX_PAD_ROWS):
            raise ValueError('Invalid typed PCB component or pad identity')
        availability, failures, errors = (component.get(key, default) for key, default in (
            ('availability', {}), ('padFailures', []), ('captureErrors', {}),
        ))
        if (not isinstance(availability, dict) or availability.get('pads', 'available') != 'available'
                or failures != [] or not isinstance(errors, dict) or 'pads' in errors):
            raise ValueError('Incomplete typed PCB component pad capture')
        designators[component_id] = designator
        uid = component.get('uniqueId')
        identities[component_id] = (uid if _field(uid) else None, component_index)
        fields = {'primitiveId', 'padNumber', 'net', 'x', 'y'}
        for pad_index, pad in enumerate(pads, 1):
            if not isinstance(pad, dict) or not fields <= pad.keys() or not _field(pad['primitiveId']):
                raise ValueError('Invalid typed PCB pad fields')
            rows.append((dict(component_id=component_id, primitive_id=pad['primitiveId'], designator=designator,
                              number=pad['padNumber'], net=pad['net'], x=pad['x'], y=pad['y']),
                         dict(component_index=component_index, pad_index=pad_index)))
    coverage = result.get('coverage')
    counts = coverage.get('pads') if isinstance(coverage, dict) else None
    expected = dict(available=len(components), failed=0, geometryAvailable=len(rows), geometryUnavailable=0,
                    notRequested=0, observed=len(rows), requested=True, serialized=len(rows), unavailable=0)
    if not isinstance(counts, dict) or any(type(counts.get(key)) is not type(value) or counts[key] != value
                                           for key, value in expected.items()):
        raise ValueError('Typed PCB pad coverage mismatch')
    rows.sort(key=lambda item: (item[0]['component_id'].encode('utf-16-be'), item[0]['primitive_id'].encode('utf-16-be')))
    return rows, designators, identities


def _inspect_native_ipc_pads(ipc_path, pads_path, project, pcb):
    from compare_jlceda_archive_records import read, safe_path

    ipc_file, pads_file = safe_path(ipc_path), safe_path(pads_path)
    ipc_raw, pads_raw = read(ipc_file, MAX_IPC_BYTES), read(pads_file, MAX_BROWSER_CAPTURE)
    ipc = parse_ipc356(ipc_raw)
    typed = _typed_pad_rows(pads_raw, project, pcb)
    report = _native_ipc_pad_report(ipc_raw, pads_raw, ipc, typed)
    if read(ipc_file, MAX_IPC_BYTES) != ipc_raw or read(pads_file, MAX_BROWSER_CAPTURE) != pads_raw:
        raise ValueError('Native IPC or pad input changed during inspection')
    return report


def _native_ipc_pad_report(ipc_raw, pads_raw, ipc, typed, *, observation_v1=False):
    pad_rows, components, _ = typed
    comparison = compare_ipc_pads([row for row, _ in pad_rows], ipc, observation_v1=observation_v1)
    for sample in comparison['named_net_evidence']['unresolved_samples']:
        sample['typed_locator'] = pad_rows[sample['pad_row'] - 1][1]
    locations = {index for samples in comparison['address_samples'].values()
                 for sample in samples for index in sample.get('pad_rows', ())}
    locations.update(sample['pad_row'] for sample in comparison['net_conflict_samples'])
    locations.update(index for sample in comparison.get('repeat_positions', {}).get('samples', ())
                     for index in sample['pad_rows'])
    blockers = _comparison_blockers(comparison, ipc)
    return {
        'schema_version': 1, 'kind': 'jlceda-native-ipc-pad-check', 'input_binding': 'caller-supplied-files',
        'state': 'blocked' if blockers else 'candidate-checked', 'blockers': blockers,
        'ipc': dict(bytes=len(ipc_raw), sha256=sha256(ipc_raw).hexdigest(), body_sha256=ipc['body_sha256']),
        'typed_pads': dict(bytes=len(pads_raw), sha256=sha256(pads_raw).hexdigest(),
                           components=len(components), count=len(pad_rows), position_unit='mil'),
        'ipc_coverage': ipc['coverage'], 'ipc_net_aliases_declared': ipc['has_net_aliases'], 'comparison': comparison,
        'typed_pad_locators': [dict(pad_row=index, **pad_rows[index - 1][1]) for index in sorted(locations)],
        'ipc_document_binding': 'unverified', 'host_authenticated': False, 'common_revision': 'unknown',
        'design_wide_coverage': 'unverified', 'physical_mapping': 'not-verified', 'engineering_verified': False,
    }


def _enet_pad_evidence(enet, typed, enet_identity_error):
    pad_rows, _, identities = typed
    counts = dict(observed_enet_keys=sum(len(component['pinInfoMap']) for component in enet['components'].values()),
                  typed_pad_entities=len(pad_rows), eligible_enet_keys=0, eligible_typed_keys=0,
                  equal_named_keys=0, unresolved_net_keys=0,
                  repeated_typed_pad_keys=0, enet_only_keys=0, typed_only_keys=0,
                  conflicting_designators=0, unresolved_designators=0, conflicting_named_nets=0,
                  conflicting_enet_pin_numbers=0, missing_typed_uids=0, duplicate_typed_uids=0)
    samples = defaultdict(list)

    def observe(state, **locators):
        counts[state] += 1
        if len(samples[state]) < MAX_REPORTED_LOCATORS:
            samples[state].append(dict(state=state, **locators))

    by_uid = defaultdict(list)
    for uid, component_index in identities.values():
        if uid is not None:
            by_uid[uid].append(component_index)
        else:
            observe('missing_typed_uids', typed=[dict(component_index=component_index)])
    ambiguous = {uid for uid, indexes in by_uid.items() if len(indexes) > 1}
    for uid in sorted(ambiguous):
        observe('duplicate_typed_uids', typed=[dict(component_index=index) for index in by_uid[uid][:MAX_REPORTED_LOCATORS]])

    logical, observed = {}, defaultdict(list)
    for component_index, (uid, component) in enumerate(enet['components'].items(), 1):
        if uid in ambiguous:
            continue
        designator = component['props'].get('Designator')
        for pin_index, (number, pin) in enumerate(component['pinInfoMap'].items(), 1):
            props = pin.get('props')
            locator = dict(component_index=component_index, pin_index=pin_index)
            if isinstance(props, dict) and 'Pin Number' in props and props['Pin Number'] != number:
                observe('conflicting_enet_pin_numbers', enet=locator)
                continue
            logical[uid, number] = (designator, pin['net'], locator)
    for pad, locator in pad_rows:
        uid, _ = identities[pad['component_id']]
        if uid is not None and uid not in ambiguous:
            observed[uid, pad['number']].append((pad, locator))
    counts.update(eligible_enet_keys=len(logical), eligible_typed_keys=len(observed))

    def known_net(net):
        return _field(net) and net.strip().upper() != 'N/C'

    for key in sorted(logical.keys() | observed.keys()):
        pin_info, pad_infos = logical.get(key), observed.get(key, ())
        locators = {'typed': [locator for _, locator in pad_infos[:MAX_REPORTED_LOCATORS]]}
        if pin_info is not None:
            locators['enet'] = pin_info[2]
        if len(pad_infos) > 1:
            observe('repeated_typed_pad_keys', **locators)
        if pin_info is None or not pad_infos:
            observe('typed_only_keys' if pin_info is None else 'enet_only_keys', **locators)
            continue
        designator, net, _ = pin_info
        if not _field(designator):
            observe('unresolved_designators', **locators)
        elif any(pad['designator'] != designator for pad, _ in pad_infos):
            observe('conflicting_designators', **locators)
        elif known_net(net) and any(known_net(pad['net']) and pad['net'] != net for pad, _ in pad_infos):
            observe('conflicting_named_nets', **locators)
        elif not known_net(net) or any(not known_net(pad['net']) for pad, _ in pad_infos):
            observe('unresolved_net_keys', **locators)
        else:
            counts['equal_named_keys'] += 1

    blockers = [key for key in ('conflicting_designators', 'unresolved_designators', 'conflicting_named_nets',
                                'conflicting_enet_pin_numbers', 'missing_typed_uids', 'duplicate_typed_uids') if counts[key]]
    if enet_identity_error is not None:
        blockers.append(enet_identity_error)
    scope_gaps = [key for key in ('enet_only_keys', 'typed_only_keys') if counts[key]]
    state = 'blocked' if blockers else 'partial' if scope_gaps else 'candidate-checked'
    priority = blockers + scope_gaps + ['unresolved_net_keys', 'repeated_typed_pad_keys']
    differences = [sample for label in priority for sample in samples[label]][:MAX_REPORTED_LOCATORS]
    return dict(schema_version=1, kind='jlceda-enet-pad-check', scope='emitted-enet-vs-observed-pcb',
                state=state, blockers=blockers, scope_gaps=scope_gaps, comparison=counts,
                difference_samples=differences, common_revision='unknown',
                design_wide_coverage='unverified', physical_mapping='not-verified', engineering_verified=False)


def _inspect_archive_pads(archive_path, pads_path, project, page, pcb):
    from compare_jlceda_archive_records import read, safe_path
    from epro2_source import MAX_ARCHIVE, _checked_saved_bodies, _native_archive_documents, inspect_bytes

    archive_file, pads_file = safe_path(archive_path), safe_path(pads_path)
    archive_raw, pads_raw = read(archive_file, MAX_ARCHIVE), read(pads_file, MAX_BROWSER_CAPTURE)
    summary, source = inspect_bytes(archive_raw)
    if summary['project_metadata'].get('uuid') != project:
        raise ValueError('Unexpected archive project identity')
    board, documents, projection = _native_archive_documents(source, page, pcb)
    if not all(supported for _, supported in _checked_saved_bodies(
        documents, page, pcb, native=True, projected=projection['documents'] if projection else (),
    )):
        raise ValueError('Unsupported saved design records')
    declarations = _archive_pad_declarations(documents[('PCB', pcb)][0])
    typed = _typed_pad_rows(pads_raw, project, pcb)
    addresses = _pad_index([pad for pad, _ in typed[0]])
    report = _archive_pad_report(
        declarations, typed, (project, board, page, pcb),
        dict(bytes=len(archive_raw), sha256=summary['archive_sha256']),
        dict(bytes=len(pads_raw), sha256=sha256(pads_raw).hexdigest()),
        sum(len(pads) > 1 for pads in addresses.values()),
    )
    if read(archive_file, MAX_ARCHIVE) != archive_raw or read(pads_file, MAX_BROWSER_CAPTURE) != pads_raw:
        raise ValueError('Archive or typed pad input changed during inspection')
    return report


def _archive_pad_declarations(rows):
    components = set()
    for _, shell, value in rows:
        if shell['type'] == 'COMPONENT':
            if not isinstance(value, dict) or not _field(shell['id']):
                raise ValueError('Invalid archive component')
            components.add(shell['id'])
    refs, declared = {}, {}
    for line, shell, value in rows:
        if shell['type'] == 'ATTR' and isinstance(value, dict) and value.get('key') == 'Designator':
            parent = value.get('parentId')
            if isinstance(parent, str) and parent in components:
                if parent in refs or not _field(value.get('value')):
                    raise ValueError('Ambiguous archive component designator')
                refs[parent] = value['value']
        if shell['type'] != 'PAD_NET':
            continue
        key = strict_metadata_json(shell['id'].encode('utf-8')) if isinstance(shell['id'], str) else None
        net = value.get('padNet') if isinstance(value, dict) else None
        if (not isinstance(key, list) or len(key) != 4 or key[0] != 'PAD_NET'
                or not all(_field(item) for item in key[1:]) or key[1] not in components
                or not _field(net, allow_empty=True)):
            raise ValueError('Invalid archive PAD_NET declaration')
        _, component, number, local_pad = key
        identity = (component, component + local_pad)
        if identity in declared or len(declared) >= MAX_PAD_ROWS:
            raise ValueError('Duplicate archive pad identity or pad limit exceeded')
        declared[identity] = (number, net, shell.get('ticket'), line)
    return components, refs, declared


def _archive_pad_report(declarations, observation, scope, archive_stamp, typed_stamp, duplicate_addresses):
    project, board, page, pcb = scope
    components, refs, declared = declarations
    typed_rows, typed_components, _ = observation
    typed = {(pad['component_id'], pad['primitive_id']): (pad, locator) for pad, locator in typed_rows}
    counts, differences = Counter(), []
    for identity in sorted(declared.keys() | typed.keys()):
        number, net, ticket, line = declared.get(identity, (None, None, None, b''))
        pad, locator = typed.get(identity, ({}, {}))
        if not line or not pad:
            state = 'only_typed' if not line else 'only_archive'
        elif number != pad['number'] or refs.get(identity[0]) != pad['designator']:
            state = 'address_mismatch'
        elif pad['net'] is None:
            state = 'net_unavailable'
        elif net != pad['net']:
            state = 'net_mismatch'
        elif net and (not _field(net) or net.strip().upper() == 'N/C'):
            state = 'net_unresolved'
        else:
            counts['equal_named' if net else 'equal_empty'] += 1
            continue
        counts[state] += 1
        if len(differences) < MAX_REPORTED_LOCATORS:
            differences.append(dict(state=state, archive_ticket=ticket,
                                    archive_row_sha256=sha256(line).hexdigest() if line else None, **locator))

    blockers = sorted(set(counts) - {'equal_named', 'equal_empty'})
    if refs != typed_components or components != typed_components.keys():
        blockers.append('component-declarations-differ')
    return {
        'schema_version': 1, 'kind': 'jlceda-archive-pad-check', 'state': 'blocked' if blockers else 'candidate-checked',
        'blockers': blockers, 'input_binding': 'caller-supplied-files',
        'project_uuid': project, 'board_uuid': board, 'page_uuid': page, 'pcb_uuid': pcb,
        'archive': dict(archive_stamp, components=len(components), pads=len(declared)),
        'typed_pads': dict(bytes=typed_stamp['bytes'], sha256=typed_stamp['sha256'], components=len(typed_components),
                           pads=len(typed)),
        'comparison': dict(counts), 'difference_samples': differences,
        'duplicate_typed_addresses': duplicate_addresses,
        'common_revision': 'unknown', 'design_wide_coverage': 'unverified',
        'physical_mapping': 'not-verified', 'engineering_verified': False,
    }


def _inspect_scoped_ipc(run_file, expected_pcb):
    from compare_jlceda_archive_records import read, safe_path

    path = safe_path(run_file)
    raw = read(path, MAX_BROWSER_CAPTURE)
    report = strict_metadata_json(raw)
    if (not isinstance(report, dict) or type(report.get('schema_version')) is not int or report['schema_version'] != 1
            or report.get('kind') != 'sealed-pcb-ipc-result' or report.get('state') != 'pcb-ipc-observed'):
        raise ValueError('Expected completed sealed PCB IPC observation')
    reader, observed = report.get('pcb-reader'), report.get('ipc_observation')
    if (not isinstance(reader, dict) or not isinstance(observed, dict) or observed.get('pcb_uuid') != expected_pcb
            or reader.get('state') != 'host-process-bound-candidate' or reader.get('job_state') != 'candidate'):
        raise ValueError('Scoped PCB IPC reader or PCB identity mismatch')
    probe_path = safe_path(path.parent / 'pcb-reader' / 'probe-result.json')
    if reader.get('run_root') != str(probe_path.parent):
        raise ValueError('Scoped PCB IPC retained run location mismatch')
    limit = 16 * 1024 * 1024
    probe_raw = read(probe_path, limit)
    probe_digest = sha256(probe_raw).hexdigest()
    if probe_digest != reader.get('host_receipt_sha256'):
        raise ValueError('Scoped PCB IPC host receipt digest mismatch')
    probe = strict_metadata_json(probe_raw)
    if (not isinstance(probe, dict) or probe.get('mode') != 'pcb-ipc-readonly'
            or probe.get('status') != 'probe-operations-returned' or probe.get('design_write') != 'not-run'
            or probe.get('project_bytes_unchanged') is not True or probe.get('supervisor_run_id') != reader.get('run_id')):
        raise ValueError('Scoped PCB IPC host receipt does not describe a read-only run')
    host = probe.get('host_observation')
    editor = host.get('editor') if isinstance(host, dict) else None
    if (not isinstance(editor, dict) or editor.get('ui_scope') != 'pcb-ipc-readonly'
            or editor.get('window_destroyed') is not True):
        raise ValueError('Scoped PCB IPC editor closure is missing')
    handshake = editor.get('handshake')
    payload = handshake.get('payload') if isinstance(handshake, dict) else None
    capture = payload.get('ipc') if isinstance(payload, dict) else None
    _require_shape(capture, {'project_uuid', 'pcb_uuid', 'tab_id', 'ipc_before', 'ipc_after', 'pads'})
    if (capture['project_uuid'] != observed.get('project_uuid') or capture['pcb_uuid'] != expected_pcb
            or not _id(capture['project_uuid'])):
        raise ValueError('Scoped PCB IPC frame identity mismatch')
    stamp = observed.get('pad_observation')
    pads = capture['pads']
    # The host receipt byte digest binds the rows without reserializing JS numbers.
    if (not isinstance(stamp, dict) or stamp.get('position_unit') != 'mil' or not isinstance(pads, list)
            or type(stamp.get('count')) is not int or len(pads) != stamp['count']):
        raise ValueError('Scoped PCB IPC pad observation mismatch')
    encoded = {}
    for side in ('ipc_before', 'ipc_after'):
        _require_shape(capture[side], {'base64', 'size'})
        encoded[side] = capture[side]['base64']
        if not isinstance(observed.get(side), dict) or capture[side]['size'] != observed[side].get('bytes'):
            raise ValueError('Scoped PCB IPC file envelope mismatch')
    observation, comparison, blockers = _compare_ipc_pair(encoded, observed, pads, 'Scoped PCB IPC byte equality mismatch')
    if read(path, MAX_BROWSER_CAPTURE) != raw or read(probe_path, limit) != probe_raw:
        raise ValueError('Scoped PCB IPC retained inputs changed during inspection')
    return {
        'schema_version': 1, 'kind': 'jlceda-scoped-pcb-ipc-check', 'state': 'blocked' if blockers else 'candidate-checked',
        'blockers': blockers, 'coordinator_sha256': sha256(raw).hexdigest(), 'host_receipt_sha256': probe_digest,
        'ipc_before': observed['ipc_before'], 'ipc_after': observed['ipc_after'], **observation,
        'pad_count': len(pads), 'comparison': comparison,
        'host_authenticated': False, 'common_revision': 'unknown', 'physical_mapping': 'not-verified',
        'design_wide_coverage': 'unverified', 'engineering_verified': False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--input', help='Private extension capture JSON')
    mode.add_argument('--ipc', help='Original IPC-D-356A file')
    mode.add_argument('--archive', help='Original EPRO2 archive with PCB pad declarations')
    mode.add_argument('--scoped-run', help='Retained sealed PCB IPC coordinator-result.json')
    parser.add_argument('--typed-pads', help='Original EasyEDA Agent v1 PCB pad response')
    parser.add_argument('--expected-project')
    parser.add_argument('--expected-page')
    parser.add_argument('--expected-pcb')
    args = parser.parse_args()
    extras = (args.typed_pads, args.expected_project, args.expected_pcb)
    if (args.ipc is not None or args.archive is not None) and (not extras[0] or not all(map(_id, extras[1:]))):
        parser.error('--ipc and --archive require --typed-pads, --expected-project and --expected-pcb')
    if args.archive is not None and not _id(args.expected_page):
        parser.error('--archive requires --expected-page')
    if args.archive is None and args.expected_page is not None:
        parser.error('--expected-page requires --archive')
    if args.input is not None and any(value is not None for value in extras):
        parser.error('Typed pad and expected identity arguments require --ipc')
    if args.scoped_run is not None and (not _id(args.expected_pcb) or any(value is not None for value in extras[:2])):
        parser.error('--scoped-run requires only --expected-pcb')
    try:
        d_path(Path.cwd())
        if args.ipc is not None:
            checked = _inspect_native_ipc_pads(args.ipc, *extras)
        elif args.archive is not None:
            checked = _inspect_archive_pads(args.archive, args.typed_pads, args.expected_project,
                                            args.expected_page, args.expected_pcb)
        elif args.scoped_run is not None:
            checked = _inspect_scoped_ipc(args.scoped_run, args.expected_pcb)
        else:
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
