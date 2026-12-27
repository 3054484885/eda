"""Archive the reviewed RA6E2 blocked replay and its reference as two exact JSON lines."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import tempfile

import evidence_base as eb
import kb
from enet_module_store import d_path, limited_bytes, resolve_candidate
from verify_jlceda_probe import require, strict_loads

# One reviewed capture only. No caller-supplied digest can register another capture.
READBACK = 'd0c32d281e28bac3edea3e0e0b093fe2d93bd0379335136b1b7d9a1baaeef138'
CANDIDATE = '10e849f0c1d4af722a7f50966b0840a9a0368babe333f6f5e0c525b4e3864d9f'
REPLAY = 'da9f41dba12905384ae7808632b508d46a7d112250acdf6e8436533031da7b08'
REFERENCE = 'ccf66b0ae0411a7b4dc9e82a9522f49f3567b2f5ef0f1315d9fb379d6b83f41a'
META = dict(role='blocked-module-replay-v1', replay_sha256=REPLAY, reference_sha256=REFERENCE,
            converter='adapters/jlceda/bench/replay-source-closure.mjs',
            replay_commit='a15e194a91af648b31324a7dade07be528d731a3',
            reference_commit='79a307e0dfcf388150c12c0f9ce93cffdcf146b3')
URI = 'blocked-module-replay://' + READBACK + '/' + REPLAY + '/' + REFERENCE
FILE = 'blocked-module-replay.jsonl'
LIMIT = 1024 * 1024


def digest(data):
    return hashlib.sha256(data).hexdigest()


def _lines(replay, reference):
    require(type(reference) is bytes and len(reference) <= LIMIT and reference.endswith(b'\n')
            and digest(reference[:-1]) == REFERENCE and digest(replay) == REPLAY, 'Unregistered input')
    data = strict_loads(replay.decode('utf8'))
    ref = strict_loads(reference.decode('utf8'))
    require(data.pop('record_sha256') == eb.identity(data), 'Invalid replay body')
    r = data['result']
    require(r['state'] == r['status'] == 'blocked' and r['candidate'] is None and r['blockers']
            and r['engineering_verified'] is False and r['source_project']['revision'] is None
            and r['scope']['electrical_state'] == 'emitted-only' and ref['engineering_verified'] is False,
            'Unexpected promotion')
    return data, ref


def _validate(root, data, ref):
    parent, path = eb.load_record(root, READBACK)
    inputs, r, pair = data['inputs'], data['result'], data['unit_pair']
    require(parent['kind'] == 'pipeline-run' and parent['derived_from'] == CANDIDATE
            and parent['sha256'] == inputs['readback_sha256'], 'Wrong readback')
    old = strict_loads(limited_bytes(path, 2 * LIMIT).decode('utf8'))
    resolved = resolve_candidate(root, CANDIDATE)
    # Reproduce the original Windows CLI serialization, including CRLF.
    require(digest((json.dumps(resolved) + '\r\n').encode()) == inputs['resolution_sha256'],
            'Different candidate resolution')
    active = {a['record_id'] for a in eb.active_records(eb.verified_records(root))}
    require(READBACK in active and parent['license'] == resolved['provenance']['license'], 'Inactive readback')
    artifact, provenance, selected = old['artifact'], old['provenance'], r['selection']
    candidate = resolved['candidate']
    require(old['engineering_gate'] == 'blocked' and old['engineering_verified'] is False
            and eb.identity(old['projection']) == inputs['projection_sha256']
            and provenance['saved_inventory_sha256'] == inputs['inventory_sha256'] == r['source_project']['root_sha256']
            and provenance['selected_primitive_ids'] == selected['primitive_ids']
            and candidate['selection']['component_ids'] == selected['logical_ids']
            and artifact['project_uuid'] == r['source_project']['project_uuid']
            and artifact['page_uuid'] == selected['selected_page_uuid'] == ref['page_id']
            and artifact['board_uuid'] == selected['selected_board_uuid']
            and artifact['enet_sha256'] == candidate['source_sha256'] == r['topology']['enet_sha256'],
            'Source selection mismatch')
    require(pair['paired']['project_uuid'] == ref['project_id']
            and pair['schematic_enet']['sha256'] == ref['schematic_enet_sha256']
            and pair['pcb_enet']['sha256'] == ref['pcb_enet_sha256'], 'Different capture')
    expected = sorted((n['name'], e['component_id'], e['pin_id'], e['source_pointer'], key == 'selected_pins')
                      for n in candidate['nets'] for key in ('selected_pins', 'external_pins') for e in n[key])
    observed = sorted((n['raw_name'], e['component_id'], e['pin_id'], e['source_pointer'], e['membership'] == 'selected')
                      for n in r['observation']['nets'] for e in n['endpoints'])
    linked = sorted((e['raw_name'], e['component_id'], e['pin_id'], e['schematic'], e['membership'] == 'selected')
                    for e in pair['links'])
    require(expected == observed == linked, 'Endpoint mismatch')
    return parent['license'], active


def _summary(record_id, data, ref):
    return dict(schema_version=1, kind=META['role'], record_id=record_id, readback_record_id=READBACK,
                candidate_record_id=CANDIDATE, replay_sha256=REPLAY, reference_sha256=REFERENCE,
                state='blocked', scope='emitted-only', candidate=None, engineering_verified=False,
                blockers=len(data['result']['blockers']), units=len(ref['units']),
                pins=sum(len(u['pins']) for u in ref['units']), endpoints=len(data['unit_pair']['links']),
                revision_authority='unknown', physical_mapping='unverified', producer_authenticated=False)


def freeze(root, replay_path, reference_bytes):
    root = d_path(root)
    eb.require_write_scope(root)
    replay = limited_bytes(d_path(replay_path), LIMIT)
    data, ref = _lines(replay, reference_bytes)
    with tempfile.TemporaryDirectory(dir=d_path(tempfile.gettempdir())) as temp, kb.store_lock(root):
        with eb.verification_scope(root, _locked=True):
            prior = [r for r in eb.verified_records(root) if r['source_uri'] == URI]
            if prior:
                require(len(prior) == 1, 'Conflicting record')
                return resolve(root, prior[0]['record_id'])[0]
            license_name, _ = _validate(root, data, ref)
        path = Path(temp) / FILE
        path.write_bytes(replay + reference_bytes)
        rid = kb._add(root, path, URI, kind='pipeline-run', derived_from=READBACK,
                      license=license_name, metadata=META)
        return _summary(rid, data, ref)


def resolve(root, record_id):
    root = d_path(root)
    with eb.verification_scope(root):
        record, path = eb.load_record(root, record_id)
        require(record.get('metadata') == META and record['kind'] == 'pipeline-run'
                and record['derived_from'] == READBACK and record['status'] == 'unverified'
                and record['filename'] == FILE and record['source_uri'] == URI and not record['supersedes'],
                'Wrong replay record')
        replay, sep, reference = limited_bytes(path, 2 * LIMIT).partition(b'\n')
        replay += sep
        data, ref = _lines(replay, reference)
        license_name, active = _validate(root, data, ref)
        require(record_id in active and license_name == record['license'], 'Inactive record or wrong license')
        return _summary(record_id, data, ref), replay, reference


class PrivateParser(argparse.ArgumentParser):
    def error(self, message):
        # argparse normally echoes unknown arguments, including paths and pasted data.
        self.exit(1, '{"state":"rejected","engineering_verified":false}\n')


def main():
    parser = PrivateParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--root', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    add = commands.add_parser('freeze', allow_abbrev=False)
    add.add_argument('--replay', type=Path, required=True)
    read = commands.add_parser('resolve', allow_abbrev=False)
    read.add_argument('--record', required=True)
    read.add_argument('--emit', choices=['reference', 'replay'], help='Write one private line to stdout')
    args = parser.parse_args()
    try:
        if args.command == 'freeze':
            result = freeze(args.root, args.replay, sys.stdin.buffer.read(LIMIT + 1))
        else:
            result, replay, reference = resolve(args.root, args.record)
            if args.emit:
                sys.stdout.buffer.write(reference if args.emit == 'reference' else replay)
                return 0
        print(json.dumps(result))
        return 0
    except Exception:
        print('{"state":"rejected","engineering_verified":false}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
