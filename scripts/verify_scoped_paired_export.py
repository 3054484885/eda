"""Cross-check one saved paired host observation; this does not authenticate the host."""

import argparse
import base64
import hashlib
import json
from pathlib import Path
import re

from audit_jlceda_archive_body import PAIRED_STATUS, _parse_json


def require(ok, label):
    if not ok:
        raise ValueError(label)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def read(path, limit):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f'missing or linked evidence file: {path.name}')
    with path.open('rb') as handle:
        raw = handle.read(limit + 1)
    require(0 < len(raw) <= limit, f'invalid byte length: {path.name}')
    return raw


def text(value):
    return type(value) is str and bool(value.strip())


def digest(value):
    return type(value) is str and re.fullmatch(r'[a-f0-9]{64}', value) is not None


def is_int(value, minimum=0):
    return type(value) is int and value >= minimum


def equal(a, b):
    # Preserve JSON type distinctions (e.g. false must not compare equal to 0).
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def inventory(entries):
    require(type(entries) is list and entries, 'inventory missing or empty')
    paths = {}
    seen = set()
    for entry in entries:
        path = entry['path']
        require(text(path) and '\\' not in path and ':' not in path and
                all(part not in ('', '.', '..') for part in path.split('/')) and
                path.casefold() not in seen and is_int(entry['bytes']) and digest(entry['sha256']),
                'malformed or duplicate inventory entry')
        seen.add(path.casefold())
        paths[path] = (entry['bytes'], entry['sha256'])
    return paths


def check_artifact(root, name, report, raw_report, receipt, prefix, limit):
    raw = read(root / name, limit)
    d = sha(raw)
    require(type(report['size']) is int and report['size'] == len(raw) and report['sha256'] == d and
            type(receipt[f'{prefix}_bytes']) is int and receipt[f'{prefix}_bytes'] == len(raw) and
            receipt[f'{prefix}_sha256'] == d and raw_report['sha256'] is None and
            report['base64'] == base64.b64encode(raw).decode('ascii'), f'artifact mismatch: {name}')
    # The main process adds digest fields to the parsed renderer payload.
    raw_report['sha256'] = d
    return raw


def verify(root, *, expected_run_id, expected_engine_sha256):
    """Use caller-pinned run and engine identity, with saved launch and probe sidecars."""
    def report(filename, limit=1024 * 1024):
        return _parse_json(read(root / filename, limit).decode('utf-8'))

    require(not (root / 'supervisor-failure.json').exists(), 'failure receipt present')
    launch = report('launch.json')
    life = report('lifecycle-observation.json')
    pre = report('pre-launch-source-inventory.json')
    post = report('external-source-comparison.json')
    receipt = report('supervisor-result.json')
    build = report('build-identity.json')
    probe = report('probe-result.json', 16 * 1024 * 1024)
    require(text(expected_run_id) and all(row['supervisor_run_id'] == expected_run_id for row in
            (launch, life, pre, post, receipt, probe)), 'supervisor run identity mismatch')
    pid = launch['pid']
    require(is_int(pid, 1) and all(type(row['pid']) is int and row['pid'] == pid for row in
            (life, post, receipt, probe)), 'process identity mismatch')
    require(life['exited'] is True and type(life['exit_code']) is int and life['exit_code'] == 0 and
            life['possible_residual_pids'] == [] and life['census_error'] is None and
            type(receipt['process_exit_code']) is int and receipt['process_exit_code'] == 0,
            'process exit or census not confirmed')
    require(digest(expected_engine_sha256) and all(row['engine_sha256'] == expected_engine_sha256
            for row in (build, probe, receipt)), 'engine identity mismatch')
    require(receipt['status'] == PAIRED_STATUS and receipt['project_bytes_unchanged'] is True and
            receipt['engineering_verified'] is False and receipt['atomic_snapshot'] is False and
            receipt['revision_authority'] == receipt['enet_page_scope'] == 'unknown' and
            receipt['archive_scope'] == 'project-export' and
            receipt['enet_byte_encoding'] == 'utf-8-of-host-returned-string', 'invalid receipt authority or status')
    require(probe['mode'] == 'project-export' and probe['status'] == 'probe-operations-returned' and
            probe['host_started'] is True and probe['design_write'] == 'not-run' and
            probe['project_bytes_unchanged'] is True, 'probe did not finish a read-only run')
    require(all(post[k] == 'equal' and post[f'{k}_error'] is None for k in ('original', 'copy')),
            'post-exit source or copy changed')
    scoped = probe['scoped_page_preflight']
    observed = inventory(pre['original'])
    require(all(inventory(entries) == observed for entries in (
        pre['copy'], post['original_inventory'], post['copy_inventory'], scoped['inventory'],
        probe['project_files']['before'], probe['project_files']['after'])), 'source inventories disagree')
    pinned = launch['inventory_sha256']
    require(digest(pinned) and pinned == scoped['inventory_sha256'] == receipt['inventory_sha256'] and
            scoped['kind'] == 'isolated-scoped-page-preflight', 'inventory binding mismatch')
    selected = scoped['selected']
    project, board, page = (launch[key] for key in ('project_uuid', 'board_uuid', 'page_uuid'))
    require(digest(project) and text(board) and text(page) and text(selected['schematic_uuid']) and
            (project, board, page, selected['schematic_uuid']) == tuple(receipt[key] for key in
            ('project_uuid', 'board_uuid', 'page_uuid', 'schematic_uuid')) and
            (board, page) == (selected['board_uuid'], selected['page_uuid']) and
            observed[selected['path']][1] == selected['sha256'] == receipt['source_page_file_sha256'],
            'project, board or page binding mismatch')
    request_bytes = read(root / 'archive-request.json', 8192)
    request = _parse_json(request_bytes.decode('utf-8'))
    captured_page = 'capturePageSource' in request
    expected_request = {'schema_version': 1, 'kind': 'owned-project-export-request',
                        'archiveOnly': True, 'captureEnet': True, 'maxBytes': 786432,
                        'page': {'project_uuid': project, 'page_uuid': page}}
    if captured_page:
        expected_request['capturePageSource'] = True
    require(sha(request_bytes) == launch['archive_request_sha256'] and equal(request, expected_request),
            'request or request digest mismatch')
    host = probe['host_observation']
    editor = host['editor']
    require(host['active_before'] is True and host['reused'] is False and
            host['active_after_dispose'] is False and editor['window_destroyed'] is True and
            text(probe['owned_host_session_id']) and probe['owned_host_session_id'] == receipt['owned_host_session_id'],
            'host session, disposal or reuse mismatch')
    renderer = editor['renderer_id']
    hand = editor['handshake']
    ack, frame, payload = hand['ack'], hand['frame'], hand['payload']
    require(is_int(renderer, 1) and type(receipt['renderer_id']) is int and receipt['renderer_id'] == renderer and
            text(editor['session_id']) and editor['session_id'] == frame['sessionId'] == receipt['session_id'] and
            text(frame['invocationId']) and frame['invocationId'] == ack['invocationId'] == receipt['invocation_id'] and
            ack['accepted'] is True and ack['ok'] is True and frame['reply']['ok'] is True and
            hand['scope'] == 'read-only-handshake' and hand['design_write'] == 'not-run',
            'renderer, session or invocation mismatch')
    raw_payload = _parse_json(frame['reply']['json'])
    export = payload['project_export']
    raw_export = raw_payload['project_export']
    tab = receipt['enet_context_tab_id']
    require(text(tab) and payload['project']['uuid'] == project and payload['board_uuid'] == board and
            payload['board_identity'] in ('host-board-uuid', 'manifest-bound-host-board-uuid-unavailable') and
            payload['scope'] == 'archive-context-only' and payload['netlist_scope'] == 'not-run' and
            not any(key in payload for key in ('samples', 'netlist')) and
            payload['design_write'] == 'not-run' and payload['engineering_verified'] is False and
            export['status'] == 'project-archive-exported-unverified' and
            export['engineering_verified'] is False and export['design_write'] == 'not-run' and
            equal(export['request'], request), 'invalid export or active context')
    for context in (payload['after'], export['before'], export['after']):
        require(context['uuid'] == page and context['parentProjectUuid'] == project and
                context['tabId'] == tab and type(context['documentType']) is int and context['documentType'] == 1,
                'active tab or document changed')
    net = export['enet']
    require(net['project_uuid'] == project and net['context_page_uuid'] == page and net['context_tab_id'] == tab and
            net['page_scope'] == net['revision_authority'] == 'unknown', 'ENET scope or context mismatch')
    check_artifact(root, 'project-archive.epro2', export['file'], raw_export['file'], receipt, 'archive', 786432)
    raw_net = check_artifact(root, 'project-netlist.enet', net, raw_export['enet'], receipt, 'enet', 1048576)
    parsed = _parse_json(raw_net.decode('utf-8'))
    require(parsed['projectId'] == project and type(parsed['components']) is dict and
            type(net['component_count']) is int and type(receipt['enet_component_count']) is int and
            len(parsed['components']) == net['component_count'] == receipt['enet_component_count'],
            'ENET envelope mismatch')
    if captured_page:
        check_artifact(root, 'active-page-source.txt', export['page_source'], raw_export['page_source'],
                       receipt, 'page_source', 524288).decode('utf-8')
    else:
        require('page_source' not in export and not (root / 'active-page-source.txt').exists() and
                all(key not in receipt for key in ('page_source_bytes', 'page_source_sha256')), 'unexpected page source')
    require(equal(raw_payload, payload), 'normalized payload differs from raw renderer frame')
    return {'status': 'saved-paired-observation-consistent', 'supervisor_run_id': expected_run_id,
            'artifact_count': 3 if captured_page else 2, 'source_file_count': len(observed),
            'revision_authority': 'unknown', 'enet_page_scope': 'unknown', 'atomic_snapshot': False,
            'engineering_verified': False, 'producer_authenticated': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run_directory', type=Path)
    parser.add_argument('--expected-run-id', required=True)
    parser.add_argument('--expected-engine-sha256', required=True)
    args = parser.parse_args()
    try:
        result = verify(args.run_directory, expected_run_id=args.expected_run_id,
                        expected_engine_sha256=args.expected_engine_sha256)
    except (ValueError, OSError, KeyError, TypeError, RecursionError) as exc:
        print(json.dumps({'status': 'not-accepted', 'reason': str(exc)}, ensure_ascii=True))
        return 1
    print(json.dumps(result))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
