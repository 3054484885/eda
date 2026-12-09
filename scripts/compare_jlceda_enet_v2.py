"""Compare two validated observed ENET exports by exact identities, never by guessed designators."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
from verify_jlceda_enet_v2 import validate_report
from verify_jlceda_probe import require, same_json, strict_loads


def compare_reports(left, right):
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
    parser.add_argument('--left', required=True, type=Path)
    parser.add_argument('--right', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    target = args.output.resolve()
    require(target.drive.upper() == 'D:', 'Output must stay on D:')
    report = compare_reports(strict_loads(args.left.read_text('utf-8')), strict_loads(args.right.read_text('utf-8')))
    with target.open('x', encoding='utf-8') as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    print(json.dumps(dict(output=str(target), export_membership=report['export_membership'],
                          shared_component_count=report['shared_component_count'])))


if __name__ == '__main__':
    main()
