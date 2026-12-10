"""Compare complete explicitly mapped ENET module pin partitions via fixed C++ core."""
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
import library_page_store as common
from verify_jlceda_probe import require

ROOT = Path(__file__).resolve().parents[1]
PLAN = ROOT/'knowledge/schemas/module-topology-plan-v1.schema.json'
REQUEST = ROOT/'knowledge/schemas/net-partition-request-v1.schema.json'
RESPONSE = ROOT/'knowledge/schemas/net-partition-result-v1.schema.json'
KERNEL = ROOT/'.runtime/netpartition-k1-kernel/build/eda_netpartition_cli.exe'
MAX_PLAN = 1024 * 1024
MAX_RESULT = 64 * 1024 * 1024


def implementation():
    em.d_path(KERNEL)
    return {name:kb.file_digest(path) for name,path in dict(
        kernel=KERNEL,provider=Path(__file__),plan=PLAN,request=REQUEST,response=RESPONSE,
        candidate=Path(em.__file__),dependencies=Path(common.__file__)).items()}


def compare(root, plan, *, require_active=True):
    root=em.d_path(root)
    require(type(require_active) is bool,'Active/history policy must be boolean')
    require(len(eb.encode(plan))<=MAX_PLAN,'Topology plan byte budget exceeded')
    eb.configuration_validator(PLAN).validate(plan)
    require(type(plan['schema_version']) is int,'Integer topology version required')
    with eb.verification_scope(root):
        common.dependencies(root,[plan['reference_record_id'],plan['target_record_id']],require_active)
        reference=em.resolve_candidate(root,plan['reference_record_id'],require_active=require_active)
        target=em.resolve_candidate(root,plan['target_record_id'],require_active=require_active)
        require(reference['candidate']['schema_version']==target['candidate']['schema_version']==2,
                'Observed ENET v2 required for both modules')
        sources=[{c['id']:c for c in r['candidate']['components']} for r in (reference,target)]
        seen_components=[set(),set()];endpoints=[];bindings=[]
        for mapping in plan['components']:
            ids=[mapping['reference_component_id'],mapping['target_component_id']]
            for side,cid in enumerate(ids):
                require(cid in sources[side] and cid not in seen_components[side],
                        'Unknown or repeated mapped component')
                seen_components[side].add(cid)
            pins=[{p['id']:p for p in sources[side][cid]['pins']} for side,cid in enumerate(ids)]
            local=[set(),set()]
            for pair in mapping['pins']:
                pids=[pair['reference_pin_id'],pair['target_pin_id']]
                for side,pid in enumerate(pids):
                    require(pid in pins[side] and pid not in local[side],'Unknown or repeated mapped pin')
                    local[side].add(pid)
                eid=str(len(endpoints))
                endpoints.append(dict(id=eid,reference_net=pins[0][pids[0]]['net'] or None,
                                      target_net=pins[1][pids[1]]['net'] or None))
                bindings.append(dict(endpoint_id=eid,reference=deepcopy(pins[0][pids[0]]),
                    target=deepcopy(pins[1][pids[1]]),reference_component_id=ids[0],target_component_id=ids[1]))
            require(all(local[i]==set(pins[i]) for i in (0,1)),'All selected component pins must be mapped')
        require(all(seen_components[i]==set(sources[i]) for i in (0,1)),
                'All selected module components must be mapped')
        request=dict(schema_version=1,endpoints=endpoints)
        eb.configuration_validator(REQUEST).validate(request)
        hashes=implementation()
        completed=subprocess.run([str(KERNEL)],input=eb.encode(request),capture_output=True,
            cwd=ROOT,timeout=20,shell=False,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        require(completed.returncode==0 and not completed.stderr,'Fixed topology kernel failed')
        output=common.parse_json(completed.stdout,4*1024*1024)
        eb.configuration_validator(RESPONSE).validate(output)
        require(set(output)=={'schema_version','kind','state','endpoint_count','compared_count',
            'unresolved_ids','split_groups','merged_groups','electrical_verification'},'Topology response keys differ')
        require(type(output['schema_version']) is int and output['schema_version']==1 and
            output['kind']=='mapped-net-partition-comparison' and output['electrical_verification']=='not-run',
            'Topology response profile differs')
        unresolved=[r['id'] for r in endpoints if r['reference_net'] is None or r['target_net'] is None]
        require(type(output['endpoint_count']) is int and output['endpoint_count']==len(endpoints) and
            type(output['compared_count']) is int and output['compared_count']==len(endpoints)-len(unresolved) and
            output['unresolved_ids']==unresolved,'Topology response coverage differs')
        require(type(output['split_groups']) is list and type(output['merged_groups']) is list,
                'Topology group arrays required')
        expected_state='different' if output['split_groups'] or output['merged_groups'] else 'unresolved' if unresolved else 'equal'
        require(output['state']==expected_state,'Topology response state differs')
        require(implementation()==hashes,'Topology implementation changed during comparison')
        result=dict(schema_version=1,kind='module-topology-comparison-result',plan=deepcopy(plan),
            reference=reference,target=target,endpoint_bindings=bindings,kernel_request=request,
            topology=output,implementation=hashes,component_identity='not-assessed',
            operating_conditions='not-assessed',functional_ownership='not-established',design_use='not-authorized',
            limitations=['Explicit caller mapping, not automatic component or pin recognition.',
                'Selected exported pin net partitions only; full external fanout retained in both candidates.',
                'Same topology does not prove compatible MPN, values, pin functions, ratings, ownership or physical design.',
                'Unconnected exports are unresolved, not NC or equal open-circuit intent.',
                'No host write, simulation, manufacturing or locked incremental acceptance.',
                'Input/output budgets and timeout are not OS memory isolation; PIPE collects before size check.'])
        require(len(eb.encode(result))<=MAX_RESULT,'Topology result byte budget exceeded')
        return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('root','plan','output'):parser.add_argument('--'+name,required=True,type=Path)
    parser.add_argument('--historical',action='store_true')
    args=parser.parse_args()
    try:
        root,output=em.d_path(args.root),em.d_path(args.output)
        require(not output.is_relative_to(root),'Output must be outside authority store')
        require(not output.exists(),'Output already exists')
        plan=common.parse_json(em.limited_bytes(em.d_path(args.plan),MAX_PLAN),MAX_PLAN)
        result=compare(root,plan,require_active=not args.historical)
        with output.open('xb') as stream:stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True,topology_state=result['topology']['state'],design_use=result['design_use'])))
    except (ValueError,OSError,KeyError,TypeError,RecursionError,ValidationError,subprocess.SubprocessError) as exc:
        print(json.dumps(dict(ok=False,error=type(exc).__name__,message=str(exc)[:512])))
        raise SystemExit(1) from None


if __name__=='__main__':main()
