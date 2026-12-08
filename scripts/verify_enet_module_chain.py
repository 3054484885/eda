"""Exercise actual optimized CLI import/query/restore for a selected export subgraph."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import subprocess
import sys
import evidence_base as eb
from enet_module_store import d_path, limited_bytes, MAX_REPORT_BYTES
from verify_jlceda_probe import ROOT, require, same_json, strict_loads


def run_chain(report_path, component_ids, run_dir):
    run = d_path(run_dir)
    require(run.is_relative_to((ROOT/'.runtime').resolve()) and not run.exists(), 'Fresh checkout .runtime directory required')
    run.mkdir(parents=True)
    report_bytes = limited_bytes(d_path(report_path), MAX_REPORT_BYTES)
    captured = run/'input-report.json'
    captured.write_bytes(report_bytes)
    selection=run/'selection.json'
    selection.write_text(json.dumps(component_ids),encoding='utf-8')
    store, restored=run/'store',run/'restored'
    commands=[]
    def invoke(script, args, success=True):
        command=[sys.executable,'-O',str(ROOT/'scripts'/script),*map(str,args)]
        result=subprocess.run(command,cwd=ROOT,capture_output=True,text=True,encoding='utf-8',timeout=60)
        entry=dict(script=script,arguments=list(map(str,args)),returncode=result.returncode,stdout=result.stdout,stderr=result.stderr,expected_success=success)
        commands.append(entry)
        (run/'commands.json').write_text(json.dumps(commands,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        require((result.returncode==0)==success, 'Unexpected CLI result: '+script)
        return strict_loads(result.stdout) if success else None
    prefix=['--root',store]
    ids=invoke('enet_module_store.py',prefix+['import','--report',captured,'--selection',selection,'--source-uri','synthetic://r6/cli','--license','synthetic-test-only'])
    rid=ids['candidate_record_id']
    before=invoke('enet_module_store.py',prefix+['resolve','--record',rid])
    candidate=before['candidate']
    require(candidate['assessment']=='candidate-unreviewed', 'Review state upgraded')
    # Check membership independently from source pins rather than only inspecting schema.
    source=strict_loads(strict_loads(report_bytes.decode('utf-8'))['source_text'])
    selected=set(component_ids)
    expected={}
    for cid,c in source['components'].items():
        for pid,p in c['pinInfoMap'].items():
            if p['net']:
                expected.setdefault(p['net'],{'selected':set(),'external':set()})['selected' if cid in selected else 'external'].add((cid,pid))
    expected={n:groups for n,groups in expected.items() if groups['selected']}
    require(set(expected)=={n['name'] for n in candidate['nets']},'Wrong touched nets')
    for net in candidate['nets']:
        for key,group in [('selected_pins','selected'),('external_pins','external')]:
            require({(r['component_id'],r['pin_id']) for r in net[key]}==expected[net['name']][group], 'Dropped or fabricated boundary membership')
    queried=invoke('enet_module_store.py',prefix+['query','--record',rid,'--component-id',component_ids[0]])
    require(queried['provenance']['active'], 'Unexpected inactive candidate')
    invoke('enet_module_store.py',prefix+['query','--record',rid,'--component-id','missing-r6-component'],False)
    invoke('enet_module_store.py',prefix+['query','--record',rid,'--component-id',component_ids[0],'--pin-id','missing-r6-pin'],False)
    count=len(list((store/'records').glob('*.json')))
    bad=run/'bad-selection.json';bad.write_text('["missing-r6-component"]',encoding='utf-8')
    invoke('enet_module_store.py',prefix+['import','--report',captured,'--selection',bad,'--source-uri','synthetic://r6/invalid'],False)
    require(len(list((store/'records').glob('*.json')))==count,'Invalid selection wrote authority records')
    invoke('evidence_base.py',prefix+['index'])
    require(invoke('evidence_base.py',prefix+['doctor'])['ok'],'Original doctor failed')
    require(not eb.evaluation_snapshot(store)['units'],'Candidates entered broad search')
    invoke('evidence_base.py',prefix+['backup',run/'backup.zip'])
    invoke('evidence_base.py',prefix+['restore',run/'backup.zip',restored])
    invoke('evidence_base.py',['--root',restored,'index'])
    require(invoke('evidence_base.py',['--root',restored,'doctor'])['ok'],'Restored doctor failed')
    after=invoke('enet_module_store.py',['--root',restored,'resolve','--record',rid])
    require(same_json(before,after),'Restored candidate/provenance/state changed')
    after_query=invoke('enet_module_store.py',['--root',restored,'query','--record',rid,'--component-id',component_ids[0]])
    require(same_json(queried,after_query),'Restored exact query changed')
    require(not eb.evaluation_snapshot(restored)['units'],'Restored candidates entered broad search')
    summary=dict(scope='Synthetic selected export evidence only; not module recognition or engineering acceptance',
                 commands=len(commands),expected_failures=sum(not c['expected_success'] for c in commands),
                 candidate_record_id=rid,summary=candidate['summary'],assessment=candidate['assessment'],
                 source_membership_oracle='passed',bytes_provenance_state_and_queries_preserved=True,
                 original_doctor_ok=True,restored_doctor_ok=True,search_units=0)
    (run/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    return summary


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report',required=True,type=Path)
    parser.add_argument('--component-id',required=True,action='append')
    parser.add_argument('--run-dir',required=True,type=Path)
    args=parser.parse_args()
    print(json.dumps(run_chain(d_path(args.report),args.component_id,args.run_dir),ensure_ascii=True))

if __name__=='__main__':
    main()
