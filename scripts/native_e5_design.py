"""Exact design records, document metadata and PCB numbering observations, without replay."""
from collections import Counter, defaultdict
import re

from .compare_jlceda_archive_records import Number, TOMBSTONE, same
from .native_e5_archive import _records, _require

LIMIT = 2**53 - 1
PLACEHOLDER = 'ELE_PLACEHOLDER'


def head_observation(before, after):
    def describe(payload):
        version = payload.get('version')
        time = payload.get('updateTime')
        comparable = isinstance(version, str) and type(time) is int
        return {'version_present': 'version' in payload, 'update_time_present': 'updateTime' in payload,
                'version_is_update_time_text': version == str(time) if comparable else None,
                'revision_present': 'revision' in payload}

    return {'source': describe(before[2]), 'archive': describe(after[2]),
            'client_changed': before[2]['client'] != after[2]['client'], 'revision_authority': 'unknown'}


def _unsigned(value):
    _require(isinstance(value, Number) and len(value.lexeme) <= 16
             and value.lexeme.isdecimal() and int(value.lexeme) <= LIMIT, 'invalid unsigned integer')
    return int(value.lexeme)


def _inventory(rows):
    groups = defaultdict(list)
    placeholders = {}
    numbers, other = defaultdict(set), Counter()
    for record in rows.values():
        shell, payload = record['shell'], record['payload']
        kind, key = shell['type'], shell['id']
        if kind == PLACEHOLDER:
            _require(isinstance(payload, dict) and set(payload) == {'dataType', 'max'}
                     and isinstance(payload['dataType'], str) and payload['dataType'].strip()
                     and set(shell) == {'type', 'id', 'ticket'}, 'invalid placeholder')
            maximum = _unsigned(payload['max'])
            groups[payload['dataType']].append(maximum)
            placeholders[key] = {'ticket': _unsigned(shell['ticket']), 'max': maximum, 'dataType': payload['dataType']}
        elif payload is not TOMBSTONE:
            if re.fullmatch(r'e(?:0|[1-9][0-9]*)', key):
                _require(len(key) <= 17 and int(key[1:]) <= LIMIT, 'numeric suffix out of range')
                numbers[kind].add(int(key[1:]))
            else:
                other[kind] += 1
    summary = {}
    for kind, values in groups.items():
        total, ids = sum(values), numbers[kind]
        _require(total <= LIMIT, 'placeholder sum out of range')
        summary[kind] = {'rows': len(values), 'sum_max': total, 'numeric_ids': len(ids),
                         'other_ids': other[kind], 'largest_suffix': max(ids, default=None),
                         'sum_plus_count_matches_span': total + len(ids) == max(ids) + 1 if ids else None}
    return placeholders, summary


def compare_design(before, after, source_locations, locations):
    head, left = _records(before, source_locations, design=True)
    peer, right = _records(after, locations, design=True)
    kind = head['payload']['docType']
    _require(kind in ('PCB', 'PANEL', 'SIMULATION', 'SIMULATION_SCH', 'SCH')
             and same(head['shell'], peer['shell'])
             and same({**head['payload'], 'client': peer['payload']['client']}, peer['payload']),
             'design document header differs')
    source, a = _inventory(left)
    archive, b = _inventory(right)
    _require(kind == 'PCB' or not (source or archive), 'unexpected placeholder outside PCB')
    counts = Counter()
    changes, deleted, raw_differences = [], [], []
    types = Counter()
    for key in sorted(left.keys() | right.keys()):
        x, y = left.get(key), right.get(key)
        first = x or y
        identity, primitive = first['shell']['id'], first['shell']['type']
        if x and y:
            _require(y['shell']['id'] == identity and y['shell']['type'] == primitive, 'record identity changed')
            if x['raw'] != y['raw']:
                raw_differences.append([identity, x['locator']['line_number'], y['locator']['line_number'],
                                        'added-terminator' if x['raw'] + b'|' == y['raw'] else 'other'])
        if primitive != PLACEHOLDER:
            _require(x and y and same(x['shell'], y['shell']) and same(x['payload'], y['payload']),
                     'non-placeholder record missing or changed')
            if x['payload'] is TOMBSTONE:
                deleted.append([identity, primitive, x['locator']['line_number'], y['locator']['line_number']])
            else:
                types[primitive] += 1
            continue
        if x and y and same(x['shell'], y['shell']) and same(x['payload'], y['payload']):
            counts['unchanged'] += 1
            continue
        state = 'changed' if x and y else 'source_only' if x else 'archive_only'
        counts[state] += 1
        record = {'id': identity, 'state': state}
        if x:
            record['source'] = {**source[identity], 'line': x['locator']['line_number']}
        if y:
            record['archive'] = {**archive[identity], 'line': y['locator']['line_number']}
        changes.append(record)
    groups = [{'data_type': t, 'source': a.get(t), 'archive': b.get(t),
               'sum_equal': a[t]['sum_max'] == b[t]['sum_max'] if t in a and t in b else None}
              for t in sorted(a.keys() | b.keys())]
    order = [[key for key, row in side.items() if row['shell']['type'] != PLACEHOLDER] for side in (left, right)]
    return {'non_placeholder_rows': sum(types.values()) + len(deleted), 'live_by_type': dict(sorted(types.items())),
            'non_placeholder_order_changed': order[0] != order[1], 'tombstones': len(deleted),
            'deletion_locations': deleted, 'raw_pair_differences': raw_differences,
            'placeholders': {**{k: counts[k] for k in ('unchanged', 'changed', 'source_only', 'archive_only')},
                             'groups': groups, 'changes': changes, 'meaning': 'unknown'}}
