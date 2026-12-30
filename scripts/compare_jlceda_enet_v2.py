"""Compare observed ENET exports or replay a raw JLCEDA Protel2/ENET pair."""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

from epro2_source import MAX_NATIVE_ENET, _native_enet_document, valid_browser_field, valid_browser_id


MAX_PROTEL_LINES = 65536
MAX_SAMPLES = 12
PROTEL_PIN = re.compile(r'[A-Za-z0-9_.]+')
PROTEL_MARKERS = {'[', ']', '(', ')', '*'}


def _protel2_document(raw):
    """Read the observed JLCEDA export profile, retaining physical line locators."""
    if raw.count(b'\n') >= MAX_PROTEL_LINES:
        raise ValueError('Protel2 line budget exceeded')
    data = raw.decode('utf-8-sig').replace('\r\n', '\n')
    if re.search(r'[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029\ufeff]', data):
        raise ValueError('Invalid Protel2 control character or line ending')
    lines = data.removesuffix('\n').split('\n')
    if lines[0] != 'PROTEL NETLIST 2.0':
        raise ValueError('Unexpected Protel2 header')
    components, uids, endpoints, nets = {}, set(), {}, set()
    index = 1
    while index < len(lines):
        if lines[index] == '':
            index += 1
            continue
        marker = lines[index]
        if marker not in ('[', '('):
            raise ValueError(f'Unexpected Protel2 block at line {index + 1}')
        try:
            end = lines.index(']' if marker == '[' else ')', index + 1)
        except ValueError as exc:
            raise ValueError(f'Truncated Protel2 block at line {index + 1}') from exc
        body = lines[index + 1:end]
        if marker == '[':
            if nets or not body or body[-1] != '*':
                raise ValueError(f'Unexpected Protel2 component block at line {index + 1}')
            fields = body[:-1]
            # JLCEDA writes a blank separator before the component trailer.
            if len(fields) % 2 and fields[-1] == '':
                fields.pop()
            if (len(fields) < 4 or len(fields) % 2 or fields[0] != 'DESIGNATOR'
                    or any(field in PROTEL_MARKERS for field in fields)
                    or any(not valid_browser_field(key) for key in fields[::2])):
                raise ValueError(f'Invalid Protel2 component fields at line {index + 1}')
            designator = fields[1]
            identities = {key: [] for key in ('DESIGNATOR', 'Designator', 'Unique ID')}
            for offset in range(0, len(fields), 2):
                key = fields[offset]
                if key in identities:
                    identities[key].append((fields[offset + 1], index + offset + 3))
            uid_entries = identities['Unique ID']
            if (not valid_browser_field(designator) or any(char.isspace() for char in designator)
                    or designator in components or len(identities['DESIGNATOR']) != 1
                    or len(identities['Designator']) > 1
                    or any(value != designator for value, _ in identities['Designator'])
                    or len(uid_entries) != 1 or not valid_browser_field(uid_entries[0][0])
                    or uid_entries[0][0] in uids):
                raise ValueError(f'Ambiguous or missing Protel2 component identity at line {index + 1}')
            uid, uid_line = uid_entries[0]
            components[designator] = dict(uid=uid, designator_line=index + 3, uid_line=uid_line)
            uids.add(uid)
        else:
            # Remove one separator space from the net header, preserving any
            # other whitespace as part of the original net name.
            net = body[0].removesuffix(' ') if body else ''
            if (len(body) < 2 or not valid_browser_field(net) or net in PROTEL_MARKERS
                    or net in nets):
                raise ValueError(f'Invalid or duplicate Protel2 network at line {index + 1}')
            nets.add(net)
            for line, row in enumerate(body[1:], index + 3):
                token = row.split(maxsplit=1)
                designator, separator, pin = token[0].rpartition('-') if token else ('', '', '')
                address = (designator, pin)
                if (len(token) != 2 or not token[1].strip() or token[1].strip() in PROTEL_MARKERS
                        or not separator or designator not in components or not PROTEL_PIN.fullmatch(pin)
                        or not valid_browser_field(pin) or address in endpoints
                        or any(designator[:dash.start()] in components for dash in re.finditer('-', designator))):
                    raise ValueError(f'Invalid or duplicate Protel2 endpoint at line {line}')
                endpoints[address] = dict(net=net, line=line)
        index = end + 1
    if not components:
        raise ValueError('Protel2 has no observed components')
    return components, endpoints, len(nets)


def compare_protel2(protel: bytes, enet: bytes, expected_project: str):
    if not valid_browser_id(expected_project):
        raise ValueError('Explicit expected ENET project required')
    if any(not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_NATIVE_ENET for raw in (protel, enet)):
        raise ValueError('Netlist input missing or exceeds byte budget')
    left_components, left_endpoints, left_nets = _protel2_document(protel)
    source = _native_enet_document(enet, expected_project)
    right_components, right_endpoints, blank, right_nets = {}, {}, {}, set()

    def pointer(key):
        return key.replace('~', '~0').replace('/', '~1')

    for uid, component in source['components'].items():
        designator = component['props'].get('Designator')
        if (not valid_browser_field(designator) or designator in right_components
                or any(char.isspace() for char in designator) or not valid_browser_field(uid)):
            raise ValueError('Ambiguous or invalid ENET component identity')
        location = '/components/' + pointer(uid)
        right_components[designator] = dict(uid=uid, source_pointer=location)
        for number, pin in component['pinInfoMap'].items():
            net = pin['net']
            props = pin.get('props', {})
            if (not valid_browser_field(number) or not valid_browser_field(net, allow_empty=net == '')
                    or not isinstance(props, dict) or props.get('Pin Number', number) != number):
                raise ValueError('Invalid ENET endpoint identity or net')
            row = dict(net=net, source_pointer=location + '/pinInfoMap/' + pointer(number))
            if net:
                right_nets.add(net)
                right_endpoints[designator, number] = row
            else:
                blank[designator, number] = row

    def differences(left, right, field):
        count, samples = 0, []
        for key in sorted(left.keys() | right.keys()):
            a, b = left.get(key), right.get(key)
            if a is not None and b is not None and a[field] == b[field]:
                continue
            count += 1
            if len(samples) < MAX_SAMPLES:
                address = dict(designator=key) if field == 'uid' else dict(designator=key[0], pin=key[1])
                samples.append(dict(**address, protel2=a, enet=blank.get(key) if b is None and field == 'net' else b))
        return dict(count=count, samples=samples)

    identities = differences(left_components, right_components, 'uid')
    endpoints = differences(left_endpoints, right_endpoints, 'net')
    state = 'candidate-checked' if left_endpoints and not (identities['count'] or endpoints['count']) else 'blocked'
    blank_samples = [dict(designator=ref, pin=pin, intentional_nc='unknown', **blank[ref, pin])
                     for ref, pin in sorted(blank)[:MAX_SAMPLES]]
    return dict(schema_version=1, kind='jlceda-protel2-enet-comparison', state=state,
                scope='emitted-only', revision_authority='unknown', engineering_verified=False,
                project=dict(enet_uuid=expected_project, protel2_authority='not-reported'),
                inputs={name: dict(bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())
                        for name, raw in (('protel2', protel), ('enet', enet))},
                summary=dict(protel_components=len(left_components), enet_components=len(right_components),
                             protel_named_nets=left_nets, enet_named_nets=len(right_nets),
                             protel_named_endpoints=len(left_endpoints), enet_named_endpoints=len(right_endpoints),
                             shared_named_endpoints=len(left_endpoints.keys() | right_endpoints.keys()) - endpoints['count'],
                             enet_empty_net_endpoints=len(blank)),
                differences=dict(component_identity=identities, named_endpoint=endpoints),
                enet_empty_nets=dict(count=len(blank), samples=blank_samples))


def compare_reports(left, right):
    from verify_jlceda_enet_v2 import validate_report
    from verify_jlceda_probe import require, same_json

    for report in (left, right):
        validate_report(report)
        require(report['state'] == 'normalized', 'Both exports must be normalized')
    a = {c['id']: c for c in left['graph']['components']}
    b = {c['id']: c for c in right['graph']['components']}
    shared = sorted(a.keys() & b.keys())
    component_differences, pin_differences = [], []
    for cid in shared:
        if a[cid]['props'] != b[cid]['props']:
            component_differences.append(dict(component_id=cid, left=a[cid]['props'], right=b[cid]['props']))
        ap = {p['id']: p for p in a[cid]['pins']}
        bp = {p['id']: p for p in b[cid]['pins']}
        for pid in sorted(ap.keys() | bp.keys()):
            pa, pb = ap.get(pid), bp.get(pid)
            if pa is None or pb is None:
                pin_differences.append(dict(component_id=cid, pin_id=pid, kind='pin-presence', left=pa, right=pb))
                continue
            for field in ('name', 'number', 'net', 'props_state', 'props'):
                if not same_json(pa[field], pb[field]):
                    pin_differences.append(dict(component_id=cid, pin_id=pid, kind=field,
                                                left=pa[field], right=pb[field],
                                                left_source_pointer=pa['source_pointer'], right_source_pointer=pb['source_pointer']))
    only_a, only_b = sorted(a.keys()-b.keys()), sorted(b.keys()-a.keys())
    membership_diff = any(d['kind'] in ('pin-presence', 'number', 'net') for d in pin_differences)
    return dict(schema_version=1, kind='jlceda-enet-exact-comparison',
                left_source_sha256=left['source_sha256'], right_source_sha256=right['source_sha256'],
                identity_policy='exact-component-id-and-pin-id',
                left_only_components=only_a, right_only_components=only_b,
                shared_component_count=len(shared), component_property_differences=component_differences,
                pin_differences=pin_differences,
                export_membership='different' if only_a or only_b or membership_diff else 'equal',
                engineering_equivalence='not-proven', export_synchronization='unknown',
                physical_pin_mapping='not-run', electrical_verification='not-run',
                limits=['Equality only compares reported component/pin identities and net names.',
                        'Different export identities are not automatically mapped by designator.',
                        'Missing pin props are not empty objects or intentional NC.',
                        'No geometry, copper connectivity, host persistence, ERC or DRC is checked.'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--left', type=Path)
    mode.add_argument('--protel2', type=Path)
    parser.add_argument('--right', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--enet', type=Path)
    parser.add_argument('--expected-project')
    args = parser.parse_args()
    if args.protel2 is not None:
        from compare_jlceda_archive_records import read

        if args.enet is None or args.expected_project is None or args.right is not None or args.output is not None:
            parser.error('--protel2 requires --enet and --expected-project')
        try:
            protel = read(args.protel2, MAX_NATIVE_ENET)
            enet = read(args.enet, MAX_NATIVE_ENET)
            report = compare_protel2(protel, enet, args.expected_project)
            if read(args.protel2, MAX_NATIVE_ENET) != protel or read(args.enet, MAX_NATIVE_ENET) != enet:
                raise ValueError('Netlist input changed during inspection')
        except OSError:
            print(json.dumps(dict(error='Cannot read netlist input')), file=sys.stderr)
            return 1
        except (UnicodeError, ValueError) as exc:
            print(json.dumps(dict(error=str(exc))), file=sys.stderr)
            return 1
        print(json.dumps(report))
        return 0 if report['state'] == 'candidate-checked' else 3
    if args.right is None or args.output is None or args.enet is not None or args.expected_project is not None:
        parser.error('--left requires --right and --output')

    from verify_jlceda_probe import require, strict_loads

    target = args.output.resolve()
    require(target.drive.upper() == 'D:', 'Output must stay on D:')
    report = compare_reports(strict_loads(args.left.read_text('utf-8')), strict_loads(args.right.read_text('utf-8')))
    with target.open('x', encoding='utf-8') as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    print(json.dumps(dict(output=str(target), export_membership=report['export_membership'],
                          shared_component_count=report['shared_component_count'])))


if __name__ == '__main__':
    raise SystemExit(main())
