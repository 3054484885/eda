"""Compare explicitly matched native document bodies without asserting revision authority."""
import argparse
from collections import Counter, defaultdict
from functools import cached_property
import hashlib
from io import BytesIO
import json
from pathlib import Path
import zipfile
import subprocess

KINDS = {'.esch2': {'SCH_PAGE', 'SIMULATION'}, '.ecfg': {'SCH', 'SIMULATION_SCH'},
         '.epcb2': {'PCB'}, '.epan2': {'PANEL'}}
LIMIT = 8 * 1024 * 1024
TOMBSTONE = object()


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON key')
        result[key] = value
    return result


def _invalid_constant(_):
    raise ValueError('nonfinite JSON constant')


def _parse_json(text):
    return json.loads(text, object_pairs_hook=_object, parse_constant=_invalid_constant)


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _documents(data, *, locations=None, parse_float=float, cached_body_rows=()):
    if not data or len(data) > LIMIT:
        raise ValueError('native input missing or exceeds byte budget')
    if locations is not None and not isinstance(locations, dict):
        raise ValueError('native row location sink must be a dictionary')
    # Reuse the strict decoder within this scan. Each shell and payload is
    # still a complete, independently validated JSON value.
    decode = json.JSONDecoder(object_pairs_hook=_object, parse_constant=_invalid_constant,
                              parse_float=parse_float).decode

    def parse(text):
        if text.startswith('\ufeff'):
            raise json.JSONDecodeError('Unexpected UTF-8 BOM', text, 0)
        return decode(text)

    documents = defaultdict(list)
    active = None
    offset = 0
    lines = data.split(b'\n')
    if not lines[-1]:
        lines.pop()
    for index, line in enumerate(lines):
        line_offset = offset
        offset += len(line) + 1
        clean = line.removesuffix(b'\r').removeprefix(b'\xef\xbb\xbf')
        if not clean.strip():
            continue
        if cached_body_rows and locations is None and line in cached_body_rows:
            # Exact, previously validated ordinary row. Position and document
            # membership belong to this input. The caller owns its payload.
            if not clean.endswith(b'|') and index != len(lines) - 1:
                raise ValueError('missing native row terminator')
            if active is None:
                raise ValueError('native row preceding document header')
            active.append((line, None, None))
            continue
        left, sep, right = clean.decode('utf-8').partition('||')
        if not sep:
            raise ValueError('missing native row separator')
        shell = parse(left)
        has_trailer = right.endswith('|')
        if not has_trailer and index != len(lines) - 1:
            raise ValueError('missing native row terminator')
        payload_text = right[:-1] if has_trailer else right
        payload = parse(payload_text) if payload_text else TOMBSTONE
        if not isinstance(shell, dict) or not isinstance(shell.get('type'), str):
            raise ValueError('invalid native row shell')
        if shell['type'] == 'DOCHEAD':
            if not isinstance(payload, dict) or any(not isinstance(payload.get(k), str) or not payload[k] for k in ('docType', 'uuid')):
                raise ValueError('document identity missing')
            active = []
            documents[(payload['docType'], payload['uuid'])].append(active)
        if active is None:
            raise ValueError('native row preceding document header')
        record = (line, shell, payload)
        active.append(record)
        if locations is not None:
            locations[id(record)] = {'line_number': index + 1, 'byte_offset': line_offset,
                                     'record_index': len(active) - 1,
                                     'document_occurrence': len(documents[(active[0][2]['docType'], active[0][2]['uuid'])]) - 1}
    return documents


_canonical = json.JSONEncoder(sort_keys=True, ensure_ascii=True, allow_nan=False).encode


class _Body:
    def __init__(self, rows):
        self.rows = rows

    @cached_property
    def payloads(self):
        return _payload_rows(self.rows)

    @cached_property
    def shells(self):
        if 'payloads' not in self.__dict__:
            # A shell-first comparison validates each shell before its payload.
            pairs, payloads = [], []
            for _, shell, payload in self.rows[1:]:
                shell_text = _canonical(shell)
                payload_text = '' if payload is TOMBSTONE else _canonical(payload)
                pairs.append((shell_text, payload_text))
                payloads.append((shell['type'], payload_text))
            self.payloads = payloads
            return pairs
        return [(_canonical(shell), payload)
                for (_, shell, _), (_, payload) in zip(self.rows[1:], self.payloads)]

    @cached_property
    def counts(self):
        return Counter(self.payloads)


def _payload_rows(rows):
    return [(shell['type'], '' if payload is TOMBSTONE else _canonical(payload))
            for _, shell, payload in rows[1:]]


def _axis_evidence(before, after):
    keyed = [defaultdict(list), defaultdict(list)]
    for output, rows in zip(keyed, (before, after)):
        for _, shell, payload in rows[1:]:
            if 'id' in shell:
                output[(shell['type'], json.dumps(shell['id'], sort_keys=True, allow_nan=False))].append(payload)
    result = Counter()
    for key in keyed[0].keys() & keyed[1].keys():
        left, right = keyed[0][key], keyed[1][key]
        if len(left) != 1 or len(right) != 1 or not isinstance(left[0], dict) or not isinstance(right[0], dict):
            continue
        result['unique_body_id_pairs'] += 1
        for field in ('y', 'startY', 'endY', 'dotY1', 'dotY2'):
            a, b = left[0].get(field), right[0].get(field)
            if type(a) in (int, float) and type(b) in (int, float) and a != b:
                result['sign_flip' if a == -b else 'other_numeric_delta'] += 1
    return {key: result[key] for key in ('unique_body_id_pairs', 'sign_flip', 'other_numeric_delta')}


def _diff_counts(delta):
    kinds = Counter()
    for (kind, _), count in delta.items():
        kinds[kind] += count
    return dict(sorted(kinds.items()))


def _archive_member(archive):
    if archive.stat().st_size > LIMIT:
        raise ValueError('archive exceeds byte budget')
    archive_bytes = archive.read_bytes()
    with zipfile.ZipFile(BytesIO(archive_bytes)) as z:
        return archive_bytes, _read_epru(z)


def _read_epru(z):
    members = [m for m in z.infolist() if not m.is_dir() and m.filename.endswith('.epru')]
    if len(members) != 1 or members[0].file_size > LIMIT:
        raise ValueError('exactly one bounded EPRU member required')
    return z.read(members[0])


def _manifest_coverage(inventory, sources, archived):
    if type(inventory.get('schema_version')) is not int or inventory['schema_version'] != 1:
        raise ValueError('unsupported manifest inventory')
    rows, excluded = [], []
    identities, paths = set(), set()
    for section in ('documents', 'excluded'):
        entries = inventory.get(section)
        if not isinstance(entries, list):
            raise ValueError('missing manifest inventory section')
        for entry in entries:
            kind, uuid, path = (entry[key] for key in ('doc_type', 'uuid', 'path'))
            if uuid in identities or path.casefold() in paths:
                raise ValueError('duplicate manifest inventory identity')
            identities.add(uuid)
            paths.add(path.casefold())
            if section == 'excluded':
                excluded.append({'kind': kind, 'uuid': uuid, 'path': path, 'reason': entry['reason']})
                continue
            source_paths = [candidate[0] for candidate in sources.get((kind, uuid), ())]
            count = len(archived.get((kind, uuid), ()))
            if not source_paths:
                source_status = 'missing'
            elif len(source_paths) != 1:
                source_status = 'ambiguous'
            else:
                source_status = 'matched' if source_paths[0] == path else 'wrong-path'
            archive_status = 'missing' if count == 0 else 'matched' if count == 1 else 'ambiguous'
            rows.append({'kind': kind, 'uuid': uuid, 'expected_path': path,
                         'source_paths': source_paths, 'source_status': source_status,
                         'archive_status': archive_status, 'archive_occurrences': count})
    return {'manifest_sha256': inventory.get('manifest_sha256'),
            'expected_documents': len(rows),
            'paired_documents': sum(row['source_status'] == row['archive_status'] == 'matched' for row in rows),
            'documents': rows, 'excluded_documents': excluded}


def audit(archive, root, receipt=None, enet=None, manifest_inventory=None):
    archive_bytes, member = _archive_member(archive)
    if receipt is not None:
        _validate_archive_receipt(receipt, archive_bytes)
    paired = receipt is not None and receipt.get('status') == PAIRED_STATUS
    if paired != (enet is not None):
        raise ValueError('paired archive receipt and ENET file must be supplied together')
    enet_observation = _validate_enet_receipt(receipt, enet) if paired else None
    archived = _documents(member)
    sources = defaultdict(list)
    outside_suffix_contract = []
    for path in sorted(root.rglob('*')):
        if path.suffix.lower() not in KINDS or not path.is_file():
            continue
        if not path.resolve().is_relative_to(root) or path.stat().st_size > LIMIT:
            raise ValueError('source path or byte budget invalid')
        source = path.read_bytes()
        relative_path = path.relative_to(root).as_posix()
        source_sha256 = _digest(source)
        supported_kinds = KINDS[path.suffix.lower()]
        seen = 0
        for (kind, uuid), blocks in _documents(source).items():
            if kind not in supported_kinds:
                outside_suffix_contract.append({'kind': kind, 'uuid': uuid, 'path': relative_path,
                                                'occurrences': len(blocks)})
                continue
            seen += len(blocks)
            sources[(kind, uuid)].extend((relative_path, source_sha256, block) for block in blocks)
        if not seen:
            raise ValueError('no recognized document in a design source file')
    if not sources and manifest_inventory is None:
        raise ValueError('no recognized source documents')
    rows = []
    for (kind, uuid), candidates in sorted(sources.items()):
        matches = archived.get((kind, uuid), [])
        row = {'kind': kind, 'uuid': uuid, 'source_path_candidates': [c[0] for c in candidates],
               'source_occurrences': len(candidates), 'archive_occurrences': len(matches)}
        if len(candidates) != 1 or len(matches) != 1:
            rows.append({**row, 'comparison': 'missing-or-ambiguous'})
            continue
        _, source_sha, before = candidates[0]
        after = matches[0]
        left, right = _Body(before), _Body(after)
        payloads_equal = left.payloads == right.payloads
        left_head, right_head = before[0][2], after[0][2]
        rows.append({**row, 'comparison': 'compared', 'source_sha256': source_sha,
                     'source_records': len(before), 'archive_records': len(after),
                     'raw_record_lines_equal': [r[0] for r in before] == [r[0] for r in after],
                     'ordered_body_shell_and_payloads_equal': left.shells == right.shells,
                     'ordered_body_payloads_equal': payloads_equal,
                     'axis_field_diagnostic': _axis_evidence(before, after),
                     'head_payload_changed_keys': sorted(k for k in left_head.keys() | right_head.keys()
                         if k not in left_head or k not in right_head or left_head[k] != right_head[k]),
                     'unmatched_source_payloads': _diff_counts(left.counts - right.counts),
                     'unmatched_archive_payloads': _diff_counts(right.counts - left.counts)})
    def type_totals(index):
        counts = Counter()
        for (kind, _), occurrences in index.items():
            counts[kind] += len(occurrences)
        return dict(sorted(counts.items()))

    archive_without_disk_match = [
        {'kind': kind, 'uuid': uuid, 'archive_occurrences': len(archived[(kind, uuid)])}
        for kind, uuid in sorted(archived.keys() - sources.keys())
    ]
    return {'schema_version': 1, 'kind': 'jlceda-archive-body-diagnostic',
            'archive_sha256': _digest(archive_bytes), 'member_sha256': _digest(member),
            'revision_authority': 'unknown', 'engineering_verified': False,
            'archive_receipt_binding': 'bytes-match' if receipt is not None else 'not-requested',
            **({'enet_observation': enet_observation} if paired else {}),
            'coverage': {'source_document_occurrences_by_kind': type_totals(sources),
                         'source_documents_outside_suffix_contract': outside_suffix_contract,
                         'archive_document_occurrences_by_kind': type_totals(archived),
                         'archive_without_disk_match': archive_without_disk_match,
                         **({'manifest_inventory': _manifest_coverage(manifest_inventory, sources, archived)}
                            if manifest_inventory is not None else {})},
            'limits': ['Body comparison matches type and UUID. Optional manifest coverage additionally checks the expected disk path.',
                       'Manifest coverage does not establish revision authority or evaluate ENET connectivity.',
                       'Disk totals cover supported source file kinds only; an unmatched archive entry does not prove disk absence.',
                       'Receipt digest checks do not authenticate the producer, bind the disk tree, or establish revision authority.',
                       'Reports ordered body equality both with full shell fields and with row type only; both omit DOCHEAD.',
                       'Unmatched payload counts are not deletion counts; changed values also contribute.'], 'documents': rows}


PAIRED_STATUS = 'scoped-project-archive-and-enet-observed'


def _validate_archive_receipt(receipt, archive_bytes):
    if (not isinstance(receipt, dict) or receipt.get('status') not in (
            'scoped-project-archive-observed', 'scoped-project-archive-and-page-source-observed', PAIRED_STATUS)
            or receipt.get('project_bytes_unchanged') is not True
            or receipt.get('engineering_verified') is not False
            or receipt.get('revision_authority') != 'unknown'
            or type(receipt.get('process_exit_code')) is not int or receipt['process_exit_code'] != 0
            or type(receipt.get('archive_bytes')) is not int or receipt['archive_bytes'] != len(archive_bytes)
            or receipt.get('archive_sha256') != _digest(archive_bytes)):
        raise ValueError('archive bytes or scoped archive receipt mismatch')


def _validate_enet_receipt(receipt, path):
    context_keys = ('project_uuid', 'board_uuid', 'page_uuid', 'schematic_uuid', 'enet_context_tab_id',
                    'supervisor_run_id', 'session_id', 'invocation_id')
    if (any(not isinstance(receipt.get(key), str) or not receipt[key].strip() for key in context_keys)
            or receipt.get('atomic_snapshot') is not False or receipt.get('archive_scope') != 'project-export'
            or receipt.get('enet_page_scope') != 'unknown'):
        raise ValueError('invalid paired ENET context receipt')
    with path.open('rb') as stream:
        data = stream.read(1048577)
    digest = _digest(data)
    if (not 1 <= len(data) <= 1048576 or type(receipt.get('enet_bytes')) is not int
            or receipt['enet_bytes'] != len(data) or receipt.get('enet_sha256') != digest):
        raise ValueError('ENET bytes do not match paired receipt')
    net = _parse_json(data.decode('utf-8'))
    count = receipt.get('enet_component_count')
    if (not isinstance(net, dict) or net.get('projectId') != receipt['project_uuid']
            or not isinstance(net.get('components'), dict) or type(count) is not int
            or len(net['components']) != count):
        raise ValueError('ENET project identity or component count mismatch')
    return {'enet_receipt_binding': 'bytes-match', 'project_uuid': net['projectId'],
            'context_page_uuid': receipt['page_uuid'], 'context_board_uuid': receipt['board_uuid'],
            'page_scope': 'unknown', 'revision_authority': 'unknown', 'atomic_snapshot': False,
            'enet_bytes': len(data), 'enet_sha256': digest, 'component_count': count}


def audit_live_page(archive, disk, live, receipt):
    """Compare three receipt-bound byte streams without assigning revision authority."""
    def read(path, limit):
        with path.open('rb') as stream:
            data = stream.read(limit + 1)
        if not data or len(data) > limit:
            raise ValueError('page comparison input outside byte budget')
        return data

    if (receipt.get('status') not in ('scoped-project-archive-and-page-source-observed', PAIRED_STATUS)
            or receipt.get('project_bytes_unchanged') is not True
            or receipt.get('engineering_verified') is not False
            or receipt.get('revision_authority') != 'unknown'
            or type(receipt.get('process_exit_code')) is not int or receipt['process_exit_code'] != 0):
        raise ValueError('missing scoped comparison receipt')
    archive_bytes, member = _archive_member(archive)
    source_bytes, live_bytes = read(disk, LIMIT), read(live, 512 * 1024)
    streams = {'archive': member, 'disk': source_bytes, 'live': live_bytes}
    if (_digest(archive_bytes) != receipt.get('archive_sha256') or len(archive_bytes) != receipt.get('archive_bytes')
            or _digest(source_bytes) != receipt.get('source_page_file_sha256')
            or _digest(live_bytes) != receipt.get('page_source_sha256') or len(live_bytes) != receipt.get('page_source_bytes')):
        raise ValueError('comparison bytes do not match receipt')
    uuid = receipt.get('page_uuid')
    if not isinstance(uuid, str) or not uuid:
        raise ValueError('missing scoped page UUID')
    blocks = {}
    for label, data in streams.items():
        docs = _documents(data)
        rows = docs.get(('SCH_PAGE', uuid), [])
        if len(rows) != 1 or (label == 'live' and set(docs) != {('SCH_PAGE', uuid)}):
            raise ValueError(f'{label}: pinned page missing, ambiguous or outside scope')
        blocks[label] = _Body(rows[0])
    pairs = []
    for a, b in (('disk', 'live'), ('live', 'archive'), ('disk', 'archive')):
        left, right = blocks[a], blocks[b]
        pairs.append({'from': a, 'to': b,
                      'raw_record_lines_equal': [r[0] for r in left.rows] == [r[0] for r in right.rows],
                      'ordered_body_shell_and_payloads_equal': left.shells == right.shells,
                      'ordered_body_payloads_equal': left.payloads == right.payloads,
                      'axis_field_diagnostic': _axis_evidence(left.rows, right.rows),
                      'unmatched_from_payloads': _diff_counts(left.counts - right.counts),
                      'unmatched_to_payloads': _diff_counts(right.counts - left.counts)})
    return {'schema_version': 1, 'kind': 'jlceda-scoped-page-source-comparison', 'page_uuid': uuid,
            'revision_authority': 'unknown', 'engineering_verified': False,
            'archive_sha256': _digest(archive_bytes),
            'representations': {k: {'container_sha256': _digest(v), 'container_bytes': len(v),
                                     'page_records': len(blocks[k].rows)} for k, v in streams.items()},
            'pairs': pairs}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('source_root', nargs='?', type=Path)
    parser.add_argument('--live-page', type=Path)
    parser.add_argument('--disk-page', type=Path)
    parser.add_argument('--receipt', type=Path)
    parser.add_argument('--enet', type=Path)
    parser.add_argument('--manifest', type=Path, help='explicit EPRJ3 in source_root; requires built adapter')
    args = parser.parse_args()
    live_inputs = (args.live_page, args.disk_page)
    if any(live_inputs):
        if args.enet is not None or args.manifest is not None:
            parser.error('--enet and --manifest are only supported in whole archive mode')
        if not all(live_inputs) or args.receipt is None or args.source_root is not None:
            parser.error('--live-page, --disk-page and --receipt must be supplied together without source_root')
        archive, live, disk, receipt_path = (p.resolve(strict=True) for p in (args.archive, *live_inputs, args.receipt))
        if any(p.drive.casefold() != 'd:' or not p.is_file() for p in (archive, live, disk, receipt_path)):
            parser.error('D: files required for live comparison')
        if receipt_path.stat().st_size > 64 * 1024:
            parser.error('receipt exceeds byte budget')
        print(json.dumps(audit_live_page(archive, disk, live, _parse_json(receipt_path.read_text(encoding='utf-8'))),
                         ensure_ascii=True, indent=2, allow_nan=False))
        return
    if args.source_root is None:
        parser.error('source_root required for archive-only comparison')
    paths = (args.archive.resolve(strict=True), args.source_root.resolve(strict=True))
    if any(p.drive.casefold() != 'd:' for p in paths) or not paths[0].is_file() or not paths[1].is_dir():
        parser.error('D: archive file and source directory required')
    receipt = None
    if args.receipt is not None:
        receipt_path = args.receipt.resolve(strict=True)
        if receipt_path.drive.casefold() != 'd:' or not receipt_path.is_file() or receipt_path.stat().st_size > 64 * 1024:
            parser.error('bounded D: archive receipt file required')
        receipt = _parse_json(receipt_path.read_text(encoding='utf-8'))
        if not isinstance(receipt, dict):
            parser.error('archive receipt must be an object')
    enet = args.enet.resolve(strict=True) if args.enet is not None else None
    if enet is not None and (enet.drive.casefold() != 'd:' or not enet.is_file()):
        parser.error('D: ENET file required')
    inventory = None
    if args.manifest is not None:
        manifest = args.manifest.resolve(strict=True)
        if (manifest.parent != paths[1] or manifest.suffix != '.eprj3' or not manifest.is_file()
                or manifest.stat().st_size > LIMIT):
            parser.error('bounded .eprj3 file directly inside source_root required')
        cli = Path(__file__).resolve().parents[1] / 'adapters/jlceda/build/archive-manifest-inventory-cli.js'
        if not cli.is_file():
            parser.error('build the jlceda adapter before using --manifest')
        result = subprocess.run(['node', str(cli), str(manifest)], check=True, stdout=subprocess.PIPE, timeout=15)
        inventory = _parse_json(result.stdout.decode('utf-8'))
    report = audit(*paths, receipt=receipt, enet=enet, manifest_inventory=inventory)
    if inventory is not None and inventory.get('manifest_sha256') != _digest(manifest.read_bytes()):
        raise ValueError('manifest inventory digest mismatch')
    print(json.dumps(report, ensure_ascii=True, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
