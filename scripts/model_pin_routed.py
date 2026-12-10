"""Read-only source-row checks for explicitly selected existing pin adapters."""
from __future__ import annotations
import copy
import hashlib
from pathlib import Path
import evidence_base as eb
import kb
import model_field_candidates as mf
import model_pin_reconciliation as basic
import pin_candidates as pc
import pin_source_router as router
import structure_chunks as sc
from enet_module_store import d_path

ADAPTER = 'model-pin-routed-v1'
LIMITATIONS = [
    'Explicit adapter selection, not automatic agreement, pin-map merging or engineering approval.',
    'Package labels identify source columns only; ordering-code and physical applicability remain unproven.',
    'Multiline raw names are preserved; no aliases, whitespace repair or subscript reconstruction.',
    'Read-only source comparison, never assertion import, selection authorization or EDA write.',
]


def reconcile(root, task, response, *, selected_adapter, package_label=None, header_record_id=None):
    root = d_path(root)
    with eb.verification_scope(root):
        return copy.deepcopy(_reconcile(root, copy.deepcopy(task), copy.deepcopy(response),
            selected_adapter, package_label, header_record_id))


def _reconcile(root, task, response, selected_adapter, package_label, header_record_id):
    payload, receipt = mf.prepare(root, task, response)
    specs = [f for f in task['fields'] if f['field']=='pin_name' and f['category']=='pin']
    if not specs:
        raise ValueError('At least one pin_name field is required')
    routed = router.route(root, task['structure_record_id'], [f['pin'] for f in specs],
                          package_label, header_record_id)
    selections = [r for r in routed['results'] if r['adapter']==selected_adapter]
    if len(selections)!=1:
        raise ValueError('Selected adapter was not routed; supply required source configuration')
    selected = selections[0]
    doc, _ = eb.load_structure(root, task['structure_record_id'])
    if response.get('kind')=='model-field-quotes':
        import model_field_quotes
        positional, _ = model_field_quotes.locate(root, task, response)
    else:
        positional = response
    spans = {f['id']:f['evidence'] for f in positional['fields']}
    answers = {spec['id']:f for spec,f in zip(task['fields'],payload['fields'],strict=True)}
    candidates = (selected['payload'] or {}).get('fields',[])
    # Parse and fingerprint the same immutable-per-operation configuration bytes.
    contract_bytes = eb.configuration_bytes(basic.SCHEMA)
    contract = kb.read_json_from_bytes(contract_bytes)
    from jsonschema import Draft202012Validator
    field_validator = Draft202012Validator({'$defs':contract['$defs'],'$ref':'#/$defs/field'})
    output=[]
    for spec in specs:
        rows=[f for f in candidates if f['entity'].get('pin')==spec['pin']]
        known=[f for f in rows if f['value_state']=='known']
        det=known[0] if len(known)==1 else None
        answer=answers[spec['id']];anchor=answer['evidence']
        state='known' if det else 'ambiguous' if len(known)>1 else 'unknown' if rows else 'unsupported'
        location=None;exact=False;same_scope=False
        if det:
            evidence=det['evidence']
            page=next(p for p in doc['pages'] if p['page']==evidence['page'])
            table=next(t for t in page['tables'] if t['id']==evidence['block_id'])
            pin_col,name_col,start=_columns(routed,selected,table,evidence['page'])
            indices=[i for i,row in enumerate(table['rows']) if i>=start and row[pin_col]==spec['pin']]
            if len(indices)!=1:
                raise ValueError('Adapter candidate does not map to one raw row')
            row=indices[0]
            if table['rows'][row][name_col]!=det['value']:
                raise ValueError('Adapter name differs from raw source cell')
            location=dict(page=page['page'],block_id=table['id'],row=row,pin_column=pin_col,name_column=name_col)
            if anchor and anchor['page']==page['page']:
                block=next(b for b in page['blocks']+page['tables'] if b['id']==anchor['block_id'])
                same_scope=(block['id']==table['id'] or ('rows' not in block and sc.contains(table['bbox'],block['bbox'])))
                span=spans[spec['id']]
                if block['id']==table['id']:
                    prefix=sum(len(sc.rows_text([r]))+1 for r in table['rows'][:row])
                    prefix+=sum(len(sc.cell_text(c))+3 for c in table['rows'][row][:name_col])
                    exact=(span['value_start'],span['value_end'])==(prefix,prefix+len(det['value']))
                elif same_scope:
                    exact=(sc.contains(table['row_cells'][row][name_col],block['bbox']) and
                           sc.block_text(block)==det['value'] and span['value_start']==0 and
                           span['value_end']==len(det['value']))
        value=answer['value'] if answer['value_state']=='known' else None
        status=('source-supported' if det and value==det['value'] and exact else
                'contradicted' if det and value is not None and value!=det['value'] and same_scope else 'unresolved')
        field=dict(id=spec['id'],pin=spec['pin'],model_value=value,model_state=answer['value_state'],
            deterministic_state=state,deterministic_value=det['value'] if det else None,status=status,
            reason={'source-supported':'Exact requested source name-cell match.',
                    'contradicted':'Selected source adapter declares a different name in this table.',
                    'unresolved':'No unique supported row or no exact matching name-cell position.'}[status],
            model_evidence=anchor,deterministic_evidence=det['evidence'] if det else None,
            row_location=location,model_name_cell_exact=exact)
        # Shared field contract is local, loaded explicitly; no remote schema resolution.
        field_validator.validate(field)
        output.append(field)
    result=dict(schema_version=1,kind='model-pin-routed',adapter=ADAPTER,
        task_sha256=eb.identity(task),response_sha256=eb.identity(response),
        structure_record_id=task['structure_record_id'],source_sha256=task['source_sha256'],
        selected_adapter=selected_adapter,package_label=package_label,header_record_id=header_record_id,
        routing=routed,receiver_receipt=receipt,fields=output,limitations=LIMITATIONS,
        implementation_sha256=kb.file_digest(Path(__file__)),
        field_contract_sha256=hashlib.sha256(contract_bytes).hexdigest())
    eb.configuration_validator(SCHEMA).validate(result)
    return result


def _columns(routed, selected, table, page):
    if selected['adapter']==pc.ADAPTER:
        names=[pc.header_name(n) for n in table['header']['names']]
        return (next(i for i,n in enumerate(names) if n in pc.PIN_HEADERS),
                next(i for i,n in enumerate(names) if n in pc.NAME_HEADERS),1)
    if selected['adapter']=='interpreted-pin-table-v1':
        item=next(t for t in routed['header_candidates']['tables'] if t['page']==page and t['block_id']==table['id'])
        roles={c['role']:c['column'] for c in item['mapping']['columns'] if c['role']!='auxiliary'}
        return roles['pin-number'],roles['pin-name'],item['mapping']['body_start_row']
    if selected['adapter']=='explicit-package-pin-table-v1':
        item=next(t for t in selected['report']['tables'] if t['page']==page and t['block_id']==table['id'])
        mapping=item['mapping']
        return (next(c['column'] for c in mapping['package_columns'] if c['label']==routed['package_label']),
                mapping['name_column'],1)
    raise ValueError('Unsupported selected adapter')


SCHEMA=Path(__file__).resolve().parents[1]/'knowledge/schemas/model-pin-routed-v1.schema.json'


def main():
    import argparse,json
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root',type=Path,required=True);p.add_argument('--task',type=Path,required=True)
    p.add_argument('--response',type=Path,required=True);p.add_argument('--adapter',required=True)
    p.add_argument('--package');p.add_argument('--header-record')
    args=p.parse_args()
    try:
        result=reconcile(args.root,mf.read_input(d_path(args.task)),mf.read_input(d_path(args.response)),
            selected_adapter=args.adapter,package_label=args.package,header_record_id=args.header_record)
        print(json.dumps(result,ensure_ascii=True,indent=2))
    except Exception as exc:
        print(json.dumps(dict(ok=False,error=type(exc).__name__,message=str(exc)),ensure_ascii=True));return 1
    return 0


if __name__=='__main__':raise SystemExit(main())
