"""Observe fixed-column IPC-D-356A test-point records without resolving nets."""
import hashlib
import re


MAX_IPC_BYTES = 512 * 1024
MAX_IPC_LINES = 16_384
MAX_IPC_COLUMNS = 80
LOCATION_OPERATIONS = {b'317', b'327', b'367'}
UNITS = re.compile(rb'P +UNITS +CUST +([01]) *')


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
    for line, row in enumerate(data.split(b'\n'), 1):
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
            elif name.startswith(b'NNAME'):
                has_net_aliases = True
            elif name == b'IMAGE':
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
            unsupported.append({'line': line, 'operation': operation.decode('ascii')})
    if units is None:
        raise ValueError('IPC-D-356A missing units')
    if terminator is None:
        raise ValueError('IPC-D-356A missing terminator')
    return {
        'units': units, 'records': records, 'unsupported_records': unsupported,
        'body_sha256': body.hexdigest(), 'has_net_aliases': has_net_aliases,
        'coverage': {
            'state': 'partial' if unsupported or has_non_primary_images or image_count > 1 else 'observed-supported-records',
            'location_records': len(records), 'unsupported_records': len(unsupported),
            'terminator_line': terminator, 'has_non_primary_images': has_non_primary_images,
            'has_multiple_images': image_count > 1,
        },
    }
