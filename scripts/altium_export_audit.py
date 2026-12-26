"""Replay the frozen OpenBattery ASCII export against its two published ENETs.

Only the listed records and exact field identities are compared. Never extract
archive members, infer net continuity, or use the result as revision authority.
"""
import argparse
from hashlib import sha256
from io import BytesIO
import json
import sys
from zipfile import BadZipFile, ZipFile

import verify_git_snapshot as git
from verify_jlceda_enet_v2 import normalize_source
from verify_jlceda_probe import ROOT, require, strict_loads

MANIFEST = ROOT / 'docs/development/evidence/m41-openbattery-source-revision.json'
SCH_HEADER = '|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0'
PCB_HEADER = '|RECORD=Board|KIND=Protel_Advanced_PCB|VERSION=5.01'


def records(text, header, kinds):
    lines = text.removesuffix('\r\n').split('\r\n')
    # The PCB preamble contains bare CR between Board settings. Keep CRLF
    # locators stable without swallowing a pad or net in a continuation.
    if header == PCB_HEADER:
        lines[0], *tail = lines[0].split('\r')
        require(all(row.startswith('|RECORD=Board|') and '\n' not in row for row in tail),
                'Invalid board preamble')
    require((lines[0]+'|').startswith(header+'|') and '\x00' not in text
            and all('\n' not in row and '\r' not in row for row in lines), 'Wrong ASCII profile')
    for line, row in enumerate(lines[1:], 2):
        # Header and graphical records can repeat fields. Parse only the
        # observed record classes, retaining physical line numbers for owners.
        kind = row.split('|', 2)[1] if row.startswith('|') else ''
        require(kind.startswith(('RECORD=', 'HEADER=')), f'Invalid row {line}')
        if kind.removeprefix('RECORD=') not in kinds:
            continue
        r = {}
        for field in row[1:].split('|'):
            key, sep, value = field.partition('=')
            require(sep and key and key not in r, f'Ambiguous field at {line}')
            r[key] = value
        yield line, r


def index(graph):
    parts, pins = {}, {}
    for c in graph['components']:
        uid, props = c['id'], c['props']
        require(uid not in parts and c['pins'] and props.get('Designator')
                and props.get('FootprintName'), 'Missing component identity')
        parts[uid] = props
        for pin in c['pins']:
            pins[uid, pin['id']] = pin
    require(parts and len({p['Designator'] for p in parts.values()}) == len(parts),
            'Empty or ambiguous ENET inventory')
    return parts, pins


def schematic(text, graph):
    parts, pins = index(graph)
    owners, links, components, found = {}, {}, {}, {}
    for line, r in records(text, SCH_HEADER, {'1', '2', '34', '41', '44', '45'}):
        kind = r['RECORD']
        if kind == '1':
            uid = r.get('UNIQUEID')
            require(uid in parts and uid not in components, f'Unknown or repeated UID at {line}')
            owners[str(line-2)] = uid
            components[uid] = dict(component_line=line)
            continue
        if kind == '41' and r.get('NAME') != 'Origin Footprint':
            continue
        uid = (links if kind == '45' else owners).get(r.get('OWNERINDEX'))
        require(uid in components, f'Invalid owner at {line}')
        item, props = components[uid], parts[uid]
        if kind == '2':
            key = uid, r.get('DESIGNATOR')
            require(key in pins and key not in found and pins[key]['name'] == r.get('NAME'),
                    f'Invalid symbol pin at {line}')
            found[key] = line
        elif kind == '34':
            require('designator_line' not in item and r.get('NAME') == 'Designator'
                    and props['Designator'] == r.get('TEXT'), f'Designator mismatch at {line}')
            item.update(designator_line=line, designator=r['TEXT'])
        elif kind == '41':
            require('origin' not in item and 'TEXT' in r and r['TEXT'] == props.get('Origin Footprint'),
                    f'Origin footprint mismatch at {line}')
            item.update(origin_line=line, origin=r['TEXT'])
        elif kind == '44':
            require('link_line' not in item, f'Repeated model link at {line}')
            links[str(line-2)] = uid
            item['link_line'] = line
        else:
            require('model' not in item and r.get('MODELTYPE') == 'PCBLIB' and r.get('ISCURRENT') == 'T'
                    and props['FootprintName'] == r.get('MODELNAME'), f'Model mismatch at {line}')
            item.update(model_line=line, model=r['MODELNAME'])
    require(found.keys() == pins.keys() and components.keys() == parts.keys()
            and all('model' in v and 'designator' in v and
                    ('origin' in v) == ('Origin Footprint' in parts[uid]) for uid, v in components.items()),
            'Incomplete schematic inventory')
    return components, found


def board(text, graph):
    parts, pins = index(graph)
    nets, owners, components, pads, positions = {}, {}, {}, {}, set()
    for line, r in records(text, PCB_HEADER, {'Net', 'Component', 'Pad'}):
        ident = r.get('ID')
        if r['RECORD'] == 'Net':
            require(ident and ident not in nets and r.get('NAME'), f'Invalid net at {line}')
            nets[ident] = (line, r['NAME'])
        elif r['RECORD'] == 'Component':
            uid = r.get('SOURCEUNIQUEID')
            require(ident and ident not in owners and uid in parts and uid not in components
                    and r.get('SOURCEDESIGNATOR') == parts[uid]['Designator']
                    and r.get('PATTERN') == parts[uid]['FootprintName'], f'PCB identity mismatch at {line}')
            owners[ident] = uid
            components[uid] = dict(component_line=line, designator=r['SOURCEDESIGNATOR'], pattern=r['PATTERN'])
        else:
            key = owners.get(r.get('COMPONENT')), r.get('NAME')
            location = tuple(r.get(k) for k in ('LAYER', 'X', 'Y'))
            require(key in pins and all(location) and (key, location) not in positions,
                    f'Invalid or repeated pad at {line}')
            positions.add((key, location))
            ref = r.get('NET')
            require(ref is None or ref in nets, f'Unknown net at {line}')
            net_line, name = nets.get(ref, (None, None))
            require(pins[key]['net'] == ('' if name is None else name), f'Pad net mismatch at {line}')
            pads.setdefault(key, []).append(dict(line=line, layer=location[0], x=location[1], y=location[2],
                                                 net_id=ref, net_line=net_line, net=name))
    require(pads.keys() == pins.keys() and components.keys() == parts.keys(), 'Incomplete PCB inventory')
    return components, pads


def audit(sch, pcb, sch_graph, pcb_graph):
    symbols, pins = schematic(sch, sch_graph)
    footprints, pads = board(pcb, pcb_graph)
    shared = symbols.keys() & footprints.keys()
    summary = dict(schematic_parts=len(symbols), symbol_pins=len(pins), pcb_parts=len(footprints),
                   pcb_numbers=len(pads), physical_pads=sum(map(len, pads.values())),
                   missing_net=sum(p['net'] is None for group in pads.values() for p in group),
                   origin_declared=sum('origin' in v for v in symbols.values()),
                   origin_differs=sum('origin' in v and v['origin'] != v['model'] for v in symbols.values()),
                   shared_uid=len(shared),
                   same_designator=sum(symbols[k]['designator'] == footprints[k]['designator'] for k in shared),
                   same_model=sum(symbols[k]['model'] == footprints[k]['pattern'] for k in shared))
    rows = {uid: dict(schematic=symbols.get(uid), pcb=footprints.get(uid), pins={})
            for uid in sorted(symbols.keys() | footprints.keys())}
    for graph, field in [(sch_graph, 'schematic_net'), (pcb_graph, 'pcb_net')]:
        for c in graph['components']:
            uid = c['id']
            for pin in c['pins']:
                key = uid, pin['id']
                entry = rows[uid]['pins'].setdefault(pin['id'], dict(symbol_line=pins.get(key), pads=pads.get(key)))
                entry[field] = pin['net']
                if field == 'schematic_net':
                    entry['symbol_name'] = pin['name']
    return dict(schema_version=1, kind='altium-enet-export-observation', a1='blocked',
                common_host_revision='unknown', physical_connectivity='not-verified',
                design_intent='unknown', summary=summary, components=rows)


def replay(repository):
    manifest = strict_loads(MANIFEST.read_text('utf-8'))
    source = manifest['source']
    repo = git._resolve_input_path(repository, 'Git repository')
    commit, root, _ = git._git_oid(repo, source['commit'])
    tree = git._scoped_tree(repo, commit, source['project_subdirectory'])
    require(root == source['root_tree'] and tree == source['selected_tree'], 'Wrong source tree')
    entries = {r['path']: r['oid'] for r in git._git_entries(repo, tree)}
    consumed = {}

    def read(prefix):
        matches = [name for name in entries if name.startswith(prefix)]
        require(len(matches) == 1, 'Missing or ambiguous export')
        name = matches[0]
        path = source['project_subdirectory'] + '/' + name
        file, = [f for f in manifest['files'] if f['path'] == path]
        require(file['git_blob'] == entries[name], 'Wrong export identity')
        data = git._run_git(repo, ['cat-file', 'blob', entries[name]])
        require(len(data) == file['bytes'] and sha256(data).hexdigest() == file['sha256'], 'Wrong export bytes')
        consumed[path] = file['sha256']
        return data

    # SHA-256 and size checked before ZIP parsing. This is a fixed corpus,
    # not a general archive reader or a way to open arbitrary Altium projects.
    with ZipFile(BytesIO(read('Altium_'))) as z:
        docs = [f for f in z.infolist() if not f.is_dir()]
        require(len(docs) == 2, 'Unexpected document count')
        texts = []
        for suffix in ('.schdoc', '.pcbdoc'):
            member, = [f for f in docs if f.filename.endswith(suffix)]
            require(0 < member.file_size < 4*1024*1024, 'Unexpected member size')
            raw = z.read(member)
            consumed[member.filename] = sha256(raw).hexdigest()
            texts.append(raw.decode('utf-8'))

    def enet(prefix):
        report = normalize_source(read(prefix).decode('utf-8'))
        require(report['state'] == 'normalized', 'Invalid ENET')
        return report['graph']

    result = audit(*texts, enet('Netlist_Schematics_'), enet('Netlist_PCB_'))
    result.update(commit=commit, sha256=consumed)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repository', help='Local OpenBattery Git repository with the pinned objects')
    try:
        print(json.dumps(replay(parser.parse_args().repository), sort_keys=True))
    except (OSError, ValueError, BadZipFile) as error:
        print(json.dumps(dict(a1='blocked', error=str(error))), file=sys.stderr)
        sys.exit(1)
