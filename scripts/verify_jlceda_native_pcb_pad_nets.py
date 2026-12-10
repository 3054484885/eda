"""Rebuild explicit PCB PAD_NET observations, without copper or host claims."""
from __future__ import annotations
import argparse
from collections import Counter
import json
from pathlib import Path
from verify_jlceda_native_static_v3 import rebuild_source
from verify_jlceda_native_static_v2 import identity
from verify_jlceda_probe import require, same_json, strict_loads


def field(payload, key):
    return dict(state='missing', value=None) if key not in payload else dict(
        state='null' if payload[key] is None else 'present', value=payload[key])


def rebuild_inventory(source, pcb_uuid):
    identity(pcb_uuid)
    archive = rebuild_source(source)
    doc = next((d for d in archive['documents'] if d['uuid'] == pcb_uuid), None)
    require(doc is not None and doc['doc_type'] == 'PCB', 'Selected PCB document required')
    live = [r for r in doc['records'] if r['payload'] is not None]
    components = [r for r in live if r['outer']['type'] == 'COMPONENT']
    require(len(components) <= 2048, 'PCB component budget exceeded')
    component_ids = {r['raw_id'] for r in components}
    attrs = [r for r in live if r['outer']['type'] == 'ATTR']
    declarations = []
    for row in doc['records']:
        if row['outer']['type'] != 'PAD_NET':
            continue
        key = strict_loads(row['raw_id'])
        require(isinstance(key, list) and len(key) == 4 and key[0] == 'PAD_NET' and
                all(isinstance(k, str) for k in key[1:]), 'Malformed PAD_NET identity')
        _, component_id, pad_number, pad_id = key
        identity(component_id)
        net = dict(state='deleted', value=None) if row['payload'] is None else field(row['payload'], 'padNet')
        issues = []
        if component_id not in component_ids:
            issues.append('missing-live-component')
        if not pad_number:
            issues.append('empty-pad-number')
        if not pad_id:
            issues.append('empty-local-pad-id')
        if net['state'] in {'missing', 'null'} or net['state'] == 'present' and not isinstance(net['value'], str):
            issues.append('unknown-net-declaration')
        if net['state'] == 'present' and net['value'] == '':
            issues.append('empty-net-name')
        declarations.append(dict(component_id=component_id, pad_number=pad_number, pad_id=pad_id,
            raw_id=row['raw_id'], payload_state=row['payload_state'], net=net,
            payload=row['payload'], locator=row['locator'], issues=issues))
    key_counts = Counter((d['component_id'], d['pad_number'], d['pad_id']) for d in declarations)
    for d in declarations:
        if key_counts[d['component_id'], d['pad_number'], d['pad_id']] > 1:
            d['issues'].append('ambiguous-decoded-pad-key')
    inventory = []
    for row in components:
        payload, cid = row['payload'], row['raw_id']
        inventory.append(dict(id=cid, payload=payload, locator=row['locator'],
            attributes=[dict(id=a['raw_id'], payload=a['payload'], locator=a['locator'])
                        for a in attrs if a['payload'].get('parentId') == cid],
            device=field(payload['attrs'], 'DeviceName') if isinstance(payload.get('attrs'), dict)
                   else dict(state='missing', value=None),
            pad_nets=[d for d in declarations if d['component_id'] == cid]))
    active = [d for d in declarations if d['payload_state'] == 'object']
    return dict(schema_version=1, kind='jlceda-native-pcb-pad-net-inventory', state='observed',
        source_sha256=archive['source_sha256'], selection=dict(pcb_uuid=pcb_uuid),
        components=inventory, pad_net_declarations=declarations,
        orphan_declarations=[d for d in declarations if d['component_id'] not in component_ids],
        tombstones=[r for r in doc['records'] if r['payload'] is None],
        counts=dict(components=len(inventory), pad_net_records=len(declarations),
            active_pad_net_declarations=len(active), deleted_pad_net_declarations=len(declarations)-len(active),
            unresolved_declarations=sum(bool(d['issues']) for d in active)),
        declaration_scope='explicit-file-PAD_NET-only', pad_coverage='not-proven',
        physical_pad_correspondence='not-proven', copper_connectivity='not-verified',
        schematic_correspondence='not-verified', host_verification='not-run',
        engineering_verification='not-run', design_use='not-authorized')


def validate_report(source, report):
    require(isinstance(report, dict) and isinstance(report.get('selection'), dict), 'PCB report required')
    expected = rebuild_inventory(source, report['selection'].get('pcb_uuid'))
    require(same_json(report, expected), 'PCB inventory differs from independent source rebuild')
    return dict(ok=True, counts=expected['counts'], source_sha256=expected['source_sha256'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(validate_report(args.source.read_bytes().decode('utf-8'),
                                   strict_loads(args.report.read_bytes().decode('utf-8')))))
