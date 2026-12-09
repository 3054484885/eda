"""Consume a replay-checked header report into bounded, incomplete pin candidates."""
from collections import Counter
from pathlib import Path
import os
import sys

import kb
import pin_candidates as pc
import pin_headers as ph
import structure_chunks as sc

ADAPTER = 'interpreted-pin-table-v1'
SCHEMA = Path(__file__).resolve().parents[1] / 'knowledge/schemas/interpreted-pin-proposal-v1.schema.json'
LIMITS = [
    'Candidates only; complete pin map, exact package applicability and engineering correctness are not proven',
    'Blank or null identifiers remain unresolved rows, never inferred pad numbers, absence or NC',
    'Unsupported nonblank identifiers withhold their entire table; duplicate identifiers withheld across interpreted tables',
    'No OCR, diagram recognition, model, cross-page repair or function inference',
    'Separate output files and archived run are not a multi-file transaction',
]


def checked_header(root, record_id):
    import evidence_base as eb
    record, path = eb.load_record(root, record_id)
    if record['kind'] != 'pipeline-run':
        raise ValueError('Expected header pipeline-run')
    report = eb.read_json(path)
    eb.configuration_validator(ph.SCHEMA).validate(report)
    sid = report['structure_record_id']
    if record['derived_from'] != sid:
        raise ValueError('Header parent mismatch')
    records = eb.verified_records(root)
    active = {r['record_id'] for r in eb.active_records(records)}
    excluded = kb.evaluation_record_ids(records)
    by_id = {r['record_id']: r for r in records}
    current = record_id
    seen = set()
    while current:
        if current in seen or current not in by_id:
            raise ValueError('Header dependency cycle or missing record')
        if current in excluded or current not in active:
            raise ValueError('Header dependency is evaluation-derived or inactive')
        seen.add(current)
        current = by_id[current].get('derived_from')
    if eb.encode(report) != eb.encode(ph.propose(root, sid)):
        raise ValueError('Header report differs from current replay; derive a new revision')
    return report


def row_geometry(table, row_index, columns):
    cells = table['row_cells']
    boxes = [cells[row_index][c] for c in columns]
    if any(not ph.box_valid(b, table['bbox']) for b in boxes):
        return False
    if any(not ph.near(boxes[0][e], boxes[1][e]) for e in (1, 3)):
        return False
    for col, box in zip(columns, boxes):
        leaf = cells[1][col]
        if any(not ph.near(box[e], leaf[e]) for e in (0, 2)):
            return False
        if any(other is not None and i != col and min(box[2], other[2])-max(box[0], other[0]) > .5
               for i, other in enumerate(cells[row_index])):
            return False
        if any(other[col] is not None and i != row_index and
               min(box[3], other[col][3])-max(box[1], other[col][1]) > .5
               for i, other in enumerate(cells[2:], 2)):
            return False
    return True


def propose(root, header_record_id, requested_pins=()):
    import evidence_base as eb
    requested = list(requested_pins)
    if any(not pc.pin_identifier(p) for p in requested) or len(set(requested)) != len(requested):
        raise ValueError('Requested pins must be unique exact single decimal/grid strings')
    header = checked_header(root, header_record_id)
    sid = header['structure_record_id']
    doc, source = eb.load_structure(root, sid)
    metadata = source.get('metadata', {})
    entity = {k: metadata.get('revision' if k == 'document_revision' else k) or None
              for k in ('manufacturer', 'mpn', 'package', 'document_revision')}
    tables = {(p['page'], t['id']): t for p in doc['pages'] for t in p['tables']}
    ledger, pending, counts = [], [], Counter()
    for interpretation in header['tables']:
        if interpretation['status'] != 'candidate':
            continue
        page, block = interpretation['page'], interpretation['block_id']
        table = tables[(page, block)]
        roles = {c['role']: c['column'] for c in interpretation['mapping']['columns'] if c['role'] != 'auxiliary'}
        pin_col, name_col = roles['pin-number'], roles['pin-name']
        def anchor(quote):
            return {'structure_record_id':sid, 'page':page, 'block_id':block, 'quote':quote}
        entries = []
        blocked = False
        for i, row in enumerate(table['rows'][2:], 2):
            pin, name = row[pin_col], row[name_col]
            entry = {'row':i, 'raw_cells':row, 'evidence':anchor(sc.rows_text([row])), 'state':'candidate'}
            entries.append(entry)
            if pin is None or (isinstance(pin, str) and not pin.strip()):
                entry['state'] = 'unresolved-identifier'
                continue
            if not pc.pin_identifier(pin):
                entry['state'] = 'unsupported-identifier'
                blocked = True
                continue
            counts[pin] += 1
            if not isinstance(name, str) or not name.strip() or '\n' in name or '\r' in name:
                entry['state'] = 'invalid-name'
                continue
            if not row_geometry(table, i, (pin_col, name_col)):
                entry['state'] = 'ambiguous-geometry'
                continue
            supports = [{**interpretation['header_evidence'], 'role':'header'}]
            # Retain all unresolved/other body rows as source context, not inferred pins.
            supports += [{**anchor(sc.rows_text([r])), 'role':'context'} for j,r in enumerate(table['rows'][2:],2)
                         if j != i and sc.rows_text([r]).strip()]
            field = {'entity':{**entity,'pin':pin}, 'field':'pin_name','category':'pin', 'value':name,
                     'unit':'', 'conditions':{f'raw_column_{c}':sc.cell_text(v) for c,v in enumerate(row)
                                             if c not in (pin_col,name_col) and v is not None and sc.cell_text(v).strip()},
                     'value_state':'known','assessment':'extracted',
                     'reason':'Two-row header candidate; unresolved rows retained; completeness/package/function require review',
                     'evidence':entry['evidence'],'supporting_evidence':supports}
            pending.append((field,entry,entries))
        if blocked:
            for entry in entries:
                if entry['state'] == 'candidate': entry['state'] = 'table-withheld'
        ledger.append({'page':page,'block_id':block,'table_sha256':interpretation['table_sha256'],
                       'completeness':'not-proven','rows':entries})
    fields=[]
    for field,entry,entries in pending:
        if entry['state'] != 'candidate': continue
        if counts[field['entity']['pin']] > 1:
            entry['state']='duplicate-pin'
            continue
        fields.append(field)
    found={f['entity']['pin'] for f in fields}
    for pin in requested:
        if pin not in found:
            fields.append({'entity':{**entity,'pin':pin},'field':'pin_name','category':'pin','value':None,
                           'unit':None,'conditions':{},'value_state':'unknown','assessment':'extracted',
                           'reason':'Requested pin not unambiguously extracted; not absence or NC',
                           'evidence':None,'supporting_evidence':[]})
    payload={'schema_version':2,'set_id':ADAPTER+'/'+eb.identity({'header':header_record_id,'requested':requested}),
             'structure_record_id':sid,'source_sha256':source['sha256'],'fields':fields} if fields else None
    if payload: eb.validate_assertions(root,payload)
    report={'schema_version':1,'adapter':ADAPTER,'header_record_id':header_record_id,
            'header_report_sha256':eb.identity(header),'structure_record_id':sid,
            'implementation_sha256':kb.file_digest(Path(__file__)),
            'pin_rules_sha256':kb.file_digest(Path(pc.__file__)),
            'assertion_schema_sha256':kb.file_digest(SCHEMA.parent/'field-assertions-v2.schema.json'),
            'assertions_sha256':eb.identity(payload) if payload else None,'requested_pins':requested,
            'status':'candidates' if found else 'unknown' if fields else 'unsupported',
            'counts':{'known':len(found),'unknown':len(fields)-len(found),'interpreted_tables':len(ledger)},
            'tables':ledger,'completeness':'not-proven','limitations':LIMITS}
    eb.configuration_validator(SCHEMA).validate(report)
    return payload,report


def export(root, header_record_id, output, report_path, requested_pins=()):
    import evidence_base as eb
    root,output,report_path=(Path(p).resolve() for p in (root,output,report_path))
    if sys.platform=='win32' and any(p.drive.upper()!='D:' for p in (root,output,report_path)):
        raise ValueError('Interpreted pin outputs must stay on D:')
    if output==report_path or any(p.exists() or p.is_relative_to(root) for p in (output,report_path)):
        raise ValueError('Outputs must be distinct new paths outside store')
    payload,report=propose(root,header_record_id,requested_pins)
    run=eb.save_artifact(root,report,f'run://{ADAPTER}/{eb.identity(report)}','pipeline-run',header_record_id,'interpreted-pins.json')
    for path,value in ((output,payload),(report_path,report)):
        if value is None: continue
        path.parent.mkdir(parents=True,exist_ok=True)
        with path.open('xb') as stream:
            stream.write(eb.encode(value));stream.flush();os.fsync(stream.fileno())
    return {'ok':True,'status':report['status'],'counts':report['counts'],'run_record_id':run,
            'output':str(output) if payload else None,'report':str(report_path)}


def resolve_proposal(root, run_record_id):
    """Current-only downstream consumption; full replay, never trust a report hash alone."""
    import evidence_base as eb
    record,path=eb.load_record(root,run_record_id)
    if record['kind']!='pipeline-run':
        raise ValueError('Expected interpreted pin pipeline-run')
    report=eb.read_json(path)
    eb.configuration_validator(SCHEMA).validate(report)
    if record['derived_from']!=report['header_record_id']:
        raise ValueError('Interpreted pin report parent mismatch')
    records=eb.verified_records(root)
    if run_record_id in kb.evaluation_record_ids(records) or run_record_id not in {r['record_id'] for r in eb.active_records(records)}:
        raise ValueError('Interpreted pin report is inactive or evaluation-derived')
    payload,expected=propose(root,report['header_record_id'],report['requested_pins'])
    if eb.encode(report)!=eb.encode(expected):
        raise ValueError('Interpreted pin report differs from complete replay')
    return payload,report
