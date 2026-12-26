"""Bound page + its embedded symbols only. No changes to either document."""
from collections import Counter

from .compare_jlceda_archive_records import Number, TOMBSTONE, exact_record, record_key, same, unsupported
from .native_e5_archive import _identity, _require

Y = {
    'COMPONENT': ('y',), 'PIN': ('y',), 'TEXT': ('y',), 'ATTR': ('y',),
    'CANVAS': ('originY',), 'LINE': ('startY', 'endY'), 'RECT': ('dotY1', 'dotY2'),
    'ARC': ('startY', 'referY', 'endY'), 'TABLE': ('startY',), 'OBJ': ('startY',),
    'CIRCLE': ('centerY',), 'ELLIPSE': ('centerY',),
}
GEOMETRY = {'COMPONENT': ('x', 'y', 'rotation', 'isMirror'), 'PIN': ('x', 'y'),
            'LINE': ('startX', 'startY', 'endX', 'endY', 'lineGroup')}


def _records(rows, locations):
    _identity(rows, locations)
    body = {}
    for row in rows[1:]:
        record = exact_record(row, locations[id(row)], {})
        key, error = record_key(record)
        _require(not error and key not in body and unsupported(record) in (None, 'tombstone-replay-not-supported'),
                 'ambiguous or unsupported page record')
        body[key] = record
    return exact_record(rows[0], locations[id(rows[0])], {}), body


def _axis_change(kind, left, right, counts):
    # Construct an expected payload only for comparison. The kernel receives the
    # archive's own coordinates, never the values calculated by this predicate.
    _require(isinstance(left, dict) and isinstance(right, dict) and left.get('yAxisDirection') == 'up'
             and 'yAxisDirection' not in right, 'unexpected payload change')
    expected = dict(left)
    del expected['yAxisDirection']
    flips = 0

    def check(a, b, fields):
        nonlocal flips
        _require(isinstance(a, dict) and isinstance(b, dict), 'invalid point')
        out = dict(a)
        for key in fields:
            _require(key in a and key in b, 'missing ordinate')
            x, y = a[key], b[key]
            if kind == 'ATTR' and x is None and y is None:
                counts['null_ordinates'] += 1
                continue
            _require(isinstance(x, Number) and isinstance(y, Number) and x.value.copy_negate() == y.value,
                     'ordinate not exactly negated')
            if x.value:
                flips += 1
            else:
                _require(same(x, y), 'zero spelling changed')
                counts['zero_ordinates'] += 1
            out[key] = y
        return out

    if kind == 'POLY':
        a, b = left.get('points'), right.get('points')
        _require(isinstance(a, list) and isinstance(b, list) and len(a) == len(b) > 0, 'invalid POLY')
        expected['points'] = [check(x, y, ('y',)) for x, y in zip(a, b)]
        counts['nested_flips'] += flips
    else:
        _require(kind in Y, 'unrecognized axis-bearing primitive')
        expected = check(expected, right, Y[kind])
    _require(same(expected, right), 'non-axis payload difference')
    counts['marked_rows'] += 1
    counts['flips'] += flips
    counts['marker_only_rows'] += int(not flips)
    if kind == 'PIN':
        counts['pin_flips'] += flips


def _projection(payload, fields):
    result = {}
    for key in (*fields, 'yAxisDirection'):
        if key not in payload:
            continue
        value = payload[key]
        if isinstance(value, Number):
            # Prevent JSON/JS rounding a fractional coordinate into a supported integer.
            if value.value.copy_abs() > 10000000 or value.value != value.value.to_integral_value():
                result[key] = {'lexeme': value.lexeme, 'unsupported': 'outside-integer-kernel-domain'}
                continue
            value = int(value.value)
        _require(value is None or type(value) in (bool, str, int), 'unsupported geometry field')
        result[key] = value
    return result


def compare_page(source_docs, source_locations, index, locations, page_uuid):
    documents, geometry = [], []
    _require(('SCH_PAGE', page_uuid) in source_docs, 'page not present')
    for (kind, uid), blocks in source_docs.items():
        if kind not in ('SCH_PAGE', 'SYMBOL'):
            continue
        _require((kind == 'SYMBOL' or uid == page_uuid) and len(blocks) == 1
                 and uid in index and index[uid][0] == kind, 'page or symbol mismatch')
        head, before = _records(blocks[0], source_locations)
        other, after = _records(index[uid][1], locations)
        _require(same(head['shell'], other['shell']) and
                 same({**head['payload'], 'client': other['payload']['client']}, other['payload'])
                 and before.keys() == after.keys(), 'document identity or row set mismatch')
        counts = Counter(dict.fromkeys(('marked_rows', 'flips', 'nested_flips', 'tombstones', 'reordered_rows',
                                        'unchanged_rows', 'marker_only_rows', 'null_ordinates', 'zero_ordinates',
                                        'pin_rows', 'pin_flips'), 0))
        rows = []
        for key, record in before.items():
            peer = after[key]
            _require(same(record['shell'], peer['shell']), 'row shell mismatch')
            shell = record['shell']
            primitive = shell['type']
            left, right = record['payload'], peer['payload']
            a, b = record['locator'], peer['locator']
            counts['reordered_rows'] += int(a['record_index'] != b['record_index'])
            if left is TOMBSTONE or right is TOMBSTONE:
                _require(left is right, 'tombstone mismatch')
                counts['tombstones'] += 1
            elif same(left, right):
                counts['unchanged_rows'] += 1
            else:
                _axis_change(primitive, left, right, counts)
            rows.append([shell['id'], primitive, a['line_number'], b['line_number'], left is TOMBSTONE])
            if primitive in GEOMETRY and left is not TOMBSTONE:
                _require(isinstance(right, dict), 'invalid geometry payload')
                counts['pin_rows'] += int(primitive == 'PIN')
                geometry.append({'uuid': uid, 'id': shell['id'], 'type': primitive,
                                 'source_line': a['line_number'], 'archive_line': b['line_number'],
                                 'data': _projection(right, GEOMETRY[primitive])})
        documents.append({'doc_type': kind, 'uuid': uid, 'body_rows': len(before), **counts,
                          'client_changed': head['payload']['client'] != other['payload']['client'],
                          'source_head': head['locator'], 'archive_head': other['locator'], 'rows': rows})
    return {'page_uuid': page_uuid, 'documents': documents, 'geometry': geometry}
