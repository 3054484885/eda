"""Compare numbered OCR label candidates in an explicit region to observed ENET pins.

No aliases, inferred TAB numbers, OCR score approval or wire recognition.
"""
from __future__ import annotations
import argparse
from collections import Counter
from copy import deepcopy
import json
from pathlib import Path
import re
from jsonschema.exceptions import ValidationError
import evidence_base as eb
import enet_module_store as em
import kb
import library_page_store as common
import ocr_candidates as ocr
import reference_circuit as reference
from verify_jlceda_probe import require

ROOT=Path(__file__).resolve().parents[1]
SCHEMA=ROOT/'knowledge/schemas/ocr-pin-label-plan-v1.schema.json'
MAX_BYTES=32*1024*1024


def parse_numbered_label(text):
    """Literal supported grammar, shared with whole-page candidate discovery."""
    return re.fullmatch(r'([0-9]{1,32}):[ \t]*([A-Z][A-Z0-9 /()+_.-]{0,255})',text)


def build(root,plan):
    root=em.d_path(root)
    require(len(eb.encode(plan))<=65536,'OCR label plan byte budget exceeded')
    eb.configuration_validator(SCHEMA).validate(plan)
    require(type(plan['schema_version']) is int,'Integer plan version required')
    with eb.verification_scope(root):
        deps=[plan['ocr_record_id'],plan['candidate_record_id']]
        common.dependencies(root,deps,True)
        records=eb.verified_records(root)
        active=eb.active_records(records);active_ids={r['record_id'] for r in active}
        record,path=eb.load_record(root,plan['ocr_record_id'])
        require(record['kind']=='ocr-candidates','OCR candidate record required')
        payload=common.parse_json(em.limited_bytes(path,MAX_BYTES),MAX_BYTES)
        require(len(payload.get('pages',[]))==1,'Single archived OCR page required')
        source,_=eb.load_record(root,payload['source']['record_id'])
        # Rebuild with existing provenance/geometry/model checks, never trust saved reports.
        units=ocr.authoritative_units(root,record,source,active_ids)
        page=payload['pages'][0]
        require(page['state']=='completed','Completed OCR page required')
        common.dependencies(root,[payload['structure']['record_id'],source['record_id'],page['preview_record_id']],True)
        reference.box(plan['region'],[0,0,*page['pdf_size_points']])
        target=em.resolve_candidate(root,plan['candidate_record_id'])
        require(target['candidate']['schema_version']==2,'Observed ENET v2 required')
        hits=[c for c in target['candidate']['components'] if c['id']==plan['component_id']]
        require(len(hits)==1,'Unique selected ENET component required')
        component=hits[0];selected=[];clipped=[];unparsed=[];parsed=[]
        for item in page['items']:
            a=item['bbox'];b=plan['region']
            if max(a[0],b[0])>=min(a[2],b[2]) or max(a[1],b[1])>=min(a[3],b[3]):continue
            selected.append(deepcopy(item))
            if not (b[0]<=a[0]<=a[2]<=b[2] and b[1]<=a[1]<=a[3]<=b[3]):
                clipped.append(item['id']);continue
            # Exact numbered-label grammar only; no sequences, NC inference or correction.
            match=parse_numbered_label(item['text'])
            if match:parsed.append(dict(number=match[1],name=match[2],item=deepcopy(item)))
            else:unparsed.append(item['id'])
        require(len(selected)<=512,'OCR region line budget exceeded')
        counts=Counter(r['number'] for r in parsed)
        pins=component['pins'];pin_counts=Counter(p['number'] for p in pins)
        rows=[]
        for label in parsed:
            candidates=[p for p in pins if p['number']==label['number']]
            pin=candidates[0] if len(candidates)==1 else None
            state=('region-clipped' if clipped else 'ambiguous-ocr-number' if counts[label['number']]!=1
                   else 'missing-or-ambiguous-export-number' if pin is None
                   else 'unknown-export-name' if not isinstance(pin['name'],str) or not pin['name'].strip()
                   else 'literal-exact' if label['name']==pin['name'] else 'literal-different')
            rows.append(dict(**label,state=state,target_pin=deepcopy(pin),target_number_count=pin_counts[label['number']]))
        represented={r['number'] for r in rows if r['state'] in ('literal-exact','literal-different','unknown-export-name')}
        result=dict(schema_version=1,kind='ocr-pin-label-diagnostic',plan=deepcopy(plan),
            source={k:deepcopy(source.get(k)) for k in common.DESCRIPTOR_KEYS},
            ocr_record={k:deepcopy(record.get(k)) for k in common.DESCRIPTOR_KEYS},
            producer=deepcopy(payload['producer']),page=page['page'],preview_record_id=page['preview_record_id'],
            selected_items=selected,clipped_item_ids=clipped,unparsed_item_ids=unparsed,rows=rows,
            unmatched_target_pins=[deepcopy(p) for p in pins if p['number'] not in represented],
            target=target,ocr_rebuilt_unit_count=len(units),assessment='candidate-unreviewed',
            region_state='clipped' if clipped else 'selected',completeness='not-proven',
            physical_mapping='not-proven',design_use='not-authorized',
            implementation={p:kb.file_digest(Path(p)) for p in (str(Path(__file__)),str(SCHEMA),str(Path(ocr.__file__)))},
            limitations=['Caller explicitly selects region and target; no automatic package applicability or figure discovery.',
                'Numbered OCR labels only; unparsed/clipped text and every unmatched target pin retained.',
                'Exact strings only; spaces, leading zeros and TAB are not normalized or aliased.',
                'OCR/model provenance checks are replay, not independent semantic verification or calibrated confidence.',
                'No pin-number inference, connectivity, approved field import, host operation or electrical acceptance.'])
        require(len(eb.encode(result))<=64*1024*1024,'OCR label diagnostic output budget exceeded')
        return result


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root',required=True,type=Path);p.add_argument('--plan',required=True,type=Path)
    p.add_argument('--output',required=True,type=Path);a=p.parse_args()
    try:
        root=em.d_path(a.root);out=em.d_path(a.output)
        require(not out.exists() and not out.is_relative_to(root),'New output outside authority required')
        plan=common.parse_json(em.limited_bytes(em.d_path(a.plan),65536),65536)
        value=build(root,plan)
        with out.open('xb') as f:f.write(eb.encode(value))
        print(json.dumps(dict(ok=True,rows=len(value['rows']),unmatched=len(value['unmatched_target_pins']),design_use=value['design_use'])))
    except (ValueError,OSError,KeyError,TypeError,RuntimeError,RecursionError,ValidationError) as exc:
        print(json.dumps(dict(ok=False,error=type(exc).__name__,message=str(exc)[:512])));return 1
    return 0


if __name__=='__main__':raise SystemExit(main())
