"""Independent .enet JSON normalization verifier; no host or engineering acceptance."""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
from jsonschema import Draft202012Validator
from verify_jlceda_probe import ROOT, require, same_json, strict_loads

PROFILE = ROOT / 'knowledge/config/jlceda-enet-profile-v1.json'

def utf16(value):
    return value.encode('utf-16-be')

def pointer(value):
    return value.replace('~', '~0').replace('/', '~1')

def valid_unicode(value):
    if isinstance(value, str):
        value.encode('utf-8')
    elif isinstance(value, dict):
        for key, child in value.items():
            valid_unicode(key)
            valid_unicode(child)
    elif isinstance(value, list):
        for child in value:
            valid_unicode(child)

def build_graph(value, profile):
    return _build_graph(value, profile, optional_pin_props=False)

def _build_graph(value, profile, *, optional_pin_props):
    valid_unicode(value)
    for section in profile['required_sections']:
        require(isinstance(value.get(section), dict), 'Required section must be object')
    components, nets, unconnected = [], {}, []
    count = reported_count = 0
    for cid in sorted(value['components'], key=utf16):
        component = value['components'][cid]
        require(bool(cid) and isinstance(component, dict), 'Invalid component')
        props, pins = component.get('props'), component.get('pinInfoMap')
        require(isinstance(props, dict) and all(isinstance(v, str) for v in props.values()), 'Invalid component props')
        require(isinstance(pins, dict), 'Missing pin map')
        require('Unique ID' not in props or props['Unique ID'] == cid, 'Component identity mismatch')
        cp = '/components/' + pointer(cid)
        normalized = []
        for pid in sorted(pins, key=utf16):
            pin = pins[pid]
            require(bool(pid) and isinstance(pin, dict), 'Invalid pin')
            require(all(isinstance(pin.get(k), str) for k in ('name', 'number', 'net')), 'Missing pin string')
            has_props = 'props' in pin
            if optional_pin_props:
                require(not has_props or isinstance(pin['props'], dict), 'Invalid reported pin props')
            else:
                require(isinstance(pin.get('props'), dict), 'Missing pin props')
            require(pin['number'] == pid, 'Pin map identity mismatch')
            pin_props = pin.get('props')
            require(not has_props or pin_props.get('Pin Number', pid) == pid, 'Pin props identity mismatch')
            pp = cp + '/pinInfoMap/' + pointer(pid)
            ref = dict(component_id=cid, pin_id=pid, source_pointer=pp)
            net = pin['net']
            if net:
                nets.setdefault(net, []).append(ref)
            else:
                unconnected.append(ref)
            pin_row = dict(id=pid, source_pointer=pp, name=pin['name'], number=pid, net=net,
                           connection_state='net-reported' if net else 'unconnected-reported',
                           intentional_nc='unknown', props=pin_props)
            if optional_pin_props:
                pin_row.update(props_state='object-reported' if has_props else 'absent-in-source',
                               props_source_pointer=pp+'/props' if has_props else None)
                reported_count += has_props
            normalized.append(pin_row)
            count += 1
        components.append(dict(id=cid, source_pointer=cp, props=props, pins=normalized))
    summary = dict(component_count=len(components), pin_count=count, net_count=len(nets),
                   unconnected_pin_count=len(unconnected))
    if optional_pin_props:
        summary.update(pin_props_reported_count=reported_count, pin_props_absent_count=count-reported_count)
    return dict(components=components, nets=[dict(name=n, pins=nets[n]) for n in sorted(nets, key=utf16)],
                unconnected_pins=unconnected,
                uninterpreted_top_level=sorted(set(value)-{'version', 'components'}, key=utf16),
                summary=summary,
                scope='single-export-net-names', physical_pin_verification='not-run', electrical_verification='not-run', persistence_verification='not-run')

def normalize_source(source_text):
    require(isinstance(source_text, str), 'Source must be text')
    profile = strict_loads(PROFILE.read_text('utf-8'))
    result = dict(schema_version=1, kind='jlceda-enet-normalization', profile_id=profile['profile_id'],
                  source_text=source_text, source_sha256=hashlib.sha256(source_text.encode('utf-8')).hexdigest(),
                  state='unavailable', graph=None, error='empty-source', limits=profile['limits'])
    if source_text == '':
        return result
    try:
        value = strict_loads(source_text)
    except (ValueError, RecursionError):
        result.update(state='invalid', error='invalid-json')
        return result
    if not isinstance(value, dict) or value.get('version') != '2.0.0':
        result.update(state='unsupported', error='unsupported-profile')
        return result
    try:
        graph = build_graph(value, profile)
    except (ValueError, UnicodeError, RecursionError):
        result.update(state='invalid', error='invalid-profile-data')
        return result
    result.update(state='normalized', error=None, graph=graph)
    return result

def validate_report(report):
    schema = strict_loads((ROOT / 'knowledge/schemas/jlceda-enet-normalization-v1.schema.json').read_text('utf-8'))
    Draft202012Validator(schema).validate(report)
    require(same_json(report, normalize_source(report['source_text'])), 'Report differs from independent source normalization')
    return dict(state=report['state'], source_sha256=report['source_sha256'],
                summary=report['graph']['summary'] if report['graph'] else None,
                scope='Export membership only; not physical connectivity, ERC, DRC or host persistence')

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(validate_report(strict_loads(args.report.read_bytes().decode('utf-8'))), ensure_ascii=False))

if __name__ == '__main__':
    main()
