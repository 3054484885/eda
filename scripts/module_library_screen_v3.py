"""Consume source OCR labels in the existing JLCEDA module/library screen.

Explicit, current evidence only; exact strings never grant design permission.
"""
from __future__ import annotations
import argparse
from copy import deepcopy
import json
from pathlib import Path
import subprocess
from jsonschema.exceptions import ValidationError
import evidence_base as eb
import enet_module_store as em
import kb
import module_library_screen_v2 as previous
import ocr_pin_labels as labels
import ocr_pin_discovery as discovery
from verify_jlceda_probe import require

SCHEMA=previous.library.ROOT/'knowledge/schemas/module-library-screen-plan-v3.schema.json'


def build(root,plan):
    root=em.d_path(root)
    require(len(eb.encode(plan))<=previous.shared.MAX_PLAN,'Screen v3 plan byte budget exceeded')
    eb.configuration_validator(SCHEMA).validate(plan)
    require(type(plan['schema_version']) is int,'Integer screen v3 version required')
    base=deepcopy(plan);base.pop('ocr_labels');base.pop('ocr_discovery',None);base['schema_version']=2
    previous.validate_plan(base)
    selected={b['enet_component_id'] for b in base['components']}
    seen=set()
    for entry in plan['ocr_labels']:
        eb.configuration_validator(labels.SCHEMA).validate(entry)
        require(entry['candidate_record_id']==plan['candidate_record_id'],'OCR must use the exact screened ENET record')
        cid=entry['component_id']
        require(cid in selected and cid not in seen,'OCR binding requires unique selected component')
        seen.add(cid)
    for entry in plan.get('ocr_discovery',[]):
        cid=entry['component_id']
        require(cid in selected and cid not in seen,'OCR binding requires unique selected component')
        seen.add(cid)
    with eb.verification_scope(root):
        result=previous.build(root,base)
        observations={entry['component_id']:labels.build(root,entry) for entry in plan['ocr_labels']}
        discoveries={entry['component_id']:discovery.build(root,entry['ocr_record_id']) for entry in plan.get('ocr_discovery',[])}
        for entry in plan.get('ocr_discovery',[]):
            if entry.get('selection','unique-group')=='declared-package':
                cid=entry['component_id']
                component=next(c for c in result['candidate']['components'] if c['id']==cid)
                discoveries[cid]=discovery.select_declared_package(discoveries[cid],component)
        for cid,found in discoveries.items():
            if found['selected_region'] is not None:
                observations[cid]=labels.build(root,dict(schema_version=1,kind='ocr-pin-label-plan',
                    candidate_record_id=plan['candidate_record_id'],component_id=cid,
                    ocr_record_id=found['ocr_record_id'],region=found['selected_region']))
        for row in result['components']:
            cid=row['mapping']['enet_component_id'];report=observations.get(cid)
            row['ocr_pin_labels']=deepcopy(report)
            shortages=row['shortages']
            if cid in discoveries:
                row['ocr_discovery']=deepcopy(discoveries[cid])
                if discoveries[cid]['selected_region'] is None:
                    shortages.append('ocr-discovery-'+discoveries[cid]['state'])
            if report is None:
                shortages.append('ocr-no-selected-region' if cid in discoveries else 'ocr-source-not-supplied')
            else:
                if not report['rows']:shortages.append('ocr-no-numbered-labels')
                if report['clipped_item_ids']:shortages.append('ocr-region-clipped')
                if report['unmatched_target_pins']:shortages.append('ocr-unmatched-export-pins')
                shortages.extend('ocr-'+r['state'] for r in report['rows'] if r['state']!='literal-exact')
                # Even literal agreement cannot prove MPN/package applicability.
                shortages.append('ocr-physical-applicability-unverified')
            row['shortages']=sorted(set(shortages))
            row['state']='withheld' if row['shortages'] else row['state']
        result.update(schema_version=3,plan=deepcopy(plan))
        result['summary']['withheld_components']=sum(r['state']=='withheld' for r in result['components'])
        result['implementation'].update(screen_v3=kb.file_digest(Path(__file__)),
            screen_v3_schema=kb.file_digest(SCHEMA),ocr_labels=kb.file_digest(Path(labels.__file__)),
            ocr_label_schema=kb.file_digest(labels.SCHEMA))
        if discoveries:result['implementation']['ocr_discovery']=kb.file_digest(Path(discovery.__file__))
        result['limitations'].append('Explicit current OCR source labels add shortages; no approved physical mapping, applicability or host verification.')
        require(len(eb.encode(result))<=previous.shared.MAX_OUTPUT,'Screen v3 output byte budget exceeded')
        return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('root','plan','output'):parser.add_argument('--'+name,required=True,type=Path)
    args=parser.parse_args()
    try:
        root=em.d_path(args.root);out=em.d_path(args.output)
        require(not out.exists() and not out.is_relative_to(root),'New output outside authority required')
        plan=previous.library.common.parse_json(em.limited_bytes(em.d_path(args.plan),previous.shared.MAX_PLAN),previous.shared.MAX_PLAN)
        result=build(root,plan)
        with out.open('xb') as stream:stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True,summary=result['summary'],design_use=result['design_use'])))
    except (ValueError,OSError,KeyError,TypeError,RuntimeError,RecursionError,ValidationError,subprocess.SubprocessError) as exc:
        print(json.dumps(dict(ok=False,error=type(exc).__name__,message=str(exc)[:512])));return 1
    return 0


if __name__=='__main__':raise SystemExit(main())
