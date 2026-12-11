"""Link source-bound raster symbol leads to native PDF segment observations."""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
import math
from pathlib import Path
import tempfile

import evidence_base as eb
import kb
import library_page_store as common
import reference_strokes as raster
import reference_symbols_v2 as symbols
import reference_vector_relations as vectors
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROLE = 'reference-lead-vectors-v1'
SCHEMA = Path(__file__).resolve().parents[1] / 'knowledge/schemas/reference-lead-vectors-v1.schema.json'
MAX_COMPARISONS = 2_000_000
MAX_MATCHES = 8192
MAX_REPORT = 8 * 1024 * 1024


def label(item):
    return {key: deepcopy(item[key]) for key in ('id', 'text', 'bbox')}


def finite(value):
    try:
        valid = type(value) in (int, float) and math.isfinite(value)
    except OverflowError:
        valid = False
    require(valid, 'Finite coordinate required')
    return value


def box(value):
    require(type(value) is list and len(value) == 4, 'Four-coordinate bbox required')
    x0, y0, x1, y1 = map(finite, value)
    require(x0 < x1 and y0 < y1, 'Positive bbox required')
    return x0, y0, x1, y1


def discover(stroke, symbol, vector):
    for other in (symbol,):
        require(all(other[k] == stroke[k] for k in ('source_record_id', 'source_sha256', 'page', 'bbox')),
                'Symbol/stroke source page mismatch')
    require(vector['source']['record_id'] == stroke['source_record_id'] and
            vector['source']['sha256'] == stroke['source_sha256'] and vector['page'] == stroke['page'],
            'Vector/stroke source page mismatch')
    x0, y0, x1, y1 = box(stroke['bbox'])
    px0, py0, px1, py1 = box(vector['page_bbox'])
    require(px0 <= x0 < x1 <= px1 and py0 <= y0 < y1 <= py1, 'Stroke region outside vector page')
    scale = finite(stroke['render']['scale'])
    require(scale > 0, 'Positive render scale required')
    tolerance = finite(1 / scale)
    require(len(stroke['strokes']) <= 2048 and len(symbol['frames']) <= 512,
            'Raster observation budget exceeded')
    require(sum(len(f['lead_observations']) for f in symbol['frames']) <= 8192,
            'Lead observation budget exceeded')
    lines = {s['id']: s for s in stroke['strokes']}
    require(len(lines) == len(stroke['strokes']), 'Duplicate stroke identity')
    segments = vector['line_segments']
    require(len(segments) <= vectors.MAX_LINE_SEGMENTS, 'Native segment budget exceeded')
    segment_ids = {s['id'] for s in segments}
    require(len(segment_ids) == len(segments), 'Duplicate segment identity')
    relation_ids = set()
    relation_map = {sid: [] for sid in segment_ids}
    require(len(vector['relations']) <= vectors.MAX_RELATIONS, 'Vector relation budget exceeded')
    for relation in vector['relations']:
        require(relation['id'] not in relation_ids, 'Duplicate relation identity')
        relation_ids.add(relation['id'])
        require(len(relation['primitive_ids']) == 2 and all(s in segment_ids for s in relation['primitive_ids']),
                'Dangling vector relation')
        for sid in relation['primitive_ids']:
            relation_map[sid].append(relation['id'])
    prepared = []
    for segment in segments:
        require(segment['path_type'] in ('s', 'fs'), 'Stroked segment required')
        points = segment['points']
        require(len(points) == 2 and all(len(p) == 2 for p in points), 'Two segment endpoints required')
        a, b = [tuple(map(finite, point)) for point in points]
        if a == b:
            continue
        if a[1] == b[1]:
            prepared.append((segment['id'], 'horizontal', min(a[0], b[0]), max(a[0], b[0]), a[1]))
        elif a[0] == b[0]:
            prepared.append((segment['id'], 'vertical', min(a[1], b[1]), max(a[1], b[1]), a[0]))
    frames = []
    comparisons = matches = relation_references = 0
    frame_ids = set()
    for frame in sorted(symbol['frames'], key=lambda f: f['id']):
        require(frame['id'] not in frame_ids, 'Duplicate frame identity')
        frame_ids.add(frame['id'])
        leads = []
        seen = set()
        for lead in sorted(frame['lead_observations'], key=lambda l: (l['side'], l['stroke_id'])):
            sid = lead['stroke_id']
            require(sid in lines and sid not in seen, 'Unknown or duplicate lead stroke')
            seen.add(sid)
            line = lines[sid]
            a, b, c, d = box(line['pdf_bbox'])
            axis = line['axis']
            require(axis in ('horizontal', 'vertical'), 'Axis-aligned raster stroke required')
            lo, hi, center = (a, c, (b + d) / 2) if axis == 'horizontal' else (b, d, (a + c) / 2)
            candidates = []
            for vid, vaxis, vlo, vhi, vcenter in prepared:
                comparisons += 1
                require(comparisons <= MAX_COMPARISONS, 'Lead/vector comparison budget exceeded')
                if axis != vaxis:
                    continue
                overlap = min(hi, vhi) - max(lo, vlo)
                distance = abs(center - vcenter)
                if overlap <= 0 or distance > tolerance:
                    continue
                matches += 1
                require(matches <= MAX_MATCHES, 'Lead/vector match budget exceeded')
                relation_references += len(relation_map[vid])
                require(relation_references <= vectors.MAX_RELATIONS,
                        'Lead/vector relation reference budget exceeded')
                candidates.append(dict(segment_id=vid, overlap_pdf_points=overlap,
                    centerline_distance_pdf_points=distance, relation_ids=sorted(relation_map[vid]),
                    electrical_connection='unknown'))
            candidates.sort(key=lambda c: c['segment_id'])
            leads.append(dict(stroke_id=sid, side=lead['side'], boundary_point_pdf=deepcopy(lead['boundary_point']),
                number_state=lead['number_state'], number_items=[label(i) for i in lead['number_items']],
                match_state='unmatched' if not candidates else 'single-geometric-candidate' if len(candidates) == 1 else 'ambiguous-geometric-candidates',
                candidates=candidates))
        frames.append(dict(id=frame['id'], screen_state=frame['screen_state'],
            screen_reasons=deepcopy(frame['screen_reasons']), label_items=[label(i) for i in frame['label_items']], leads=leads))
    result = dict(schema_version=1, kind=ROLE, source_record_id=stroke['source_record_id'],
        source_sha256=stroke['source_sha256'], page=stroke['page'], bbox_pdf=deepcopy(stroke['bbox']),
        stroke_record_id=symbol['stroke_record_id'], ocr_record_id=symbol['ocr_record_id'],
        relation_record_id=vector['record_id'], tolerance_pdf_points=tolerance, frames=frames,
        counts=dict(comparisons=comparisons, matches=matches, axis_aligned_segments=len(prepared)),
        assessment='candidate-unreviewed', topology='not-extracted', design_use='not-authorized',
        implementation=dict(provider_sha256=kb.file_digest(Path(__file__)), schema_sha256=kb.file_digest(SCHEMA)),
        limits=['One render pixel is an observation tolerance, not an electrical joining rule.',
                'All parallel overlapping matches are retained; text, outlines and partial spans may match.',
                'Slanted lines, curves, rectangles, visibility and clipping semantics are not resolved.',
                'Relation references include the whole matched segment and may lie outside the lead region.',
                'Unmatched does not mean NC or open circuit; no electrical net or EDA plan is produced.'])
    eb.configuration_validator(SCHEMA).validate(result)
    require(len(eb.encode(result)) <= MAX_REPORT, 'Lead/vector report byte budget exceeded')
    return result


def build(root, stroke_id, ocr_id, relation_id, *, _locked=False):
    root = d_path(root)
    with eb.verification_scope(root, _locked=_locked):
        common.dependencies(root, [stroke_id, ocr_id, relation_id], True)
        stroke = raster.resolve(root, stroke_id)
        symbol = symbols.build(root, stroke_id, ocr_id)
        vector = vectors.resolve(root, relation_id)
        vector['record_id'] = relation_id
        return discover(stroke, symbol, vector)


def derive(root, stroke_id, ocr_id, relation_id):
    root = d_path(root)
    eb.require_write_scope(root)
    with kb.store_lock(root):
        result = build(root, stroke_id, ocr_id, relation_id, _locked=True)
        parent, _ = eb.load_record(root, relation_id)
        temporary = Path(__file__).resolve().parents[1] / '.runtime' / 'temporary'
        temporary.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=temporary) as folder:
            path = Path(folder) / 'lead-vectors.json'
            path.write_bytes(eb.encode(result))
            rid = kb._add(root, path, 'derived://' + ROLE + '/' + eb.identity(result),
                kind='pipeline-run', derived_from=relation_id, license=parent['license'],
                metadata={'role': ROLE, 'dependency_record_ids': [stroke_id, ocr_id]})
    return dict(record_id=rid, indexes='rebuild-required', design_use='not-authorized', counts=result['counts'])


def resolve(root, rid):
    root = d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root, [rid], True)
        record, path = eb.load_record(root, rid)
        value = common.parse_json(limited_bytes(path, MAX_REPORT), MAX_REPORT)
        require(record['kind'] == 'pipeline-run' and record.get('metadata') == dict(role=ROLE,
            dependency_record_ids=[value['stroke_record_id'], value['ocr_record_id']]) and
            record['derived_from'] == value['relation_record_id'], 'Lead/vector record dependencies differ')
        parent, _ = eb.load_record(root, value['relation_record_id'])
        require(record['license'] == parent['license'], 'Lead/vector license differs')
        expected = build(root, value['stroke_record_id'], value['ocr_record_id'], value['relation_record_id'])
        require(eb.encode(value) == eb.encode(expected), 'Lead/vector replay differs')
        return expected


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root', type=Path, required=True)
    sub = p.add_subparsers(dest='command', required=True)
    d = sub.add_parser('derive')
    for name in ('strokes', 'ocr', 'relations'):
        d.add_argument('--' + name, required=True)
    r = sub.add_parser('resolve')
    r.add_argument('--record', required=True)
    r.add_argument('--out', type=Path, required=True)
    args = p.parse_args()
    if args.command == 'derive':
        print(json.dumps(derive(args.root, args.strokes, args.ocr, args.relations)))
    else:
        out = d_path(args.out)
        require(not out.is_relative_to(d_path(args.root)), 'Output outside authority required')
        result = resolve(args.root, args.record)
        with out.open('xb') as stream:
            stream.write(eb.encode(result))
        print(json.dumps(dict(state='resolved-candidate', out=str(out))))


if __name__ == '__main__':
    main()
