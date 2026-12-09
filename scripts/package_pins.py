"""Bounded multi-package native tables; exact header labels, no pin-range inference."""
from collections import Counter
from pathlib import Path
import os
import re
import sys

import kb
import pin_candidates as pc
import structure_chunks as sc

ADAPTER = 'explicit-package-pin-table-v1'
SCHEMA = Path(__file__).resolve().parents[1] / 'knowledge/schemas/package-pin-proposal-v1.schema.json'
LIMITS = [
    'Only internal single-row No.(package) columns with unique name/type and description columns',
    'Exact package header label only, not ordering-code applicability or physical package verification',
    'Raw multiline names retained without subscript repair or aliases; Type is a raw name candidate here',
    'Compound nonblank pin identifiers withhold the entire selected table; no ranges expanded',
    'All recognized body rows retained; unsupported tables not semantically reconciled',
    'Candidate fields only; no complete pin-pad map, model, OCR, cross-page recovery or design authorization',
    'R33 module consumer does not yet support this report adapter; outputs/archive are not a transaction',
]


def mapping(table):
    if not sc.usable_header(table) or table['header']['external'] or len(table['rows']) < 2:
        return None
    head = table['rows'][0]
    if any(not isinstance(v, str) for v in head):
        return None
    packages, names, descriptions = [], [], []
    for col, value in enumerate(head):
        match = re.fullmatch(r'No\.\s*\(([^()\r\n]{1,100})\)', value)
        if match and match[1] == match[1].strip():
            packages.append(dict(column=col, label=match[1]))
        elif pc.header_name(value) in {'name', 'pin name', 'symbol', 'type'}:
            names.append(col)
        elif pc.header_name(value) == 'description':
            descriptions.append(col)
        else:
            return None
    if not 2 <= len(packages) <= 8 or len(names) != 1 or len(descriptions) != 1:
        return None
    if len({p['label'] for p in packages}) != len(packages):
        return None
    # Header must contain one separate rectangular cell per column, no hidden merges.
    cells = table.get('row_cells')
    if not cells:
        return None
    for i, box in enumerate(cells[0]):
        if box is None or box[0] >= box[2] or box[1] >= box[3] or not sc.contains(table['bbox'], box):
            return None
        if any(abs(box[e] - cells[0][0][e]) > .5 for e in (1, 3)):
            return None
        if any(other is not None and j != i and min(box[2], other[2])-max(box[0], other[0]) > .5
               for j, other in enumerate(cells[0])):
            return None
    return dict(package_columns=packages, name_column=names[0], description_column=descriptions[0])


def active_chain(root, record_id):
    import evidence_base as eb
    records = eb.verified_records(root)
    by_id = {r['record_id']: r for r in records}
    active = {r['record_id'] for r in eb.active_records(records)}
    excluded = kb.evaluation_record_ids(records)
    seen = set()
    while record_id:
        if record_id in seen or record_id not in by_id or record_id not in active or record_id in excluded:
            raise ValueError('Package pin dependency inactive, evaluation-derived, cyclic or missing')
        seen.add(record_id)
        record_id = by_id[record_id].get('derived_from')


def propose(root, structure_id, package_label, requested_pins=()):
    import evidence_base as eb
    if not isinstance(package_label, str) or not package_label.strip() or package_label != package_label.strip() or len(package_label) > 100:
        raise ValueError('Package label must be an exact nonblank header string')
    requested = list(requested_pins)
    if any(not pc.pin_identifier(p) for p in requested) or len(requested) != len(set(requested)):
        raise ValueError('Requested pins must be unique exact single decimal/grid strings')
    active_chain(root, structure_id)
    doc, source = eb.load_structure(root, structure_id)
    record, _ = eb.load_record(root, structure_id)
    metadata = source.get('metadata', {})
    if metadata.get('package') not in (None, '', package_label):
        raise ValueError('Source package declaration conflicts with selected header label')
    entity = {key: metadata.get('revision' if key == 'document_revision' else key) or None
              for key in ('manufacturer', 'mpn', 'document_revision')}
    entity['package'] = package_label
    tables, pending, counts = [], [], Counter()
    for page in doc['pages']:
        for table in page['tables']:
            roles = mapping(table)
            if roles is None:
                continue
            selected = [p['column'] for p in roles['package_columns'] if p['label'] == package_label]
            entries = []
            def anchor(quote):
                return dict(structure_record_id=structure_id, page=page['page'], block_id=table['id'], quote=quote)
            blocked = False
            for i, row in enumerate(table['rows'][1:], 1):
                entry = dict(row=i, raw_cells=row, evidence=anchor(sc.rows_text([row])),
                             state='candidate' if selected else 'package-not-selected')
                entries.append(entry)
                if not selected:
                    continue
                pin_col, name_col = selected[0], roles['name_column']
                pin, name = row[pin_col], row[name_col]
                if pin is None or isinstance(pin, str) and not pin.strip():
                    entry['state'] = 'unresolved-identifier'
                    continue
                if not pc.pin_identifier(pin):
                    entry['state'] = 'unsupported-identifier'
                    blocked = True
                    continue
                counts[pin] += 1
                if not isinstance(name, str) or not name.strip():
                    entry['state'] = 'invalid-name'
                    continue
                if not pc.clear_geometry(table, i, (pin_col, name_col)):
                    entry['state'] = 'ambiguous-geometry'
                    continue
                supports = [{**anchor(sc.rows_text([table['rows'][0]])), 'role': 'header'}]
                supports += [{**anchor(sc.rows_text([r])), 'role': 'context'}
                             for j, r in enumerate(table['rows'][1:], 1) if j != i and sc.rows_text([r]).strip()]
                field = dict(entity={**entity, 'pin': pin}, field='pin_name', category='pin', value=name,
                             unit='', value_state='known', assessment='extracted',
                             conditions={f'raw_column_{c}': sc.cell_text(v) for c, v in enumerate(row)
                                         if c not in (pin_col, name_col) and v is not None and sc.cell_text(v).strip()},
                             reason='Exact package header candidate; raw name retained; applicability and completeness unverified',
                             evidence=entry['evidence'], supporting_evidence=supports)
                pending.append((field, entry))
            if blocked:
                for entry in entries:
                    if entry['state'] == 'candidate':
                        entry['state'] = 'table-withheld'
            tables.append(dict(page=page['page'], block_id=table['id'], table_sha256=eb.identity(table),
                               mapping=roles, state='selected' if selected else 'package-not-selected',
                               completeness='not-proven', rows=entries))
    fields = []
    for field, entry in pending:
        if entry['state'] == 'candidate':
            if counts[field['entity']['pin']] > 1:
                entry['state'] = 'duplicate-pin'
            else:
                fields.append(field)
    found = {f['entity']['pin'] for f in fields}
    for pin in requested:
        if pin not in found:
            fields.append(dict(entity={**entity, 'pin': pin}, field='pin_name', category='pin', value=None,
                               unit=None, conditions={}, value_state='unknown', assessment='extracted',
                               reason='Requested pin not unambiguously extracted; not absence or NC',
                               evidence=None, supporting_evidence=[]))
    payload = dict(schema_version=2, set_id=ADAPTER+'/'+eb.identity(dict(structure=structure_id, package=package_label, requested=requested)),
                   structure_record_id=structure_id, source_sha256=source['sha256'], fields=fields) if fields else None
    if payload:
        eb.validate_assertions(root, payload)
    report = dict(schema_version=1, adapter=ADAPTER, structure_record_id=structure_id, structure_sha256=record['sha256'],
                  source_record_id=source['record_id'], source_sha256=source['sha256'],
                  implementation_sha256=kb.file_digest(Path(__file__)), pin_rules_sha256=kb.file_digest(Path(pc.__file__)),
                  structure_rules_sha256=kb.file_digest(Path(sc.__file__)),
                  assertion_schema_sha256=kb.file_digest(SCHEMA.parent/'field-assertions-v2.schema.json'),
                  assertions_sha256=eb.identity(payload) if payload else None,
                  package_label=package_label, package_applicability='header-label-only', design_use='not-authorized',
                  requested_pins=requested, status='candidates' if found else 'unknown' if fields else 'unsupported',
                  counts=dict(known=len(found), unknown=len(fields)-len(found), interpreted_tables=len(tables)),
                  tables=tables, completeness='not-proven', limitations=LIMITS)
    eb.configuration_validator(SCHEMA).validate(report)
    return payload, report


def export(root, structure_id, package_label, output, report_path, requested_pins=()):
    import evidence_base as eb
    root, output, report_path = (Path(p).resolve() for p in (root, output, report_path))
    if sys.platform == 'win32' and any(p.drive.upper() != 'D:' for p in (root, output, report_path)):
        raise ValueError('Package pin outputs must stay on D:')
    if output == report_path or any(p.exists() or p.is_relative_to(root) for p in (output, report_path)):
        raise ValueError('Outputs must be distinct new paths outside store')
    payload, report = propose(root, structure_id, package_label, requested_pins)
    rid = eb.save_artifact(root, report, f'run://{ADAPTER}/{eb.identity(report)}', 'pipeline-run', structure_id, 'package-pins.json')
    for path, value in ((output, payload), (report_path, report)):
        if value is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('xb') as stream:
                stream.write(eb.encode(value)); stream.flush(); os.fsync(stream.fileno())
    return dict(ok=True, status=report['status'], counts=report['counts'], run_record_id=rid,
                output=str(output) if payload else None, report=str(report_path))


def resolve_proposal(root, record_id):
    import evidence_base as eb
    active_chain(root, record_id)
    record, path = eb.load_record(root, record_id)
    if record['kind'] != 'pipeline-run':
        raise ValueError('Expected package pin pipeline-run')
    report = eb.read_json(path)
    eb.configuration_validator(SCHEMA).validate(report)
    if record['derived_from'] != report['structure_record_id']:
        raise ValueError('Package pin report parent mismatch')
    payload, expected = propose(root, report['structure_record_id'], report['package_label'], report['requested_pins'])
    if eb.encode(report) != eb.encode(expected):
        raise ValueError('Package pin report differs from complete current replay')
    return payload, report
