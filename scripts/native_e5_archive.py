"""Join in-memory reader bytes to the already bound folder/tree, without replaying history."""
from collections import Counter
from io import BytesIO
import json
import sys
import zipfile

from .audit_jlceda_archive_body import (
    LIMIT, _Body, _axis_evidence, _canonical, _diff_counts, _digest, _documents, _parse_json, _read_epru,
)

AUX = {'DEVICE', 'SYMBOL', 'FOOTPRINT', 'FONT', 'BLOB'}


def _require(condition, reason):
    if not condition:
        raise ValueError(reason)


def _check_controls(rows):
    for _, shell, _ in rows:
        _require(not shell.keys() - {'type', 'id', 'ticket', 'client', 'firstTicket'}
                 and shell['type'] not in ('EDIT_HEAD', 'DELETE_DOC', 'X_NET_GROUP', 'XNET_GROUP'),
                 'unsupported control or history')


def _identity(rows, locations):
    head = rows[0]
    _require('id' not in head[1] and isinstance(head[2].get('client'), str)
             and head[2]['client'].strip(), 'invalid archive header')
    metas = []
    modified = []
    for row in rows:
        _, shell, payload = row
        kind = shell['type']
        for key in ('ticket', 'firstTicket'):
            if key in shell:
                _require(type(shell[key]) is int and 0 <= shell[key] <= 2**53 - 1, 'invalid ticket')
        if kind == 'DOCHEAD':
            continue
        if kind.startswith('META') or shell.get('id') in ('META', 'META_MODIFY'):
            _require(kind == shell.get('id') and 'ticket' in shell and isinstance(payload, dict), 'invalid META')
            if kind == 'META':
                metas.append(row)
            else:
                _require(kind == 'META_MODIFY' and not modified and set(payload) == {'updateTime'}
                         and type(payload['updateTime']) is int, 'ambiguous META mutation')
                modified.append(locations[id(row)]['line_number'])
    _require(len(metas) == 1, 'missing or duplicate META')
    meta = metas[0]
    return meta[2], {'head_line': locations[id(head)]['line_number'],
                     'meta_line': locations[id(meta)]['line_number'],
                     'meta_sha256': _digest(meta[0]), 'update_only_lines': modified}


def _records(rows, locations, *, design=False):
    from .compare_jlceda_archive_records import TOMBSTONE, exact_record, record_key, unsupported
    _identity(rows, locations)
    body = {}
    for row in rows[1:]:
        if design:
            _, shell, payload = row
            _require(shell['type'].strip() and 'ticket' in shell and
                     (isinstance(payload, dict) or payload is TOMBSTONE), 'unsupported design record')
        record = exact_record(row, locations[id(row)], {})
        key, error = record_key(record)
        _require(not error and key not in body and unsupported(record) in (None, 'tombstone-replay-not-supported'),
                 'ambiguous or unsupported design record')
        body[key] = record
    return exact_record(rows[0], locations[id(rows[0])], {}), body


def compare_archive(archive_bytes, title, default_sheet, boards, documents, files, *, geometry_page=None,
                    design_audit=False):
    _require(type(design_audit) is bool and not (design_audit and geometry_page is not None), 'invalid audit mode')
    _require(len(archive_bytes) <= LIMIT, 'archive budget')
    with zipfile.ZipFile(BytesIO(archive_bytes)) as z:
        names = z.namelist()
        _require(len(names) == len(set(names)) and names.count('project2.json') == 1
                 and all(n in ('IMAGE/', 'project2.json') or
                         (n.endswith('.epru') and '/' not in n and '\\' not in n) for n in names)
                 and z.getinfo('project2.json').file_size <= 65536, 'unsupported archive layout')
        project = z.read('project2.json')
        project_info = _parse_json(project.decode('utf8'))
        _require(isinstance(title, str) and title.strip() and isinstance(project_info, dict)
                 and project_info.get('title') == title, 'project title mismatch')
        member = _read_epru(z)
    locations = {}
    index = {}
    for (kind, uid), blocks in _documents(member, locations=locations).items():
        _require(len(blocks) == 1 and uid not in index, 'repeated archive document')
        _check_controls(blocks[0])
        index[uid] = (kind, blocks[0])
    remaining = dict(index)

    def take(kind, uid):
        _require(uid in remaining and remaining[uid][0] == kind, 'missing or mismatched ' + kind)
        return _identity(remaining.pop(uid)[1], locations)

    config, config_location = take('CONFIG', 'CONFIG')
    _require(isinstance(default_sheet, str) and config.get('defaultSheet') == default_sheet,
             'CONFIG defaultSheet mismatch')
    reference = {'matched_kind': None, 'meaning': 'unknown', 'value': default_sheet}
    if default_sheet and default_sheet in index:
        kind, rows = index[default_sheet]
        reference['matched_kind'] = kind
        if kind == 'DEVICE':
            device, where = _identity(rows, locations)
            reference.update(title=device.get('title'), location=where)

    board_rows = []
    for board in boards:
        fields, where = take('BOARD', board['uuid'])
        _require(fields.get('title') == board['name'], 'board title mismatch')
        board_rows.append({**board, 'archive': where})

    results = []
    extension = {'design_audit': []} if design_audit else {}
    _require(len(files) == len(documents) and set(files) == {d['path'] for d in documents},
             'source file set mismatch')
    for doc in documents:
        kind, uid = doc['doc_type'], doc['uuid']
        meta, where = take(kind, uid)
        expected = {'title': doc['name']}
        if kind == 'SCH':
            expected.update(board=doc['board'])
        elif kind == 'PCB':
            expected.update(board='' if doc['board'] is None else doc['board'], parent='')
        elif kind == 'SCH_PAGE':
            expected.update(schematic=doc['parent'])
        elif kind == 'SIMULATION':
            expected.update(simSchematic=doc['parent'], docType=doc['manifest_doc_type'])
        else:
            _require(kind in ('PANEL', 'SIMULATION_SCH'), 'unknown design kind')
        _require(all(key in meta and _canonical(meta[key]) == _canonical(value)
                     for key, value in expected.items()), 'archive META identity mismatch')
        source = files[doc['path']]
        _require(_digest(source) == doc['sha256'], 'source digest mismatch')
        source_locations = {}
        source_docs = _documents(source, locations=source_locations)
        for occurrences in source_docs.values():
            for rows in occurrences:
                _check_controls(rows)
        blocks = source_docs.get((kind, uid), [])
        _require(len(blocks) == 1, 'missing or ambiguous source identity')
        before, after = blocks[0], index[uid][1]
        source_meta, source_location = _identity(before, source_locations)
        _require(_canonical(source_meta) == _canonical(meta), 'source and archive META differ')
        for key in ('head_line', 'meta_line'):
            if key in doc:
                _require(doc[key] == source_location[key], 'source location mismatch')
        left, right = _Body(before), _Body(after)
        if design_audit:
            from .native_e5_design import compare_design, head_observation
            if kind == 'SCH_PAGE':
                from .native_e5_axis import compare_page
                pages = compare_page(source_docs, source_locations, index, locations, uid, summary=True)['documents']
                detail = {'page_and_symbols': pages}
            else:
                detail = compare_design(before, after, source_locations, locations)
            extension['design_audit'].append({'doc_type': kind, 'uuid': uid, **detail,
                                              'head': head_observation(before[0], after[0])})
        if kind == 'SCH_PAGE' and geometry_page == uid:
            from .native_e5_axis import compare_page
            extension['page_comparison'] = compare_page(source_docs, source_locations, index, locations, uid)
        results.append({**doc, 'archive': where, 'source_meta_sha256': source_location['meta_sha256'],
                        'source_update_only_lines': source_location['update_only_lines'],
                        'source_records': len(before), 'archive_records': len(after),
                        'ordered_body_payloads_equal': left.payloads == right.payloads,
                        'unmatched_source_payloads': _diff_counts(left.counts - right.counts),
                        'unmatched_archive_payloads': _diff_counts(right.counts - left.counts),
                        'axis_field_diagnostic': _axis_evidence(before, after),
                        'ordered_body_shell_and_payloads_equal': left.shells == right.shells})
    counts = Counter(kind for kind, _ in remaining.values())
    _require(not counts.keys() - AUX, 'unexpected archive documents')
    _require(geometry_page is None or extension, 'requested geometry page not bound')
    return {'schema_version': 1, 'kind': 'native-e5-archive-comparison', 'engineering_verified': False,
            'revision_authority': 'unknown', 'archive_sha256': _digest(archive_bytes), 'member_sha256': _digest(member),
            'member_bytes': len(member), 'project2_sha256': _digest(project),
            'boards': board_rows, 'documents': results, 'auxiliary_counts': dict(sorted(counts.items())),
            'config': config_location, 'default_sheet': reference,
            'ordered_body_matches': sum(r['ordered_body_payloads_equal'] for r in results), **extension}


def main():
    # One bounded JSON header, then length-delimited raw buffers. No path is opened.
    stream = sys.stdin.buffer
    header = _parse_json(stream.readline(1024 * 1024).decode('utf8'))
    _require(type(header.get('schema_version')) is int and header['schema_version'] == 1
             and header.get('kind') == 'native-e5-archive-request', 'unexpected comparison request')
    docs = header['documents']
    sizes = [header['archive_bytes'], *(d['bytes'] for d in docs)]
    _require(all(type(n) is int and 0 < n <= LIMIT for n in sizes)
             and sum(sizes) <= 32 * 1024 * 1024, 'capture budget')
    archive = stream.read(sizes[0])
    files = {d['path']: stream.read(d['bytes']) for d in docs}
    _require(not stream.read(1) and all(len(files[d['path']]) == d['bytes'] for d in docs),
             'capture length mismatch')
    result = compare_archive(archive, header['title'], header['default_sheet'], header['boards'], docs, files,
                             geometry_page=header.get('geometry_page'), design_audit=header.get('design_audit', False))
    print(json.dumps(result, ensure_ascii=True, allow_nan=False, separators=(',', ':')))


if __name__ == '__main__':
    main()
