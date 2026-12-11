"""Source-linked geometric contact candidates for OCR-associated circuit leads."""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
from pathlib import Path

from jsonschema.exceptions import ValidationError

import evidence_base as eb
import kb
import library_page_store as common
import reference_strokes as raster
import reference_symbols_v2 as symbols
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROLE = 'reference-lead-contacts-v1'
SCHEMA = Path(__file__).resolve().parents[1] / 'knowledge/schemas/reference-lead-contacts-v1.schema.json'
MAX_REPORT = 4 * 1024 * 1024


def _bbox_intersection(a, b):
    overlap = [max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])]
    return overlap if overlap[0] < overlap[2] and overlap[1] < overlap[3] else None


def _geometry_kind(a, b, tolerance):
    """Classify an observed bbox overlap; coordinates remain geometric candidates."""
    if a['axis'] == b['axis']:
        return 'bbox-overlap-centerlines-unresolved', None
    horizontal, vertical = (a, b) if a['axis'] == 'horizontal' else (b, a)
    hx0, hy0, hx1, hy1 = horizontal['pdf_bbox']
    vx0, vy0, vx1, vy1 = vertical['pdf_bbox']
    point = [(vx0 + vx1) / 2, (hy0 + hy1) / 2]
    x, y = point
    if not (hx0 - tolerance <= x <= hx1 + tolerance and
            vy0 - tolerance <= y <= vy1 + tolerance):
        return 'bbox-overlap-centerlines-unresolved', None
    h_endpoint = min(abs(x - hx0), abs(x - hx1)) <= tolerance
    v_endpoint = min(abs(y - vy0), abs(y - vy1)) <= tolerance
    if h_endpoint and v_endpoint:
        kind = 'endpoint-endpoint-proximity'
    elif h_endpoint or v_endpoint:
        kind = 'endpoint-interior-proximity'
    else:
        kind = 'interior-crossing-proximity'
    return kind, point


def discover(stroke_report, symbol_report):
    """Associate frame lead strokes with geometric contacts, retaining all states."""
    strokes = stroke_report['strokes']
    stroke_by_id = {stroke['id']: stroke for stroke in strokes}
    require(len(stroke_by_id) == len(strokes), 'Duplicate source stroke identity')
    require(len(strokes) <= 2048 and len(stroke_report['contacts']) <= 4096,
            'Source stroke contact budget exceeded')
    require(symbol_report['source_record_id'] == stroke_report['source_record_id'] and
            symbol_report['source_sha256'] == stroke_report['source_sha256'] and
            symbol_report['page'] == stroke_report['page'] and
            symbol_report['bbox'] == stroke_report['bbox'], 'Symbol/stroke source page mismatch')
    scale = stroke_report['render']['scale']
    require(type(scale) in (int, float) and scale > 0, 'Positive raster scale required')
    # One rendered pixel in PDF points is used only to classify centerline
    # proximity. It is not an electrical clearance or a wire-join tolerance.
    tolerance = 1 / scale
    indexed = []
    for contact in stroke_report['contacts']:
        ids = contact['stroke_ids']
        require(type(ids) is list and len(ids) == 2 and ids[0] in stroke_by_id and ids[1] in stroke_by_id,
                'Contact references unknown source stroke')
        indexed.append((frozenset(ids), stroke_by_id[ids[0]], stroke_by_id[ids[1]]))

    frames = []
    for frame in symbol_report['frames']:
        frame_edges = set(frame['frame_stroke_ids'])
        frame_box = frame['frame_bbox']
        leads = []
        for lead in frame['lead_observations']:
            lead_id = lead['stroke_id']
            require(lead_id in stroke_by_id, 'Lead references unknown source stroke')
            candidates = []
            seen = set()
            for pair, first, second in indexed:
                if lead_id not in pair:
                    continue
                partner = second if first['id'] == lead_id else first
                if partner['id'] in frame_edges:
                    continue
                overlap = _bbox_intersection(stroke_by_id[lead_id]['pdf_bbox'], partner['pdf_bbox'])
                if overlap is None:
                    continue
                kind, point = _geometry_kind(stroke_by_id[lead_id], partner, tolerance)
                probe = point if point is not None else [(overlap[0] + overlap[2]) / 2,
                                                          (overlap[1] + overlap[3]) / 2]
                x0, y0, x1, y1 = frame_box
                if x0 < probe[0] < x1 and y0 < probe[1] < y1:
                    continue
                require(partner['id'] not in seen, 'Duplicate lead contact candidate')
                seen.add(partner['id'])
                candidates.append(dict(partner_stroke_id=partner['id'], partner_axis=partner['axis'],
                    geometry_kind=kind, point_pdf=point, overlap_bbox_pdf=overlap,
                    junction_marker_state='not-assessed', electrical_connection='unknown'))
            candidates.sort(key=lambda c: c['partner_stroke_id'])
            leads.append(dict(stroke_id=lead_id, side=lead['side'],
                boundary_point_pdf=deepcopy(lead['boundary_point']), number_state=lead['number_state'],
                number_items=[dict(id=item['id'], text=item['text'], bbox_pdf=deepcopy(item['bbox']))
                              for item in lead['number_items']],
                contact_search_state='bbox-contact-candidates-found' if candidates else 'no-bbox-overlap-observed',
                contacts=candidates))
        leads.sort(key=lambda item: (item['side'], item['stroke_id']))
        frames.append(dict(id=frame['id'], screen_state=frame['screen_state'],
            screen_reasons=deepcopy(frame['screen_reasons']),
            label_items=[dict(id=item['id'], text=item['text'], bbox_pdf=deepcopy(item['bbox']))
                         for item in frame['label_items']], leads=leads))
    frames.sort(key=lambda item: item['id'])
    return dict(schema_version=1, kind=ROLE, assessment='candidate-unreviewed', design_use='not-authorized',
        topology='not-extracted', source_record_id=stroke_report['source_record_id'],
        source_sha256=stroke_report['source_sha256'], stroke_record_id=symbol_report['stroke_record_id'],
        ocr_record_id=symbol_report['ocr_record_id'], page=stroke_report['page'],
        bbox_pdf=deepcopy(stroke_report['bbox']), render_scale=scale,
        implementation=dict(provider_sha256=kb.file_digest(Path(__file__)),
            schema_sha256=kb.file_digest(SCHEMA),
            symbol_provider_sha256=symbol_report['implementation']['provider_sha256'],
            stroke_provider_sha256=stroke_report['implementation']['provider_sha256'],
            ocr_provider_sha256=symbol_report['implementation']['source_consumer']['ocr_provider_sha256'],
            method='source-stroke-bbox-contact-classification-v1'), frames=frames,
        limits=[
            'Source strokes are axis-aligned raster observations; bbox overlap is not proof of a shared point.',
            'Centerline coordinates use one rendered pixel as a geometric tolerance, not an electrical tolerance.',
            'Filled junction marks, open crossings, collinear gaps, curved/slanted wires and nets are not resolved.',
            'A missing contact candidate does not mean an open circuit, NC pin, or absent connection.',
            'OCR labels and pin numbers remain unreviewed; withheld frame contacts remain withheld.',
            'This report is not a JLCEda schematic coordinate plan and does not authorize design use.'
        ])


def build(root, stroke_id, ocr_id):
    root = d_path(root)
    with eb.verification_scope(root):
        stroke_report = raster.resolve(root, stroke_id)
        symbol_report = symbols.build(root, stroke_id, ocr_id)
        require(symbol_report['stroke_record_id'] == stroke_id, 'Symbol/stroke record mismatch')
        result = discover(stroke_report, symbol_report)
        try:
            eb.configuration_validator(SCHEMA).validate(result)
        except ValidationError:
            raise ValueError('Reference lead contact report schema rejected') from None
        require(len(eb.encode(result)) <= MAX_REPORT, 'Reference lead contact report budget exceeded')
        return result


def derive(root, stroke_id, ocr_id):
    root = d_path(root)
    eb.require_write_scope(root)
    result = build(root, stroke_id, ocr_id)
    rid = eb.save_artifact(root, result,
        'derived://reference-lead-contacts-v1/' + eb.identity(result), 'pipeline-run', stroke_id,
        metadata={'role': ROLE, 'dependency_record_ids': [ocr_id]})
    return dict(record_id=rid, assessment='candidate-unreviewed', topology='not-extracted',
        design_use='not-authorized', indexes='rebuild-required')


def resolve(root, record_id, *, require_active=True):
    root = d_path(root)
    with eb.verification_scope(root):
        common.dependencies(root, [record_id], require_active)
        record, path = eb.load_record(root, record_id)
        require(record['kind'] == 'pipeline-run' and record.get('metadata', {}).get('role') == ROLE,
                'Reference lead contact role required')
        value = common.parse_json(limited_bytes(path, MAX_REPORT), MAX_REPORT)
        require(record['derived_from'] == value['stroke_record_id'] and
                record.get('metadata', {}).get('dependency_record_ids') == [value['ocr_record_id']],
                'Reference lead contact dependency mismatch')
        expected = build(root, value['stroke_record_id'], value['ocr_record_id'])
        require(eb.encode(value) == eb.encode(expected), 'Reference lead contact replay differs')
        return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    sub = parser.add_subparsers(dest='command', required=True)
    derive_parser = sub.add_parser('derive')
    derive_parser.add_argument('--strokes', required=True)
    derive_parser.add_argument('--ocr', required=True)
    resolve_parser = sub.add_parser('resolve')
    resolve_parser.add_argument('--record', required=True)
    resolve_parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    if args.command == 'derive':
        print(json.dumps(derive(args.root, args.strokes, args.ocr)))
        return
    output = d_path(args.out)
    require(not output.is_relative_to(d_path(args.root)), 'Resolve output must be outside authority')
    result = resolve(args.root, args.record)
    with output.open('xb') as stream:
        stream.write(eb.encode(result))
    print(json.dumps(dict(state='resolved-candidate', out=str(output))))


if __name__ == '__main__':
    main()
