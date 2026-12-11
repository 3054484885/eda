"""Assemble source-bound circuit hypotheses from observed component ports.

Logical ports and pixel-region partitions are proposed connectivity, never
physical pin mapping, engineering approval or an explicit visual transcription.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
from pathlib import Path
import re
import tempfile

import evidence_base as eb
import kb
import library_page_store as common
import reference_port_graph as graphs
import reference_symbols_v2 as symbols
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROLE = 'reference-circuit-hypotheses-v1'
SCHEMA = Path(__file__).resolve().parents[1] / 'knowledge/schemas/reference-circuit-hypotheses-v1.schema.json'
MAX_BYTES = 8 * 1024 * 1024
# Syntax only. Preserve OCR text and unit spelling; never infer a missing unit.
VALUE = re.compile(r'(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)\s*(?:[pnumkKMGTµμ]?(?:F|H|Ω|Ohm|ohm)|[kKMΩ])(?:\s*[±+\-]?\s*[0-9.]+\s*%)?')


def assemble(graph, items):
    require(len(graph['components']) <= 192 and len(graph['ports']) <= 8192 and len(items) <= 512,
            'Circuit hypothesis input budget exceeded')
    require(len(eb.encode(dict(graph=graph, items=items))) <= MAX_BYTES, 'Circuit hypothesis input byte budget exceeded')
    components = sorted(deepcopy(graph['components']), key=lambda c: c['id'])
    require(len({c['id'] for c in components}) == len(components), 'Duplicate component identity')
    require(len({p['id'] for p in graph['ports']}) == len(graph['ports']), 'Duplicate port identity')
    require(len({i['id'] for i in items}) == len(items), 'Duplicate OCR identity')
    known = {c['id'] for c in components}
    require(all(p['component_id'] in known for p in graph['ports']), 'Unknown port component')
    parent = {cid: cid for cid in known}

    def find(cid):
        while parent[cid] != cid:
            cid = parent[cid]
        return cid

    # Even ambiguous incidences join a possible island, but never assign a net.
    # Isolated components remain present instead of disappearing from coverage.
    by_region = {}
    for p in graph['ports']:
        require(len(p['region_ids']) == len(set(p['region_ids'])), 'Duplicate region incidence')
        for rid in p['region_ids']:
            by_region.setdefault(rid, []).append(p)
    for members in by_region.values():
        for p in members[1:]:
            a, b = find(members[0]['component_id']), find(p['component_id'])
            parent[max(a, b)] = min(a, b)

    observations = [common_item(i) for i in sorted(items, key=lambda i: i['id'])]
    values = [i for i in observations if VALUE.fullmatch(i['text'])]
    assembled = []
    for c in components:
        ports = sorted([p for p in graph['ports'] if p['component_id'] == c['id']], key=lambda p: p['id'])
        pin_numbers = []
        out_ports = []
        for p in ports:
            number = None
            if p['number_state'] == 'unique-geometric-candidate' and len(p['number_items']) == 1:
                raw = p['number_items'][0]['text']
                if re.fullmatch(r'[0-9]{1,8}', raw):
                    number = raw
            pin_numbers.append(number)
            regions = sorted(p['region_ids'])
            out_ports.append(dict(id=p['id'], side=p['side'], point_pdf=deepcopy(p['point_pdf']),
                pin_number_candidate=number, pin_number_evidence=deepcopy(p['number_items']),
                logical_terminal=p['side'] if c['kind'] in ('zigzag-body-hypothesis', 'plate-body-hypothesis') else None,
                physical_pin='unknown', region_candidates=regions,
                net_hypothesis=regions[0] if len(regions) == 1 else None,
                connectivity_state='single-region-hypothesis' if len(regions) == 1 else 'ambiguous' if regions else 'missing'))
        duplicates = sorted({n for n in pin_numbers if n is not None and pin_numbers.count(n) > 1})
        a, b, z, t = c['bbox_pdf']
        # Bounded neighbourhood emits every matching value observation. It does
        # not select nearest as truth, and shared OCR remains a conflict below.
        margin = 3 * max([i['bbox'][3] - i['bbox'][1] for i in c['label_items']] or [8])
        nearby = [deepcopy(i) for i in values if i['bbox'][0] < z + margin and i['bbox'][2] > a - margin
                  and i['bbox'][1] < t + margin and i['bbox'][3] > b - margin]
        issues = []
        if not ports: issues.append('no-observed-ports')
        if any(p['net_hypothesis'] is None for p in out_ports): issues.append('unresolved-region-membership')
        if c['kind'] == 'rectangular-frame-observation' and any(n is None for n in pin_numbers):
            issues.append('missing-pin-number')
        if duplicates: issues.append('duplicate-pin-number')
        if len(c['label_items']) != 1: issues.append('ambiguous-component-label')
        assembled.append(dict(id=c['id'], kind=c['kind'], bbox_pdf=c['bbox_pdf'],
            label_observations=c['label_items'], identity='unknown', value_observations=nearby,
            value='unknown', polarity='unknown', package='unknown', ports=out_ports,
            duplicate_pin_numbers=duplicates, issues=issues))
    value_members = {}
    for c in assembled:
        for item in c['value_observations']:
            value_members.setdefault(item['id'], []).append(c['id'])
    conflicts = deepcopy(graph['conflicts'])
    conflicts += [dict(kind='shared-value-observation', component_ids=sorted(ids), ocr_id=oid)
                  for oid, ids in sorted(value_members.items()) if len(ids) > 1]
    groups = {}
    for c in assembled:
        groups.setdefault(find(c['id']), []).append(c)
    islands = []
    for _, members in sorted(groups.items()):
        ids = {c['id'] for c in members}
        ports = [p for c in members for p in c['ports']]
        nets = []
        for rid in sorted({r for p in ports for r in p['region_candidates']}):
            unique = sorted(p['id'] for p in ports if p['net_hypothesis'] == rid)
            ambiguous = sorted(p['id'] for p in ports if rid in p['region_candidates'] and p['net_hypothesis'] is None)
            nets.append(dict(id=rid, port_ids=unique, ambiguous_port_ids=ambiguous,
                state='pixel-connectivity-hypothesis', electrical_verification='not-run'))
        local_conflicts = [deepcopy(i) for i in conflicts if any(cid in ids for cid in i['component_ids'])]
        islands.append(dict(id=eb.identity(sorted(ids)), component_ids=sorted(ids), net_hypotheses=nets,
            conflicts=local_conflicts, observed_ports=len(ports),
            unresolved_ports=sum(p['net_hypothesis'] is None for p in ports),
            pin_number_gaps=sum('missing-pin-number' in c['issues'] or 'duplicate-pin-number' in c['issues'] for c in members),
            completeness='not-established', design_use='not-authorized'))
    return dict(components=assembled, islands=islands, conflicts=conflicts,
                coverage=dict(components=len(assembled), ports=sum(len(c['ports']) for c in assembled),
                              islands=len(islands), completeness='not-established'))


def common_item(item):
    return {k: deepcopy(item[k]) for k in ('id', 'text', 'bbox')}


def build(root, graph_id, *, _locked=False):
    root = d_path(root)
    with eb.verification_scope(root, _locked=_locked):
        graph = graphs.resolve(root, graph_id)
        symbol = symbols.build(root, graph['stroke_record_id'], graph['ocr_record_id'])
        items = [i for i in symbol['selected_items'] if i['id'] not in symbol['clipped_item_ids']]
        value = dict(schema_version=1, kind=ROLE, method='automatic-ocr-pixel-circuit-hypotheses',
            assessment='candidate-unreviewed', graph_record_id=graph_id,
            source_record_id=graph['source_record_id'], source_sha256=graph['source_sha256'],
            page=graph['page'], bbox_pdf=graph['bbox_pdf'], **assemble(graph, items),
            design_use='not-authorized', engineering_verification='not-run',
            implementation=dict(provider_sha256=kb.file_digest(Path(__file__)), schema_sha256=kb.file_digest(SCHEMA)),
            assumptions=['Detected masks represent all component boundaries on each proposed connection.',
                'A shared pixel region represents a conductive wire; crossings/text may violate this assumption.'],
            limits=['Logical passive terminals are not physical pin or polarity mappings.',
                'OCR pin numbers and nearby values are hypotheses; labels are not authenticated MPNs.',
                'Possible islands retain ambiguous links; they are not automatically selected complete circuits.',
                'Remote labels, hidden terminals, junction semantics and missed components remain unresolved.'])
        eb.configuration_validator(SCHEMA).validate(value)
        require(len(eb.encode(value)) <= MAX_BYTES, 'Circuit hypothesis report budget exceeded')
        return value


def derive(root, graph_id):
    root = d_path(root); eb.require_write_scope(root)
    with kb.store_lock(root):
        value = build(root, graph_id, _locked=True)
        parent, _ = eb.load_record(root, graph_id)
        scratch = Path(__file__).resolve().parents[1] / '.runtime/temporary'
        scratch.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as temp:
            path = Path(temp) / 'circuit-hypotheses.json'
            path.write_bytes(eb.encode(value))
            rid = kb._add(root, path, 'derived://' + ROLE + '/' + eb.identity(value), kind='pipeline-run',
                          derived_from=graph_id, license=parent['license'], metadata={'role': ROLE})
    return dict(record_id=rid, coverage=value['coverage'], indexes='rebuild-required', design_use='not-authorized')


def resolve(root, rid):
    root = d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root, [rid], True)
        record, path = eb.load_record(root, rid)
        value = common.parse_json(limited_bytes(path, MAX_BYTES), MAX_BYTES)
        require(record['kind'] == 'pipeline-run' and record.get('metadata') == {'role': ROLE}
                and record['derived_from'] == value['graph_record_id'], 'Circuit hypothesis dependency mismatch')
        parent, _ = eb.load_record(root, value['graph_record_id'])
        require(record['license'] == parent['license'], 'Circuit hypothesis license mismatch')
        expected = build(root, value['graph_record_id'])
        require(eb.encode(value) == eb.encode(expected), 'Circuit hypothesis replay differs')
        return expected


def main():
    p = argparse.ArgumentParser(description=__doc__); p.add_argument('--root', required=True, type=Path)
    sub = p.add_subparsers(dest='command', required=True)
    d = sub.add_parser('derive'); d.add_argument('--graph', required=True)
    r = sub.add_parser('resolve'); r.add_argument('--record', required=True); r.add_argument('--out', required=True, type=Path)
    a = p.parse_args()
    if a.command == 'derive': print(json.dumps(derive(a.root, a.graph)))
    else:
        out = d_path(a.out); require(not out.is_relative_to(d_path(a.root)) and not out.exists(), 'New output outside authority required')
        value = resolve(a.root, a.record)
        with out.open('xb') as stream: stream.write(eb.encode(value))
        print(json.dumps(dict(state='resolved-circuit-hypotheses', out=str(out))))


if __name__ == '__main__': main()
