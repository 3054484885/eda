"""Immutable requirement checkpoints, exact whole-item locks and conservative re-screening."""
from __future__ import annotations

import argparse
from copy import deepcopy
from decimal import Decimal
import datetime as dt
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

import component_screen as cs
import evidence_base as eb
import kb
import module_evidence as me
import wish_requirements as wr
import wish_candidate_store as ws
from enet_module_store import d_path, limited_bytes, MAX_REPORT_BYTES
from verify_jlceda_probe import ROOT, require, strict_loads

ROLE = 'requirement-checkpoint-v1'
ROLES = tuple(f'requirement-checkpoint-v{v}' for v in (1, 2, 3))
MAX_REVISIONS = 32
MAX_RANGE_CALLS = 8192
LIMITS = [
    'Whole requirement items are locked; product intent and ordering are separately reported global changes, not locked geometry.',
    'Locks only grow; caller declarations are unauthenticated and are not engineering approval.',
    'Any accepted revision re-screens all frozen local candidates, not a complete physical downstream dependency graph.',
    'Archived ancestors replay historically; current result dependencies must be active for default reads.',
    'Frozen pool completeness is not certified; no final selection, EDA write, simulation, ERC/DRC or manufacturing approval.',
    'Two caller-trusted executable hashes are provenance, not authentication; replay requires the original binaries.',
    'JSON input that loses numeric precision on Python serialization is rejected; prior upstream rounding cannot be recovered.',
    'Maximum 32 revisions, 32 requirements, 32 packets, 64 components and 8192 range invocations per operation; excess fails closed.',
]


def exact(a, b):
    return eb.encode(a) == eb.encode(b)


def contract_version(value):
    require(isinstance(value, dict), 'Versioned object required')
    version = value.get('schema_version')
    require(type(version) is int and version in (1, 2, 3), 'Unsupported checkpoint version')
    return version


def validate_plan(plan):
    require(isinstance(plan, dict), 'Versioned object required')
    require(type(plan.get('schema_version')) is int, 'Integer plan version required')
    version = contract_version(plan)
    me.schema(f'requirement-change-plan-v{version}.schema.json').validate(plan)
    return version


def load_json(payload):
    require(type(payload) is bytes and len(payload) <= MAX_REPORT_BYTES, 'Invalid JSON byte budget')
    text = payload.decode('utf-8')
    value = strict_loads(text)
    def safe_float(token):
        require(len(token) <= 400, 'Numeric token byte budget')
        decimal = Decimal(token)
        require(decimal == Decimal(json.dumps(float(token), allow_nan=False)),
                'JSON numeric precision would be lost; use a decimal string')
        return float(token)
    # Structural parsing/duplicate/integer/finite validation remains strict_loads.
    json.loads(text, parse_float=safe_float)
    return value


def _hash(path):
    path = d_path(path)
    require(path.is_file(), 'Kernel executable missing')
    return hashlib.sha256(path.read_bytes()).hexdigest()


def invoke_change(kernel, request):
    kernel = d_path(kernel)
    me.schema('requirement-change-request-v1.schema.json').validate(request)
    require(type(request['schema_version']) is int, 'Integer request version required')
    payload = eb.encode(request)
    require(len(payload) <= 4*1024*1024, 'Change request byte budget')
    before = _hash(kernel)
    completed = subprocess.run([str(kernel)], input=payload, capture_output=True,
                               timeout=10, shell=False, cwd=kernel.parent)
    require(len(completed.stdout) <= 4*1024*1024, 'Change response byte budget')
    response = load_json(completed.stdout)
    me.schema('requirement-change-result-v1.schema.json').validate(response)
    require(type(response['schema_version']) is int, 'Integer response version required')
    require(response['request_id'] == request['request_id'], 'Change request ID mismatch')
    require(completed.returncode == (2 if response['status'] == 'invalid' else 0), 'Change exit/status mismatch')
    require(before == _hash(kernel), 'Change executable replaced during calculation')
    return dict(request=request, response=response, executable_sha256=before,
                request_sha256=hashlib.sha256(payload).hexdigest())


class Operation:
    """Operation-local verification state; never persists or authorizes source instructions."""
    def __init__(self, root, range_kernel, change_kernel):
        self.root, self.range_kernel, self.change_kernel = root, range_kernel, change_kernel
        self.range_hash, self.change_hash = _hash(range_kernel), _hash(change_kernel)
        self.records = eb.verified_records(root)
        self.excluded = kb.evaluation_record_ids(self.records)
        self.active = {r['record_id'] for r in eb.active_records(self.records)}
        self.calls = 0
        self.derived_cache = {}
        self.derived_bytes = 0

    def charge(self, count):
        self.calls += count
        require(self.calls <= MAX_RANGE_CALLS, 'Operation range calculation budget exceeded')

    def stable(self):
        require(self.range_hash == _hash(self.range_kernel), 'Range executable changed during operation')
        require(self.change_hash == _hash(self.change_kernel), 'Change executable changed during operation')

    def graph(self, project_id):
        uri = 'requirement-checkpoint://' + project_id
        nodes = {}
        for record in self.records:
            rid = record['record_id']
            if rid in self.excluded:
                continue
            if record['source_uri'] != uri and record.get('metadata') not in ({'role': role} for role in ROLES):
                continue
            _, path = eb.load_record(self.root, rid)
            value = load_json(limited_bytes(path, MAX_REPORT_BYTES))
            if record['source_uri'] != uri and value.get('plan', {}).get('project_id') != project_id:
                continue
            require(record['source_uri'] == uri, 'Checkpoint URI mismatch')
            version = contract_version(value)
            require(record['kind'] == 'pipeline-run' and record.get('metadata') ==
                    {'role': f'requirement-checkpoint-v{version}'}, 'Wrong checkpoint role')
            require(record['license'] == me.COMPOSITE_LICENSE, 'Wrong checkpoint license')
            me.schema(f'requirement-checkpoint-v{version}.schema.json').validate(value)
            plan = value['plan']
            require(type(value['schema_version']) is int and type(value['revision']) is int,
                    'Integer checkpoint version and revision required')
            require(plan['project_id'] == project_id, 'Checkpoint project mismatch')
            require(record.get('derived_from') == plan['root_requirements_record_id'], 'Wrong root parent')
            previous = plan['previous_checkpoint_record_id']
            require(record.get('supersedes', []) == ([] if previous is None else [previous]), 'Wrong checkpoint supersession')
            require(value['calculation']['response']['status'] in ('unchanged','changes-allowed'), 'Stored checkpoint has lock conflict')
            nodes[rid] = value
        require(len(nodes) <= MAX_REVISIONS, 'Checkpoint chain budget exceeded')
        if not nodes:
            return [], nodes
        starts = [rid for rid,v in nodes.items() if v['plan']['previous_checkpoint_record_id'] is None]
        require(len(starts) == 1, 'Multiple or absent checkpoint genesis')
        children, change_ids = {}, set()
        root_id = nodes[starts[0]]['plan']['root_requirements_record_id']
        for rid,v in nodes.items():
            plan = v['plan']; previous = plan['previous_checkpoint_record_id']
            require(plan['root_requirements_record_id'] == root_id, 'Checkpoint root changed')
            require(plan['change_id'] not in change_ids, 'Duplicate checkpoint change ID')
            change_ids.add(plan['change_id'])
            if previous is not None:
                require(previous in nodes, 'Orphan or evaluation-excluded checkpoint predecessor')
                require(v['schema_version'] >= nodes[previous]['schema_version'], 'Checkpoint version downgrade forbidden')
                require((v['schema_version'] == 3) == (nodes[previous]['schema_version'] == 3),
                        'Derived and legacy checkpoint chains cannot mix')
                require(previous not in children, 'Checkpoint branch detected')
                children[previous] = rid
        chain, current = [], starts[0]
        while current is not None:
            require(current not in chain, 'Checkpoint cycle')
            chain.append(current)
            require(nodes[current]['revision'] == len(chain), 'Checkpoint revision mismatch')
            current = children.get(current)
        require(len(chain) == len(nodes), 'Disconnected checkpoint graph')
        return chain, nodes

    def build(self, plan, previous, require_active):
        version = validate_plan(plan)
        if version == 3:
            return self.build_derived(plan, previous, require_active)
        require(previous is None or version >= previous['schema_version'], 'Checkpoint version downgrade forbidden')
        for key in ('locked_requirement_ids','packet_record_ids'):
            require(plan[key] == sorted(plan[key]), 'Frozen lists must be sorted')
        root_id = plan['root_requirements_record_id']
        require(previous is None or root_id == previous['plan']['root_requirements_record_id'], 'Checkpoint root changed')
        proposed = plan['proposed_requirements']
        inherited = previous['plan']['locked_requirement_ids'] if previous else []
        baseline = previous['plan']['proposed_requirements'] if previous else None
        _,root_path = eb.load_record(self.root, root_id)
        root_spec = load_json(limited_bytes(root_path, MAX_REPORT_BYTES))
        me.schema('product-requirements-v1.schema.json').validate(root_spec)
        self.charge(sum(i['criterion']['kind'] == 'range' for i in root_spec['items']) +
                    sum(i['criterion']['kind'] == 'range' for i in proposed['items']) +
                    (sum(i['criterion']['kind'] == 'range' for i in baseline['items']) if baseline else 0))
        original, root_checks, _ = cs._requirements(self.root, root_id, self.range_kernel, require_active)
        if baseline is None:
            baseline, baseline_checks = original, root_checks
            require(exact(proposed, original), 'Genesis must preserve original requirements')
        else:
            baseline, baseline_checks = cs.validate_requirements(eb.encode(baseline), self.range_kernel)
        proposed, proposed_checks = cs.validate_requirements(eb.encode(proposed), self.range_kernel)
        require(original['requirements_id'] == proposed['requirements_id'], 'Logical requirements identity changed')
        require(set(inherited) <= set(plan['locked_requirement_ids']), 'Locks cannot be removed')
        added = sorted(set(plan['locked_requirement_ids']) - set(inherited))
        require(set(added) <= {i['id'] for i in proposed['items']}, 'New lock target missing')
        request = dict(schema_version=1, request_id=plan['change_id'], baseline=baseline, proposed=proposed,
                       locked_requirement_ids=inherited if previous else plan['locked_requirement_ids'])
        calculation = invoke_change(self.change_kernel, request)
        require(calculation['executable_sha256'] == self.change_hash, 'Change executable differs from operation identity')
        require(calculation['response']['status'] != 'invalid', 'Change kernel rejected request')
        candidates, dependencies = [], []
        conflict = calculation['response']['status'] == 'lock-conflict'
        # Evaluation isolation applies even when lock conflict prevents screening.
        require(not (set(plan['packet_record_ids']) & self.excluded), 'Evaluation-excluded candidate packet')
        if not conflict:
            components = sum(len(me.resolve_packet(self.root,pid,require_active=require_active)['packet']['coverage']['selected_component_ids'])
                             for pid in plan['packet_record_ids'])
            require(components <= cs.MAX_COMPONENTS, 'Component budget exceeded')
            self.charge(components * sum(i['criterion']['kind'] == 'range' for i in proposed['items']))
            candidates, dependencies = cs.screen_candidates(self.root, plan['change_id'], plan['packet_record_ids'],
                                                            proposed, self.range_kernel, require_active, version=version)
        range_hashes = {check['calculation']['executable_sha256'] for check in root_checks+baseline_checks+proposed_checks}
        range_hashes.update(check['range_evaluation']['calculation']['executable_sha256']
                            for candidate in candidates for check in candidate['checks'] if check['range_evaluation'] is not None)
        require(range_hashes <= {self.range_hash}, 'Range executable differs from operation identity')
        self.stable()
        value = dict(schema_version=version,kind='requirement-checkpoint',plan=deepcopy(plan),
            canonical_plan_sha256=hashlib.sha256(eb.encode(plan)).hexdigest(),revision=previous['revision']+1 if previous else 1,
            baseline=baseline,baseline_validation=baseline_checks,proposed_validation=proposed_checks,
            inherited_lock_ids=inherited,added_lock_ids=added,calculation=calculation,range_executable_sha256=self.range_hash,
            screening_state='not-run-lock-conflict' if conflict else 'completed',packet_dependencies=dependencies,
            candidates=candidates,shortlist=[{k:c[k] for k in ('packet_record_id','component_id')} for c in candidates if c['decision_state']=='range-covered'],
            pool_scope='frozen-local-inputs',pool_completeness='not-certified',origin_authentication='caller-declared-unverified',
            selection_decision='not-made',engineering_approval='not-evaluated',assessment='candidate-unreviewed',limits=LIMITS.copy())
        if version == 2:
            value['limits'] += [
                'Screen v2 preserves native pin applicability review; range coverage does not resolve it.',
                'Absent native observations permit numeric-only shortlist entries, not pin applicability approval.',
                'Native provider historical replay requires active sources; an expired ancestor can block the chain.',
                'Upgrade v1 to v2 is explicit and irreversible in one project chain; requirement locks retain their original semantics.',
            ]
        me.schema(f'requirement-checkpoint-v{version}.schema.json').validate(value)
        require(len(eb.encode(value)) <= MAX_REPORT_BYTES, 'Checkpoint result byte budget')
        return value

    def derived(self, record_id, require_active):
        if record_id not in self.derived_cache:
            _, path = eb.load_record(self.root, record_id)
            payload = limited_bytes(path, wr.MAX_BYTES)
            self.derived_bytes += len(payload)
            require(self.derived_bytes <= 32*1024*1024, 'Operation derived input byte budget exceeded')
            envelope = load_json(payload)
            input_ids = {record_id} | {d['record_id'] for d in envelope['dependencies']}
            # Reserve a conservative upper bound before replaying nested R67
            # history: <=32 numeric inspections plus validation per history item,
            # corrected inspection and its extra validation. No second solver.
            cursor = envelope['review_plan']['inspection_record_id']
            seen = set()
            while cursor is not None:
                require(cursor not in seen and len(seen) < ws.MAX_HISTORY, 'Inspection history budget exceeded')
                seen.add(cursor)
                record, report_path = eb.load_record(self.root, cursor)
                report_bytes = limited_bytes(report_path, ws.MAX_ARTIFACT)
                _, plan_path = eb.load_record(self.root, record['derived_from'])
                plan_bytes = limited_bytes(plan_path, ws.MAX_ARTIFACT)
                self.derived_bytes += len(report_bytes)+len(plan_bytes)
                require(self.derived_bytes <= 32*1024*1024, 'Operation derived input byte budget exceeded')
                frozen_plan = load_json(plan_bytes)
                input_ids.update(d['record_id'] for d in frozen_plan['dependencies'])
                input_ids.update((cursor, record['derived_from']))
                prior = frozen_plan['supersedes']
                cursor = prior['inspection_record_id'] if prior else None
            require(len(input_ids) <= 512, 'Derived replay dependency budget exceeded')
            # Includes original source/prompt/stdout/stderr/schema bytes, not
            # merely the small derivation reports. Reserve before reconstruction.
            self.derived_bytes += sum(eb.load_record(self.root,rid)[0]['byte_length'] for rid in input_ids)
            require(self.derived_bytes <= 32*1024*1024, 'Operation derived input byte budget exceeded')
            self.charge(64*len(seen)+96)
            self.derived_cache[record_id] = wr.resolve_requirements(
                self.root, record_id, self.range_kernel, require_active=False)['derived_requirements']
        value = self.derived_cache[record_id]
        refs = [record_id]+[d['record_id'] for d in value['dependencies']]
        dependencies = ws._dependencies(self.root, refs, require_active)
        require(len(dependencies) <= 512, 'Derived dependency budget exceeded')
        return value, dependencies

    def build_derived(self, plan, previous, require_active):
        require(previous is None or previous['schema_version'] == 3, 'Derived and legacy checkpoint chains cannot mix')
        for key in ('locked_requirement_ids', 'packet_record_ids'):
            require(plan[key] == sorted(plan[key]), 'Frozen lists must be sorted')
        bindings = plan['requirement_bindings']
        require(bindings == sorted(bindings, key=lambda b: b['requirement_id']), 'Bindings must be sorted by stable requirement ID')
        stable_ids = [b['requirement_id'] for b in bindings]
        claim_ids = [b['claim_id'] for b in bindings]
        guard = 'model-semantic-review-required'
        require(len(stable_ids) == len(set(stable_ids)) and guard not in stable_ids, 'Duplicate or reserved stable requirement ID')
        require(len(claim_ids) == len(set(claim_ids)), 'Duplicate bound claim ID')
        root_id, proposed_id = plan['root_requirements_record_id'], plan['proposed_requirements_record_id']
        require(previous is None or root_id == previous['plan']['root_requirements_record_id'], 'Checkpoint root changed')
        require(previous is not None or root_id == proposed_id, 'Genesis must preserve original derived record')
        original, root_deps = self.derived(root_id, require_active)
        current, proposed_deps = self.derived(proposed_id, require_active)
        claims = {c['id']: c for c in current['review_plan']['corrected_response']['claims']}
        require(set(claim_ids) == set(claims), 'Bindings must cover every corrected claim exactly once')
        projection = {m['claim_id']: m for m in current['projection_mapping']}
        old_items = {i['id']: i for i in current['requirements']['items']}
        proposed = deepcopy(current['requirements'])
        proposed['requirements_id'] = original['requirements']['requirements_id']
        proposed['items'] = [deepcopy(old_items[guard])]
        require(proposed['items'][0]['priority'] == 'required' and
                proposed['items'][0]['criterion']['kind'] == 'unimplemented' and
                proposed['items'][0]['origin']['text'] == proposed['product_intent'], 'Complete current wish guard required')
        footprints = []
        for binding in bindings:
            claim = claims[binding['claim_id']]; mapping = projection[claim['id']]
            assumption = mapping['diagnostic_condition_assumption']
            footprint = dict(quote=claim['quote'], assertion=deepcopy(claim['assertion']),
                             diagnostic_condition_assumption=deepcopy(assumption['conditions']) if assumption else None)
            digest = hashlib.sha256(eb.encode(footprint)).hexdigest()
            item = deepcopy(old_items[mapping['requirement_id']])
            item['id'] = binding['requirement_id']
            item['origin'] = dict(kind='system-assumption', text='wish-claim-lock-sha256:'+digest)
            proposed['items'].append(item)
            footprints.append(dict(**binding, footprint=footprint, footprint_sha256=digest,
                                   diagnostic_condition_provenance=deepcopy(assumption),
                                   projection=mapping['projection']))
        baseline = deepcopy(previous['materialized_requirements']) if previous else deepcopy(proposed)
        self.charge(sum(i['criterion']['kind']=='range' for i in baseline['items']+proposed['items']))
        baseline, baseline_checks = cs.validate_requirements(eb.encode(baseline), self.range_kernel)
        proposed, proposed_checks = cs.validate_requirements(eb.encode(proposed), self.range_kernel)
        inherited = previous['plan']['locked_requirement_ids'] if previous else []
        require(set(inherited) <= set(plan['locked_requirement_ids']), 'Locks cannot be removed')
        added = sorted(set(plan['locked_requirement_ids'])-set(inherited))
        require(set(added) <= {i['id'] for i in proposed['items']}, 'New lock target missing')
        calculation = invoke_change(self.change_kernel, dict(schema_version=1, request_id=plan['change_id'],
            baseline=baseline, proposed=proposed, locked_requirement_ids=inherited if previous else plan['locked_requirement_ids']))
        require(calculation['executable_sha256'] == self.change_hash, 'Change executable differs from operation identity')
        require(calculation['response']['status'] != 'invalid', 'Change kernel rejected request')
        conflict = calculation['response']['status'] == 'lock-conflict'
        require(not (set(plan['packet_record_ids']) & self.excluded), 'Evaluation-excluded candidate packet')
        # Resolve even on conflict, including hidden packet dependencies.
        packets = [me.resolve_packet(self.root, pid, require_active=require_active) for pid in plan['packet_record_ids']]
        components = sum(len(p['packet']['coverage']['selected_component_ids']) for p in packets)
        require(components <= cs.MAX_COMPONENTS, 'Component budget exceeded')
        candidates, packet_dependencies = [], []
        if not conflict:
            self.charge(components*sum(i['criterion']['kind']=='range' for i in proposed['items']))
            candidates, packet_dependencies = cs.screen_candidates(self.root, plan['change_id'], plan['packet_record_ids'],
                proposed, self.range_kernel, require_active, version=2)
        deps = {d['record_id']: d for d in root_deps+proposed_deps}
        require(len(deps) <= 512, 'Combined derived dependency budget exceeded')
        implementation = {name: kb.file_digest(ROOT/name) for name in (
            'scripts/requirement_changes.py', 'knowledge/schemas/requirement-change-plan-v3.schema.json',
            'knowledge/schemas/requirement-checkpoint-v3.schema.json')}
        self.stable()
        value = dict(schema_version=3, kind='requirement-checkpoint', plan=deepcopy(plan),
            canonical_plan_sha256=hashlib.sha256(eb.encode(plan)).hexdigest(), revision=previous['revision']+1 if previous else 1,
            baseline=baseline, baseline_validation=baseline_checks, proposed_validation=proposed_checks,
            materialized_requirements=proposed, requirement_bindings=footprints,
            derived_requirements=dict(root=ws._descriptor(eb.load_record(self.root,root_id)[0]),
                proposed=ws._descriptor(eb.load_record(self.root,proposed_id)[0]), semantic_state='not-evaluated',
                assessment='candidate-unreviewed', engineering_authorized=False),
            source_dependencies=[deps[rid] for rid in sorted(deps)], implementation=implementation,
            inherited_lock_ids=inherited, added_lock_ids=added, calculation=calculation, range_executable_sha256=self.range_hash,
            screening_state='not-run-lock-conflict' if conflict else 'completed', packet_dependencies=packet_dependencies,
            candidates=candidates, shortlist=[], pool_scope='frozen-local-inputs', pool_completeness='not-certified',
            origin_authentication='caller-declared-unverified', selection_decision='not-made', engineering_approval='not-evaluated',
            assessment='candidate-unreviewed', limits=LIMITS.copy()+[
                'V3 requires a new derived-record genesis; mixed legacy chains and implicit migration are forbidden.',
                'Complete resulting wish required; cumulative conversational intent construction remains unsupported.',
                'Stable bindings are caller-declared; typed fingerprints are conservative whole-item locks, not semantic equivalence.',
                'Nested derived replay reserves 64 calls per inspection plus 96 per distinct derived record; 32 MiB replay inputs and 512 dependencies maximum.',
                'Full current wish remains required and unresolved; no shortlist or engineering authorization.'])
        me.schema('requirement-checkpoint-v3.schema.json').validate(value)
        require(len(eb.encode(value)) <= MAX_REPORT_BYTES, 'Checkpoint result byte budget')
        return value

    def replay(self, chain, nodes, target, require_active):
        require(target in nodes, 'Unknown or evaluation-excluded checkpoint')
        if require_active:
            require(target == chain[-1] and target in self.active, 'Checkpoint is not active head')
        previous = None
        for rid in chain[:chain.index(target)+1]:
            expected = self.build(nodes[rid]['plan'], previous, require_active and rid == target)
            require(exact(expected, nodes[rid]), 'Checkpoint differs from evidence/kernel recomputation')
            previous = expected
        return previous


def _prepare(op, plan):
    validate_plan(plan)
    chain,nodes = op.graph(plan['project_id'])
    same = [(rid,v) for rid,v in nodes.items() if v['plan']['change_id']==plan['change_id']]
    if same:
        rid,value = same[0]
        require(exact(plan,value['plan']), 'Change ID reused with different frozen request')
        return op.replay(chain,nodes,rid,False), rid
    previous_id = plan['previous_checkpoint_record_id']
    require(previous_id == (chain[-1] if chain else None), 'Stale predecessor or genesis reset')
    require(len(chain) < MAX_REVISIONS, 'Checkpoint revision budget exceeded')
    require(not chain or chain[-1] in op.active, 'Checkpoint head is superseded')
    previous = op.replay(chain,nodes,previous_id,False) if previous_id else None
    return op.build(plan,previous,True), None


def build_frozen(root, plan_bytes, range_kernel, change_kernel):
    root = me.policy(root,True)
    plan = load_json(plan_bytes)
    with eb.verification_scope(root):
        op = Operation(root,range_kernel,change_kernel)
        value,rid = _prepare(op,plan)
        return deepcopy(dict(result=value,existing_record_id=rid))


def _store(root, prepare, range_kernel, change_kernel):
    root = d_path(root); eb.require_write_scope(root)
    with tempfile.TemporaryDirectory() as tmp:
        path = d_path(tmp)/'checkpoint.json'
        with kb.store_lock(root):
            with eb.verification_scope(root,_locked=True):
                op = Operation(root,range_kernel,change_kernel)
                plan = prepare(op)
                value,existing = _prepare(op,plan)
                if existing:
                    packet_states = [me.resolve_packet(root,pid,require_active=False)['provenance']
                                     for pid in value['plan']['packet_record_ids']]
                    source_active = all(d['record_id'] in op.active for d in value.get('source_dependencies', []))
                    return dict(record_id=existing,idempotent=True,active=existing in op.active and source_active and
                        value['plan']['root_requirements_record_id'] in op.active and all(s['active'] for s in packet_states))
                require(value['calculation']['response']['status'] != 'lock-conflict', 'Locked requirement conflict; no checkpoint written')
                previous = plan['previous_checkpoint_record_id']
                if previous:
                    previous_record = next(r for r in op.records if r['record_id'] == previous)
                    require(dt.datetime.now(dt.timezone.utc) > dt.datetime.fromisoformat(previous_record['ingested_at']),
                            'Clock rollback detected; checkpoint not written')
            path.write_bytes(eb.encode(value))
            previous = plan['previous_checkpoint_record_id']
            rid = kb._add(root,path,'requirement-checkpoint://'+plan['project_id'],kind='pipeline-run',
                          derived_from=plan['root_requirements_record_id'],supersedes=[] if previous is None else [previous],
                          license=me.COMPOSITE_LICENSE,metadata={'role':f'requirement-checkpoint-v{value["schema_version"]}'})
            # The generic store selects versions by timestamp. Report its actual
            # post-write state if the system clock jumps during the commit.
            record_active = rid in {r['record_id'] for r in eb.active_records(eb.verified_records(root))}
    return dict(record_id=rid,idempotent=False,active=record_active,
                assessment='candidate-unreviewed',indexes='rebuild-required')


def import_frozen(root, plan_bytes, range_kernel, change_kernel):
    plan = load_json(plan_bytes)
    return _store(root,lambda _: plan,range_kernel,change_kernel)


def import_current(root, project_id, change_id, root_requirements_record_id, previous_checkpoint_record_id,
                   proposed_bytes, locked_requirement_ids, range_kernel, change_kernel, *, version=1):
    require(type(version) is int and version in (1, 2), 'Unsupported checkpoint version')
    proposed = load_json(proposed_bytes)
    locks = sorted(locked_requirement_ids)
    def prepare(op):
        chain,nodes = op.graph(project_id)
        plan = dict(schema_version=version,kind='requirement-change-plan',project_id=project_id,change_id=change_id,
            previous_checkpoint_record_id=previous_checkpoint_record_id,root_requirements_record_id=root_requirements_record_id,
            proposed_requirements=proposed,locked_requirement_ids=locks,packet_record_ids=[])
        # Match retry intent before discovery and stale checks, retaining original frozen pool.
        for value in nodes.values():
            if value['plan']['change_id'] == change_id:
                plan['packet_record_ids'] = value['plan']['packet_record_ids']
                require(exact(plan,value['plan']), 'Change ID reused with different intent')
                return plan
        # Schema validation precedes discovery even if an empty store has no records.
        validate_plan(plan)
        plan['packet_record_ids'] = cs._discover(root, version=version)['packet_record_ids']
        return plan
    return _store(root,prepare,range_kernel,change_kernel)


def resolve_checkpoint(root, record_id, range_kernel, change_kernel, *, require_active=True):
    root = me.policy(root,require_active)
    with eb.verification_scope(root):
        op = Operation(root,range_kernel,change_kernel)
        require(record_id not in op.excluded, 'Evaluation-excluded checkpoint')
        _,path = eb.load_record(root,record_id)
        stored = load_json(limited_bytes(path,MAX_REPORT_BYTES))
        version = contract_version(stored)
        me.schema(f'requirement-checkpoint-v{version}.schema.json').validate(stored)
        chain,nodes = op.graph(stored['plan']['project_id'])
        value = op.replay(chain,nodes,record_id,require_active)
        root_active = value['plan']['root_requirements_record_id'] in op.active
        source_active = all(d['record_id'] in op.active for d in value.get('source_dependencies', []))
        packet_states = [me.resolve_packet(root,pid,require_active=False)['provenance'] for pid in value['plan']['packet_record_ids']]
        return deepcopy(dict(result=value,provenance=dict(record_id=record_id,
            active=record_id in op.active and root_active and source_active and all(s['active'] for s in packet_states),
            historical_access=not require_active,packet_states=packet_states)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,required=True)
    parser.add_argument('--range-kernel',type=Path,required=True)
    parser.add_argument('--change-kernel',type=Path,required=True)
    parser.add_argument('--checkpoint-version',type=int,choices=(1,2),default=1,
                        help='Contract for import-current only; frozen and resolve use stored versions')
    commands = parser.add_subparsers(dest='command',required=True)
    for name in ('build','import-frozen'):
        commands.add_parser(name).add_argument('--plan',type=Path,required=True)
    p = commands.add_parser('import-current')
    p.add_argument('--project-id',required=True); p.add_argument('--change-id',required=True)
    p.add_argument('--requirements',required=True); p.add_argument('--previous')
    p.add_argument('--proposed',type=Path,required=True); p.add_argument('--lock',action='append',default=[])
    p = commands.add_parser('resolve'); p.add_argument('--record',required=True); p.add_argument('--historical',action='store_true')
    args = parser.parse_args()
    if args.command in ('build','import-frozen'):
        fn = build_frozen if args.command == 'build' else import_frozen
        value = fn(args.root,limited_bytes(d_path(args.plan),MAX_REPORT_BYTES),args.range_kernel,args.change_kernel)
    elif args.command == 'import-current':
        value = import_current(args.root,args.project_id,args.change_id,args.requirements,args.previous,
            limited_bytes(d_path(args.proposed),MAX_REPORT_BYTES),args.lock,args.range_kernel,args.change_kernel,
            version=args.checkpoint_version)
    else:
        value = resolve_checkpoint(args.root,args.record,args.range_kernel,args.change_kernel,require_active=not args.historical)
    print(json.dumps(value,ensure_ascii=True,allow_nan=False))


if __name__ == '__main__': main()
