"""Archive and replay the explicit deletion-retaining JLCEDA library observer.

Uses the existing immutable store and v1 I/O guards. Does not reinterpret v1 records.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from jsonschema.exceptions import ValidationError

import evidence_base as eb
import kb
import library_page_store as common
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require

ROOT = common.ROOT
SCHEMA = ROOT / 'knowledge/schemas/jlceda-library-page-plan-v2.schema.json'
CLI = ROOT / 'adapters/jlceda/build/native-library-binding-v2-cli.js'
PROVIDER_FILES = ('native-library-binding-v2-cli.js', 'native-library-binding-v2.js',
                  'native-schematic-inventory-v2.js', 'native-static-archive-v3.js',
                  'native-static-archive-v2.js', 'native-records.js', 'probe.js')
PLAN_ROLE = 'jlceda-library-page-plan-v2'
EVIDENCE_ROLE = 'jlceda-library-page-evidence-v2'
LIMITS = [
    'Same fixed TypeScript implementation replay, not independent semantic verification.',
    'Deletion bytes are retained; no collaborative history replay or effective inheritance.',
    'No topology, physical pin mapping, package applicability or engineering approval.',
    'No official host, field import, simulation, manufacturing or EDA write.',
    'Input/output budgets do not provide OS resource isolation.',
]


def validate_plan(plan):
    try:
        eb.configuration_validator(SCHEMA).validate(plan)
    except ValidationError:
        raise ValueError('Library v2 plan schema rejected') from None
    require(type(plan['schema_version']) is int, 'Library v2 version must be integer')
    require(len(plan['page_uuid'].encode('utf-16-le')) // 2 <= 512 and
            not any(ord(c) < 32 or ord(c) == 127 for c in plan['page_uuid']),
            'Bounded exact page identity required')
    require(len(eb.encode(plan)) <= common.MAX_PLAN, 'Library v2 plan byte budget exceeded')


def implementation():
    require(CLI.is_file(), 'Build the fixed v2 TypeScript observer before replay')
    node = shutil.which('node')
    require(node is not None, 'Node runtime required for library v2 replay')
    node = Path(node).resolve()
    files = {name: CLI.parent / name for name in PROVIDER_FILES}
    files.update({'uppercase-v17': ROOT / 'knowledge/config/jlceda-native-uppercase-v17.json',
                  'plan-schema': SCHEMA, 'evidence-provider': Path(__file__),
                  'shared-store-guards': Path(common.__file__)})
    fingerprints = {name: kb.file_digest(path) for name, path in files.items()}
    fingerprints['node-executable'] = kb.file_digest(node)
    return node, fingerprints


def _rebuild(root, plan, require_active):
    validate_plan(plan)
    common.dependencies(root, [plan['source_record_id']], require_active)
    record, path = eb.load_record(root, plan['source_record_id'])
    require(record['kind'] == 'pipeline-run', 'Native source must be non-searchable pipeline-run evidence')
    source = limited_bytes(path, common.MAX_SOURCE)
    source.decode('utf-8')
    node, fingerprints = implementation()
    with tempfile.TemporaryDirectory(dir=common.temporary_root()) as temporary:
        folder = d_path(temporary)
        input_path = folder / 'source.epru'
        input_path.write_bytes(source)
        args = [str(node), str(CLI), '--input', str(input_path), '--page-uuid', plan['page_uuid'],
                '--all-components', 'true']
        result = subprocess.run(args, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, shell=False, timeout=45,
                                env={k: v for k, v in os.environ.items()
                                     if k.upper() not in {'NODE_OPTIONS', 'NODE_PATH'}},
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        require(result.returncode == 0, 'Fixed library v2 CLI failed; no archive created')
        require(not result.stderr.strip(), 'Unexpected library v2 CLI stderr')
        observation = common.parse_json(result.stdout, common.MAX_REPORT)
    require(type(observation) is dict and observation.get('kind') == 'jlceda-native-library-page' and
            type(observation.get('schema_version')) is int and observation['schema_version'] == 2 and
            observation.get('source_sha256') == record['sha256'] and
            observation.get('selection') == {'page_uuid': plan['page_uuid']} and
            observation.get('archive_profile') == 'jlceda-native-static-archive-v3' and
            type(observation.get('deleted_records')) is list,
            'Fixed library v2 output identity/profile mismatch')
    require(implementation()[1] == fingerprints, 'Library v2 implementation changed during replay')
    packet = dict(schema_version=2, kind='jlceda-library-page-evidence', plan=deepcopy(plan),
                  source={k: deepcopy(record.get(k)) for k in common.DESCRIPTOR_KEYS},
                  implementation=fingerprints, observation=observation,
                  assessment='candidate-unverified', replay='same-implementation-rebuild',
                  design_use='not-authorized', limitations=LIMITS.copy())
    require(len(eb.encode(packet)) <= common.MAX_PACKET, 'Library v2 packet byte budget exceeded')
    return packet


def archive(root, plan_path, *, observed_report=None):
    root, plan_path = d_path(root), d_path(plan_path)
    eb.require_write_scope(root)
    plan = common.parse_json(limited_bytes(plan_path, common.MAX_PLAN), common.MAX_PLAN)
    validate_plan(plan)
    observed = None if observed_report is None else common.parse_json(
        limited_bytes(d_path(observed_report), common.MAX_REPORT), common.MAX_REPORT)
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            packet = _rebuild(root, plan, True)
            if observed is not None:
                require(eb.encode(observed) == eb.encode(packet['observation']),
                        'Observed v2 report differs from complete source rebuild')
        with tempfile.TemporaryDirectory(dir=common.temporary_root()) as temporary:
            folder = d_path(temporary)
            plan_file, packet_file = folder / 'library-plan-v2.json', folder / 'library-page-v2.json'
            plan_file.write_bytes(eb.encode(plan)); packet_file.write_bytes(eb.encode(packet))
            license = packet['source']['license']
            completed = []
            try:
                plan_id = kb._add(root, plan_file, 'jlceda-library-plan-v2://' + eb.identity(plan) + '/' + plan['source_record_id'],
                                  kind='pipeline-run', derived_from=plan['source_record_id'], license=license,
                                  metadata={'role': PLAN_ROLE})
                completed.append(plan_id)
                packet_id = kb._add(root, packet_file, 'jlceda-library-page-v2://' + eb.identity(packet) + '/' + plan_id,
                                    kind='pipeline-run', derived_from=plan_id, license=license,
                                    metadata={'role': EVIDENCE_ROLE})
            except (OSError, ValueError) as exc:
                raise common.PartialArchiveError(completed) from exc
    return dict(ok=True, plan_record_id=plan_id, evidence_record_id=packet_id,
                source_record_id=plan['source_record_id'], counts=packet['observation']['counts'],
                assessment='candidate-unverified', design_use='not-authorized', indexes='rebuild-required')


def resolve(root, record_id, *, require_active=True):
    root = d_path(root)
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    with eb.verification_scope(root):
        by_id, active = common.dependencies(root, [record_id], require_active)
        record, path = eb.load_record(root, record_id)
        require(record['kind'] == 'pipeline-run' and record['status'] == 'unverified' and
                record.get('metadata') == {'role': EVIDENCE_ROLE}, 'Wrong library v2 evidence record role')
        packet = common.parse_json(limited_bytes(path, common.MAX_PACKET), common.MAX_PACKET)
        require(type(packet) is dict and type(packet.get('schema_version')) is int and
                packet.get('schema_version') == 2 and packet.get('kind') == 'jlceda-library-page-evidence',
                'Unsupported library v2 packet')
        plan_id = record.get('derived_from')
        require(plan_id is not None, 'Library v2 evidence missing plan parent')
        plan_record, plan_path = eb.load_record(root, plan_id)
        require(plan_record['kind'] == 'pipeline-run' and plan_record['status'] == 'unverified' and
                plan_record.get('metadata') == {'role': PLAN_ROLE}, 'Wrong library v2 plan record role')
        plan = common.parse_json(limited_bytes(plan_path, common.MAX_PLAN), common.MAX_PLAN)
        validate_plan(plan)
        require(plan_record.get('derived_from') == plan['source_record_id'], 'Library v2 plan source ancestry mismatch')
        require(record['license'] == plan_record['license'] == by_id[plan['source_record_id']]['license'],
                'Library v2 license propagation mismatch')
        require(packet.get('implementation') == implementation()[1],
                'Library v2 implementation fingerprint changed; matching tool version required')
        rebuilt = _rebuild(root, plan, require_active)
        require(eb.encode(packet) == eb.encode(rebuilt), 'Stored library v2 packet differs from complete source rebuild')
        return dict(packet=deepcopy(packet), provenance=dict(evidence_record_id=record_id, plan_record_id=plan_id,
                    source_record_id=plan['source_record_id'], active=record_id in active, historical_access=not require_active,
                    library_observer_version=2))


def query(root, record_id, component_id, *, require_active=True):
    require(type(component_id) is str and bool(component_id), 'Exact component identity required')
    result = resolve(root, record_id, require_active=require_active)
    selected = [b for b in result['packet']['observation']['bindings'] if b['selection']['component_id'] == component_id]
    require(len(selected) == 1, 'Exact selected component not found')
    return dict(provenance=result['provenance'], binding=selected[0], design_use='not-authorized')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    add = commands.add_parser('archive'); add.add_argument('--plan', type=Path, required=True)
    add.add_argument('--observed-report', type=Path)
    for name in ('resolve', 'query'):
        cmd = commands.add_parser(name); cmd.add_argument('--record', required=True)
        cmd.add_argument('--historical', action='store_true')
        if name == 'query': cmd.add_argument('--component-id', required=True)
    args = parser.parse_args()
    try:
        if args.command == 'archive':
            result = archive(args.root, args.plan, observed_report=args.observed_report)
        elif args.command == 'resolve':
            result = resolve(args.root, args.record, require_active=not args.historical)
        else:
            result = query(args.root, args.record, args.component_id, require_active=not args.historical)
    except (ValueError, OSError, KeyError, TypeError, RecursionError, subprocess.SubprocessError) as exc:
        result = dict(ok=False, error=type(exc).__name__, message=str(exc)[:512])
        if isinstance(exc, common.PartialArchiveError): result['completed_record_ids'] = list(exc.completed_record_ids)
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))
    return 1 if result.get('ok') is False else 0


if __name__ == '__main__': raise SystemExit(main())
