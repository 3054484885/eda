"""Archive/replay page-wide JLCEDA declarations in the existing immutable store.

Python owns evidence; a fixed local TypeScript CLI recomputes observations.
This is same-implementation replay, not independent semantic verification.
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
from enet_module_store import d_path, limited_bytes
from verify_jlceda_probe import require, strict_loads

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / 'knowledge/schemas/jlceda-library-page-plan-v1.schema.json'
CLI = ROOT / 'adapters/jlceda/build/native-library-binding-cli.js'
PROVIDER_FILES = ('native-library-binding-cli.js', 'native-library-binding.js',
                  'native-scalar-attributes.js', 'native-schematic-inventory-v2.js',
                  'native-static-archive-v2.js', 'native-records.js', 'probe.js')
MAX_SOURCE = 4 * 1024 * 1024
MAX_REPORT = 64 * 1024 * 1024
MAX_PACKET = MAX_REPORT + 1024 * 1024
MAX_PLAN = 64 * 1024
DESCRIPTOR_KEYS = ('record_id', 'sha256', 'byte_length', 'source_uri', 'license', 'status', 'kind', 'derived_from')
LIMITS = ['Same TypeScript implementation replay; not independent semantic verification',
          'No module boundary, network topology, physical mapping or BOM/PCB authorization',
          'No official host, engineering, independent accuracy or manufacturing acceptance',
          'Scalar context remains an explicit unestablished assumption',
          'Budgets are not OS process memory or filesystem isolation']


class PartialArchiveError(OSError):
    def __init__(self, completed_record_ids):
        super().__init__('Library archive incomplete; completed parent records retained')
        self.completed_record_ids = tuple(completed_record_ids)


def parse_json(raw, budget):
    require(type(raw) is bytes and len(raw) <= budget, 'Library JSON byte budget exceeded')
    text = raw.decode('utf-8')
    depth, quoted, escaped = 0, False, False
    for char in text:
        if quoted:
            if escaped:
                escaped = False
            elif char == '\\':
                escaped = True
            elif char == '"':
                quoted = False
        elif char == '"':
            quoted = True
        elif char in '[{':
            depth += 1
            require(depth <= 96, 'Library JSON depth budget exceeded')
        elif char in ']}':
            depth -= 1
    result = strict_loads(text)
    eb.encode(result)  # Also rejects escaped lone surrogates/non-finite values.
    return result


def validate_plan(plan):
    try:
        eb.configuration_validator(SCHEMA).validate(plan)
    except ValidationError:
        raise ValueError('Library page plan schema rejected') from None
    require(type(plan['schema_version']) is int, 'Library plan version must be integer')
    require(len(plan['page_uuid'].encode('utf-16-le')) // 2 <= 512 and
            not any(ord(c) < 32 or ord(c) == 127 for c in plan['page_uuid']),
            'Bounded exact page identity required')
    require(len(eb.encode(plan)) <= MAX_PLAN, 'Library plan byte budget exceeded')


def implementation():
    require(CLI.is_file(), 'Build the fixed TypeScript adapter before library replay')
    node = shutil.which('node')
    require(node is not None, 'Node runtime is required for fixed adapter replay')
    node = Path(node).resolve()
    files = {name: CLI.parent / name for name in PROVIDER_FILES}
    files.update({'uppercase-v17': ROOT / 'knowledge/config/jlceda-native-uppercase-v17.json',
                  'plan-schema': SCHEMA, 'evidence-provider': Path(__file__)})
    # Local executable is trusted configuration, never supplied by source or plan.
    fingerprints = {name: kb.file_digest(path) for name, path in files.items()}
    fingerprints['node-executable'] = kb.file_digest(node)
    return node, fingerprints


def dependencies(root, direct, require_active):
    records = eb.verified_records(root)
    by_id = {r['record_id']: r for r in records}
    active = {r['record_id'] for r in eb.active_records(records)}
    excluded = kb.evaluation_record_ids(records)
    found, visiting = set(), set()

    def visit(rid):
        kb.checked_id(rid)
        require(rid not in visiting, 'Library dependency cycle')
        if rid in found:
            return
        require(rid in by_id and rid not in excluded, 'Missing or evaluation-excluded library dependency')
        require(not require_active or rid in active, 'Inactive/superseded library dependency')
        require(len(found) + len(visiting) < 512, 'Library dependency budget exceeded')
        visiting.add(rid)
        record = by_id[rid]
        if record.get('derived_from') is not None:
            visit(record['derived_from'])
        extra = record.get('metadata', {}).get('dependency_record_ids', [])
        require(type(extra) is list and len(extra) <= 512, 'Invalid library dependency list')
        for parent in extra:
            visit(parent)
        visiting.remove(rid)
        found.add(rid)

    for rid in direct:
        visit(rid)
    return by_id, active


def temporary_root():
    paths = []
    for variable in ('TEMP', 'TMP', 'TMPDIR'):
        require(os.environ.get(variable), 'Load scripts/project-env.ps1 before library replay')
        path = d_path(os.environ[variable])
        require(path.is_dir(), 'Existing D-drive temporary directory required')
        paths.append(path)
    # gettempdir() can write probes to fallback drives before returning a path.
    # Always pass an explicit validated directory; never initialize that cache.
    if tempfile.tempdir is not None:
        d_path(tempfile.tempdir)
    return paths[0]


def _rebuild(root, plan, require_active):
    validate_plan(plan)
    dependencies(root, [plan['source_record_id']], require_active)
    record, path = eb.load_record(root, plan['source_record_id'])
    require(record['kind'] == 'pipeline-run', 'Native source must be non-searchable pipeline-run evidence')
    source = limited_bytes(path, MAX_SOURCE)
    source.decode('utf-8')
    node, fingerprints = implementation()
    # Do not let an unconfigured third-party runtime fall back to C: temp paths.
    with tempfile.TemporaryDirectory(dir=temporary_root()) as temporary:
        folder = d_path(temporary)
        input_path = folder / 'source.epru'
        input_path.write_bytes(source)
        args = [str(node), str(CLI), '--input', str(input_path), '--page-uuid', plan['page_uuid'], '--all-components', 'true']
        if plan['scalar_context'] is not None:
            args.extend(['--scalar-context', plan['scalar_context']])
        result = subprocess.run(args, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, shell=False, timeout=45,
                                env={k: v for k, v in os.environ.items()
                                     if k.upper() not in {'NODE_OPTIONS', 'NODE_PATH'}},
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        require(result.returncode == 0, 'Fixed library observation CLI failed; no archive created')
        observation = parse_json(result.stdout, MAX_REPORT)
        require(not result.stderr.strip(), 'Unexpected library CLI stderr; observation not archived')
    # The producer enforces all binding semantics; compare complete results on replay.
    require(type(observation) is dict and observation.get('kind') == 'jlceda-native-library-page' and
            type(observation.get('schema_version')) is int and observation['schema_version'] == 1 and
            observation.get('source_sha256') == record['sha256'] and
            observation.get('selection') == {'page_uuid': plan['page_uuid']}, 'Fixed library output identity mismatch')
    require(implementation()[1] == fingerprints, 'Library implementation changed during replay')
    packet = dict(schema_version=1, kind='jlceda-library-page-evidence', plan=deepcopy(plan),
                  source={k: deepcopy(record.get(k)) for k in DESCRIPTOR_KEYS}, implementation=fingerprints,
                  observation=observation, assessment='candidate-unverified',
                  replay='same-implementation-rebuild', design_use='not-authorized', limitations=LIMITS.copy())
    require(len(eb.encode(packet)) <= MAX_PACKET, 'Library packet byte budget exceeded')
    return packet


def archive(root, plan_path, *, observed_report=None):
    root, plan_path = d_path(root), d_path(plan_path)
    eb.require_write_scope(root)
    plan = parse_json(limited_bytes(plan_path, MAX_PLAN), MAX_PLAN)
    validate_plan(plan)
    observed = None if observed_report is None else parse_json(limited_bytes(d_path(observed_report), MAX_REPORT), MAX_REPORT)
    with kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            packet = _rebuild(root, plan, True)
            if observed is not None:
                require(eb.encode(observed) == eb.encode(packet['observation']), 'Observed library report differs from full source rebuild')
        # No authority write occurs inside the verification read scope.
        with tempfile.TemporaryDirectory(dir=temporary_root()) as temporary:
            folder = d_path(temporary)
            plan_file, packet_file = folder / 'library-plan.json', folder / 'library-page.json'
            plan_file.write_bytes(eb.encode(plan))
            packet_file.write_bytes(eb.encode(packet))
            license = packet['source']['license']
            completed = []
            try:
                plan_id = kb._add(root, plan_file, 'jlceda-library-plan://' + eb.identity(plan) + '/' + plan['source_record_id'],
                                  kind='pipeline-run', derived_from=plan['source_record_id'], license=license,
                                  metadata={'role': 'jlceda-library-page-plan-v1'})
                completed.append(plan_id)
                packet_id = kb._add(root, packet_file, 'jlceda-library-page://' + eb.identity(packet) + '/' + plan_id,
                                    kind='pipeline-run', derived_from=plan_id, license=license,
                                    metadata={'role': 'jlceda-library-page-evidence-v1'})
            except (OSError, ValueError) as exc:
                raise PartialArchiveError(completed) from exc
    return dict(ok=True, plan_record_id=plan_id, evidence_record_id=packet_id,
                source_record_id=plan['source_record_id'], counts=packet['observation']['counts'],
                assessment='candidate-unverified', design_use='not-authorized', indexes='rebuild-required')


def resolve(root, record_id, *, require_active=True):
    root = d_path(root)
    require(type(require_active) is bool, 'Active/history policy must be boolean')
    with eb.verification_scope(root):
        by_id, active = dependencies(root, [record_id], require_active)
        record, path = eb.load_record(root, record_id)
        require(record['kind'] == 'pipeline-run' and record['status'] == 'unverified' and record.get('metadata') == {'role': 'jlceda-library-page-evidence-v1'},
                'Wrong library evidence record role')
        packet = parse_json(limited_bytes(path, MAX_PACKET), MAX_PACKET)
        require(type(packet) is dict and type(packet.get('schema_version')) is int and
                packet.get('schema_version') == 1 and packet.get('kind') == 'jlceda-library-page-evidence', 'Unsupported library packet')
        plan_id = record.get('derived_from')
        require(plan_id is not None, 'Library evidence missing plan parent')
        plan_record, plan_path = eb.load_record(root, plan_id)
        require(plan_record['kind'] == 'pipeline-run' and plan_record['status'] == 'unverified' and plan_record.get('metadata') == {'role': 'jlceda-library-page-plan-v1'},
                'Wrong library plan record role')
        plan = parse_json(limited_bytes(plan_path, MAX_PLAN), MAX_PLAN)
        validate_plan(plan)
        require(plan_record.get('derived_from') == plan['source_record_id'], 'Library plan source ancestry mismatch')
        require(record['license'] == plan_record['license'] == by_id[plan['source_record_id']]['license'], 'Library license propagation mismatch')
        require(packet.get('implementation') == implementation()[1], 'Library implementation fingerprint changed; matching tool version required')
        rebuilt = _rebuild(root, plan, require_active)
        require(eb.encode(packet) == eb.encode(rebuilt), 'Stored library packet differs from complete source rebuild')
        return dict(packet=deepcopy(packet), provenance=dict(evidence_record_id=record_id, plan_record_id=plan_id,
                    source_record_id=plan['source_record_id'], active=record_id in active, historical_access=not require_active))


def query(root, record_id, component_id, *, require_active=True):
    require(type(component_id) is str and bool(component_id), 'Exact component identity required')
    result = resolve(root, record_id, require_active=require_active)
    selected = [binding for binding in result['packet']['observation']['bindings'] if binding['selection']['component_id'] == component_id]
    require(len(selected) == 1, 'Exact selected component not found')
    return dict(provenance=result['provenance'], binding=selected[0], design_use='not-authorized')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    add = commands.add_parser('archive')
    add.add_argument('--plan', type=Path, required=True)
    add.add_argument('--observed-report', type=Path)
    for name in ('resolve', 'query'):
        cmd = commands.add_parser(name)
        cmd.add_argument('--record', required=True)
        cmd.add_argument('--historical', action='store_true')
        if name == 'query':
            cmd.add_argument('--component-id', required=True)
    args = parser.parse_args()
    try:
        if args.command == 'archive':
            result = archive(args.root, args.plan, observed_report=args.observed_report)
        elif args.command == 'resolve':
            result = resolve(args.root, args.record, require_active=not args.historical)
        else:
            result = query(args.root, args.record, args.component_id, require_active=not args.historical)
    except (ValueError, OSError, KeyError, TypeError, RecursionError, subprocess.SubprocessError) as exc:
        result = {'ok': False, 'error': type(exc).__name__, 'message': str(exc)[:512]}
        if isinstance(exc, PartialArchiveError):
            result['completed_record_ids'] = list(exc.completed_record_ids)
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))
    raise SystemExit(1 if result.get('ok') is False else 0)


if __name__ == '__main__':
    main()
