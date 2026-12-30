"""Observe fixed-column IPC-D-356A test-point records without resolving nets."""
import hashlib
import re


MAX_IPC_BYTES = 512 * 1024
MAX_IPC_LINES = 16_384
MAX_IPC_COLUMNS = 80
MAX_BOARD_EDGE_OBSERVATIONS = 12
LOCATION_OPERATIONS = {b'317', b'327', b'367'}
UNITS = re.compile(rb'P +UNITS +CUST +([01]) *')
BOARD_EDGE = b'389' + b'BOARD_EDGE'.ljust(19)
APERTURE = re.compile(rb'X[0-9]{1,6}(?:Y[0-9]{1,6})?')
EDGE_POINT = re.compile(rb'(?:X([+-]?[0-9]{1,6}))?(?:Y([+-]?[0-9]{1,6}))?')


def _coordinate(field, axis, line):
    digits = field[2:].lstrip(b' ')
    if field[:1] != axis or field[1:2] not in (b'+', b'-', b' ') or not digits.isdigit():
        raise ValueError(f'IPC-D-356A invalid coordinate at line {line}')
    return -int(digits) if field[1:2] == b'-' else int(digits)


def _location(row, operation, line):
    if len(row) < 57:
        raise ValueError(f'IPC-D-356A truncated test point at line {line}')
    net, reference, pin = (field.strip(b' ') for field in (row[3:17], row[20:26], row[27:31]))
    if (row[17:20] != b'   ' or row[26:27] not in (b' ', b'-') or (pin and row[26:27] != b'-')
            or row[31:32] not in (b' ', b'M') or row[38:39] != b'A' or not row[39:41].isdigit()
            or any(b' ' in field for field in (net, reference, pin))):
        raise ValueError(f'IPC-D-356A invalid fixed columns at line {line}')
    return {
        'line': line, 'operation': operation.decode('ascii'), 'net': net.decode('ascii'),
        'reference': reference.decode('ascii'), 'pin': pin.decode('ascii'),
        'x': _coordinate(row[41:49], b'X', line), 'y': _coordinate(row[49:57], b'Y', line),
    }


def _edge_vertices(tokens):
    if not tokens or not APERTURE.fullmatch(tokens[0]):
        return []
    vertices = []
    x = y = None
    for token in tokens[1:]:
        point = EDGE_POINT.fullmatch(token)
        if point is None or (not vertices and None in point.groups()):
            return []
        if point[1] is not None:
            x = int(point[1])
        if point[2] is not None:
            y = int(point[2])
        vertices.append((x, y))
    return vertices


def _board_edges(lines, unsupported):
    # PCB outlines are separate from electrical test-point coverage.
    edges = []
    count = 0
    for record in unsupported:
        first = record['line'] - 1
        if not lines[first].startswith(BOARD_EDGE):
            continue
        last = first
        tokens = lines[first][len(BOARD_EDGE):].split()
        while last + 1 < len(lines) and lines[last + 1].startswith(b'089'):
            last += 1
            continuation = lines[last][3:]
            if not continuation.startswith(b' ') or not continuation.strip():
                tokens.clear()
                break
            tokens.extend(continuation.split())
        vertices = _edge_vertices(tokens)
        if len(vertices) < 4 or vertices[0] != vertices[-1] or len(set(vertices[:-1])) != len(vertices) - 1:
            continue
        doubled_area = sum(xa * yb - xb * ya for (xa, ya), (xb, yb) in zip(vertices, vertices[1:]))
        if doubled_area == 0:
            continue
        count += 1
        if len(edges) == MAX_BOARD_EDGE_OBSERVATIONS:
            continue
        xs, ys = zip(*vertices)
        relative = ''.join(f'{x - xs[0]},{y - ys[0]}\n' for x, y in vertices).encode('ascii')
        edges.append({
            'first_line': first + 1, 'last_line': last + 1, 'vertices': len(vertices) - 1,
            'bounds': dict(min_x=min(xs), max_x=max(xs), min_y=min(ys), max_y=max(ys)),
            'relative_vertices_sha256': hashlib.sha256(relative).hexdigest(),
        })
    return edges, count


def parse_ipc356(raw: bytes) -> dict:
    """Return raw declarations and coverage for one bounded IPC-D-356A file."""
    if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_IPC_BYTES:
        raise ValueError('IPC-D-356A input exceeds byte budget or is empty')
    data = raw.replace(b'\r\n', b'\n').removesuffix(b'\n')
    if b'\r' in data:
        raise ValueError('IPC-D-356A invalid line ending')
    if data.count(b'\n') >= MAX_IPC_LINES:
        raise ValueError('IPC-D-356A line budget exceeded')

    records, unsupported = [], []
    body = hashlib.sha256()
    units, terminator = None, None
    has_net_aliases = has_non_primary_images = False
    image_count = 0
    outline_scope_unsupported = False
    lines = data.split(b'\n')
    for line, row in enumerate(lines, 1):
        # Comments and parameter values can be UTF-8. Operational columns
        # always use printable ASCII so offsets are unambiguous.
        text = row.decode('utf-8')
        if len(text) > MAX_IPC_COLUMNS or (text and not text.isprintable()):
            raise ValueError(f'IPC-D-356A invalid record width or characters at line {line}')
        if not row.strip(b' ') or row.startswith(b'C'):
            continue
        if terminator is not None:
            raise ValueError(f'IPC-D-356A data follows terminator at line {line}')
        body.update(row)
        body.update(b'\n')
        if row.startswith(b'P '):
            fields = row.split(maxsplit=2)
            if len(fields) < 2:
                raise ValueError(f'IPC-D-356A missing parameter at line {line}')
            name = fields[1].upper()
            if name == b'UNITS':
                matched = UNITS.fullmatch(row)
                if units is not None or matched is None:
                    raise ValueError(f'IPC-D-356A unsupported or repeated units at line {line}')
                units = int(matched[1])
            elif name == b'VER':
                outline_scope_unsupported |= len(fields) < 3 or fields[2].rstrip(b' ') != b'IPC-D-356A'
            elif name.startswith(b'NNAME'):
                has_net_aliases = True
            elif name == b'IMAGE':
                outline_scope_unsupported |= bool(records or unsupported)
                image_count += 1
                has_non_primary_images |= len(fields) < 3 or fields[2].rstrip(b' ') != b'PRIMARY'
            elif name == b'FORM' and (len(fields) < 3 or fields[2].rstrip(b' ') != b'FIXED'):
                raise ValueError(f'IPC-D-356A unsupported record form at line {line}')
            continue

        operation = row[:3]
        if not row.isascii() or len(operation) != 3 or not operation.isdigit():
            raise ValueError(f'IPC-D-356A invalid operation columns at line {line}')
        if operation == b'999':
            if row.rstrip(b' ') != b'999':
                raise ValueError(f'IPC-D-356A invalid terminator at line {line}')
            terminator = line
            continue
        if units is None:
            raise ValueError(f'IPC-D-356A missing units before data at line {line}')
        if operation in LOCATION_OPERATIONS:
            records.append(_location(row, operation, line))
        else:
            outline_scope_unsupported |= operation == b'309'
            unsupported.append({'line': line, 'operation': operation.decode('ascii')})
    if units is None:
        raise ValueError('IPC-D-356A missing units')
    if terminator is None:
        raise ValueError('IPC-D-356A missing terminator')
    board_edges, edge_count = [], 0
    if not outline_scope_unsupported and not has_non_primary_images and image_count <= 1:
        board_edges, edge_count = _board_edges(lines, unsupported)
    return {
        'units': units, 'records': records, 'unsupported_records': unsupported,
        'body_sha256': body.hexdigest(), 'has_net_aliases': has_net_aliases,
        'coverage': {
            'state': 'partial' if unsupported or has_non_primary_images or image_count > 1 else 'observed-supported-records',
            'location_records': len(records), 'unsupported_records': len(unsupported),
            'terminator_line': terminator, 'has_non_primary_images': has_non_primary_images,
            'has_multiple_images': image_count > 1,
            **({'board_edge_observations': board_edges,
                'board_edge_units': 'tenth-mil' if units == 0 else 'micrometre'} if board_edges else {}),
            **({'board_edge_observation_count': edge_count} if edge_count > len(board_edges) else {}),
        },
    }
