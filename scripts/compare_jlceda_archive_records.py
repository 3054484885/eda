"""Read-only, bounded native record diagnostics; never arbitrate CRDT or geometry."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from decimal import Decimal, InvalidOperation
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import stat
import zipfile

try:
    from .audit_jlceda_archive_body import KINDS, LIMIT, TOMBSTONE, _archive_member, _documents, _object, _invalid_constant, _parse_json
except ImportError:
    from audit_jlceda_archive_body import KINDS, LIMIT, TOMBSTONE, _archive_member, _documents, _object, _invalid_constant, _parse_json


MISSING = object()
Y_FIELDS = {'y', 'originY', 'startY', 'endY', 'referY', 'centerY', 'dotY1', 'dotY2', 'pointY'}
CONTROL_TYPES = {'DELETE_DOC', 'EDIT_HEAD', 'X_NET_GROUP', 'XNET_GROUP'}


class Number:
    def __init__(self, lexeme):
        if len(lexeme) > 512:
            raise ValueError('number lexeme exceeds budget')
        self.lexeme = lexeme
        try:
            self.value = Decimal(lexeme)
        except InvalidOperation as error:
            raise ValueError('JSON number exponent unsupported') from error
        if not self.value.is_finite():
            raise ValueError('nonfinite JSON number')


class BudgetExceeded(ValueError):
    pass


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def serialize_report(report):
    """The exact UTF-8 output bytes, including the CLI's final LF."""
    return (json.dumps(report, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')


def encoded(value, depth=0):
    if depth > 64:
        raise BudgetExceeded('value-depth-budget-exceeded')
    if value is MISSING:
        return {'state': 'missing'}
    if value is TOMBSTONE:
        return {'state': 'tombstone'}
    kind = json_type(value)
    if kind == 'number':
        return {'state': 'present', 'json_type': kind, 'lexeme': value.lexeme}
    if kind == 'object':
        item = {key: encoded(child, depth + 1) for key, child in value.items()}
    elif kind == 'array':
        item = [encoded(child, depth + 1) for child in value]
    else:
        item = value
    return {'state': 'present', 'json_type': kind, 'value': item}


def json_type(value):
    if value is MISSING:
        return 'missing'
    if value is TOMBSTONE:
        return 'tombstone'
    if isinstance(value, Number):
        return 'number'
    return {dict: 'object', list: 'array', str: 'string', bool: 'boolean', type(None): 'null'}[type(value)]


def same(left, right):
    kind = json_type(left)
    if kind != json_type(right):
        return False
    if kind == 'number':
        return left.lexeme == right.lexeme
    if kind == 'object':
        return set(left) == set(right) and all(same(left[key], right[key]) for key in left)
    if kind == 'array':
        return len(left) == len(right) and all(same(a, b) for a, b in zip(left, right))
    return left == right


def pointer_part(value):
    return str(value).replace('~', '~0').replace('/', '~1')


def differences(left, right, pointer, depth=0):
    if depth > 64:
        raise BudgetExceeded('field-depth-budget-exceeded')
    kind = json_type(left)
    if kind != json_type(right):
        yield pointer, left, right, 'type-or-presence-change'
    elif kind == 'object':
        for key in sorted(left.keys() | right.keys()):
            yield from differences(left.get(key, MISSING), right.get(key, MISSING), pointer + '/' + pointer_part(key), depth + 1)
    elif kind == 'array':
        for index in range(max(len(left), len(right))):
            yield from differences(left[index] if index < len(left) else MISSING,
                                   right[index] if index < len(right) else MISSING,
                                   pointer + '/' + str(index), depth + 1)
    elif not same(left, right):
        reason = 'number-lexeme-change' if kind == 'number' and left.value == right.value else 'value-change'
        yield pointer, left, right, reason


def safe_path(value, *, missing=False):
    path = Path(value)
    if '..' in path.parts:
        raise ValueError('path traversal rejected')
    path = path.absolute()
    if os.name == 'nt' and path.drive.upper() != 'D:':
        raise ValueError('project path must be on D:')
    for part in path.parts[1:]:
        if part.endswith(('.', ' ')) or re.search(r'[<>:"|?*\x00-\x1f\x7f]', part) or re.fullmatch(r'(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?', part, re.I):
            raise ValueError('unsafe Windows path')
    for item in reversed((path, *path.parents)):
        try:
            info = item.lstat()
        except FileNotFoundError:
            if missing:
                continue
            raise
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
            raise ValueError('linked/reparse input rejected')
    return path


def read(path, limit=LIMIT):
    path = safe_path(path)
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or not 0 < before.st_size <= limit:
        raise ValueError('input file boundary invalid')
    with path.open('rb') as stream:
        opened = os.fstat(stream.fileno())
        data = stream.read(limit + 1)
        after = os.fstat(stream.fileno())
    identity = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
    if len(data) != before.st_size or identity(before) != identity(path.lstat()) or identity(opened) != identity(after) or identity(before)[:4] != identity(opened)[:4]:
        raise ValueError('input changed while reading')
    return data


def exact_record(row, location, container):
    raw, _, payload = row
    left, _, right = raw.removesuffix(b'\r').removeprefix(b'\xef\xbb\xbf').decode('utf-8').partition('||')
    shell = parse_exact(left)
    data = TOMBSTONE if payload is TOMBSTONE else parse_exact(right[:-1] if right.endswith('|') else right)
    return {'shell': shell, 'payload': data, 'locator': {**container, **location, 'raw_line_sha256': digest(raw)}, 'raw': raw}


def parse_exact(text):
    return json.loads(text, object_pairs_hook=_object, parse_constant=_invalid_constant, parse_float=Number, parse_int=Number)


def array_id_text(value, depth=0):
    if depth > 32:
        raise ValueError('array ID depth unsupported')
    if isinstance(value, Number):
        if abs(value.value) > 9007199254740991 or value.value != value.value.to_integral_value():
            raise ValueError('array ID number is not a safe integer')
        return str(int(value.value))
    if isinstance(value, list):
        return '[' + ','.join(array_id_text(item, depth + 1) for item in value) + ']'
    if value is None or type(value) in (str, bool):
        return json.dumps(value, ensure_ascii=False, separators=(',', ':'))
    raise ValueError('array ID object unsupported')


def record_key(record):
    value = record['shell'].get('id')
    if not isinstance(value, str) or not value:
        return None, 'missing-or-nonstring-id'
    if value.startswith('['):
        try:
            decoded = parse_exact(value)
            if not isinstance(decoded, list):
                return None, 'unsupported-array-id'
            normalized = array_id_text(decoded)
        except (ValueError, RecursionError):
            return None, 'unsupported-array-id'
        return 'array:' + normalized, None
    return 'literal:' + value, None


def unsupported(record):
    if record['payload'] is TOMBSTONE:
        return 'tombstone-replay-not-supported'
    return unsupported_shell(record['shell'])


def unsupported_shell(shell):
    if shell['type'] in CONTROL_TYPES or any(key in shell for key in ('pend', 'revoke', 'history')):
        return 'history-control-replay-not-supported'
    if set(shell) - {'type', 'id', 'ticket', 'client', 'firstTicket'}:
        return 'unknown-shell-state-not-supported'
    return None


def reference(record):
    return {'locator': record['locator'], 'shell': encoded(record['shell']),
            'payload_state': 'tombstone' if record['payload'] is TOMBSTONE else 'present'}


class Budget:
    def __init__(self, fields):
        self.maximum = fields
        self.used = 0

    def field(self, pointer, before, after, reason):
        if self.used >= self.maximum:
            raise BudgetExceeded('field-difference-budget-exceeded')
        self.used += 1
        result = {'json_pointer': pointer, 'source': encoded(before), 'archive': encoded(after), 'change': reason}
        if isinstance(before, Number) and isinstance(after, Number):
            result['numeric_values_equal'] = before.value == after.value
            if pointer.rsplit('/', 1)[-1] in Y_FIELDS and before.value != after.value and before.value.copy_negate() == after.value:
                result['diagnostic'] = 'coordinate-sign-flip-candidate'
        if pointer.endswith('/yAxisDirection'):
            result['diagnostic'] = 'axis-direction-metadata-change-candidate'
        return result


def compare_document(before, after, budget):
    head = {'source': reference(before[0]), 'archive': reference(after[0]),
            'raw_line_equal': before[0]['raw'] == after[0]['raw'], 'shell_changes': [], 'payload_changes': []}
    for area in ('shell', 'payload'):
        head[area + '_changes'] = [budget.field(*item) for item in differences(before[0][area], after[0][area], '/' + area)]
    indexes = [defaultdict(list), defaultdict(list)]
    invalid = []
    for side, rows, index in zip(('source', 'archive'), (before, after), indexes):
        for record in rows[1:]:
            key, reason = record_key(record)
            if key is None:
                invalid.append({'comparison': 'unsupported', 'reason': reason, side: reference(record)})
            else:
                index[key].append(record)
    result = {'head': head, 'body_records': invalid, 'counts': {'unsupported': len(invalid)} if invalid else {}}
    eligible = set()
    exact_fields = True
    for key in sorted(indexes[0].keys() | indexes[1].keys()):
        left, right = indexes[0].get(key, []), indexes[1].get(key, [])
        entry = {'record_key': key}
        if len(left) > 1 or len(right) > 1:
            entry.update(comparison='ambiguous-history', source_occurrences=[reference(row) for row in left],
                         archive_occurrences=[reference(row) for row in right])
        elif not left or not right:
            present = left[0] if left else right[0]
            reason = unsupported(present)
            presence = 'source-only' if left else 'archive-only'
            entry.update(comparison='unsupported' if reason else presence, presence=presence,
                         **({'source': reference(present)} if left else {'archive': reference(present)}))
            if reason:
                entry['reasons'] = [reason]
        else:
            a, b = left[0], right[0]
            reasons = sorted(set(filter(None, (unsupported(a), unsupported(b)))))
            entry.update(source=reference(a), archive=reference(b))
            if reasons:
                entry.update(comparison='unsupported', reasons=reasons)
            else:
                eligible.add(key)
                entry['shell_changes'] = [budget.field(*item) for item in differences(a['shell'], b['shell'], '/shell')]
                entry['payload_changes'] = [budget.field(*item) for item in differences(a['payload'], b['payload'], '/payload')]
                entry['raw_line_equal'] = a['raw'] == b['raw']
                entry['comparison'] = ('fields-differ' if entry['shell_changes'] or entry['payload_changes'] else
                                       'raw-serialization-only' if not entry['raw_line_equal'] else 'exact-record-equal')
                if a['shell']['type'] == 'ELE_PLACEHOLDER' or b['shell']['type'] == 'ELE_PLACEHOLDER':
                    entry['diagnostic'] = 'placeholder-record-candidate'
                exact_fields = exact_fields and entry['comparison'] != 'fields-differ'
        if any(record['shell']['type'] == 'ELE_PLACEHOLDER' for record in left + right):
            entry['diagnostic'] = 'placeholder-record-candidate'
        comparison = entry['comparison']
        result['counts'][comparison] = result['counts'].get(comparison, 0) + 1
        if comparison != 'exact-record-equal':
            result['body_records'].append(entry)
        if comparison in ('ambiguous-history', 'unsupported', 'source-only', 'archive-only'):
            exact_fields = False
    sequences = [[key for key in index if key in eligible] for index in indexes]
    changed = sequences[0] != sequences[1]
    complete = len(eligible) == len(before) - 1 == len(after) - 1
    result['relative_order'] = {'coverage': 'complete' if complete else 'partial',
                                'source_record_keys': sequences[0], 'archive_record_keys': sequences[1], 'changed': changed,
                                'record_order_only_candidate': changed and exact_fields and complete}
    result['source_body_records'] = len(before) - 1
    result['archive_body_records'] = len(after) - 1
    result['unique_comparable_record_pairs'] = len(eligible)
    result['count_scope'] = 'diagnostic entries; an unsupported unpaired row counts once per side, not as a matched pair'
    return result


def compare(archive, source_root, *, max_fields=30000, max_output_bytes=8 * 1024 * 1024):
    if type(max_fields) is not int or not 1 <= max_fields <= 100000 or type(max_output_bytes) is not int or not 1024 <= max_output_bytes <= 16 * 1024 * 1024:
        raise ValueError('diagnostic budgets invalid')
    archive, source_root = safe_path(archive), safe_path(source_root)
    pinned = {archive: digest(read(archive))}
    archive_bytes, member = _archive_member(archive)
    if digest(archive_bytes) != pinned[archive]:
        raise ValueError('archive changed before parsing')
    with zipfile.ZipFile(BytesIO(archive_bytes)) as zipped:
        member_name = next(item.filename for item in zipped.infolist() if not item.is_dir() and item.filename.endswith('.epru'))
    locations = {}
    archived = _documents(member, locations=locations)
    archive_container = {'container': 'archive-epru', 'member': member_name, 'container_sha256': digest(member),
                         'archive_sha256': digest(archive_bytes)}
    archived = {key: [[exact_record(row, locations[id(row)], archive_container) for row in block] for block in blocks]
                for key, blocks in archived.items()}
    sources, outside, files, total = defaultdict(list), [], 0, 0
    pending = [source_root]
    while pending:
        directory = pending.pop()
        for path in sorted(directory.iterdir()):
            safe_path(path)
            if path.is_dir():
                pending.append(path)
                continue
            files += 1
            if files > 512:
                raise ValueError('source file budget exceeded')
            if path.suffix.lower() not in KINDS:
                continue
            raw = read(path)
            total += len(raw)
            if total > 128 * 1024 * 1024:
                raise ValueError('source byte budget exceeded')
            pinned[path] = digest(raw)
            locations = {}
            for key, blocks in _documents(raw, locations=locations).items():
                container = {'container': 'source-file', 'path': path.relative_to(source_root).as_posix(), 'container_sha256': pinned[path]}
                if key[0] not in KINDS[path.suffix.lower()]:
                    outside.append({'doc_type': key[0], 'uuid': key[1],
                                    'occurrences': [reference(exact_record(block[0], locations[id(block[0])], container)) for block in blocks]})
                else:
                    sources[key].extend([[exact_record(row, locations[id(row)], container) for row in block] for block in blocks])
    if not sources:
        raise ValueError('no recognized source design document')
    report = {'schema_version': 1, 'kind': 'jlceda-archive-record-comparison', 'state': 'candidate-diagnostic',
              'coverage': 'complete', 'engineering_verified': False, 'revision_authority': 'unknown', 'crdt_finalization': 'not-run',
              'archive_sha256': pinned[archive], 'member_sha256': digest(member), 'blockers': [],
              'producer': {'name': 'compare_jlceda_archive_records', 'version': 1,
                           'source_sha256': digest(read(Path(__file__))),
                           'parser_source_sha256': digest(read(Path(_documents.__code__.co_filename)))},
              'budgets': {'max_fields': max_fields, 'max_output_bytes': max_output_bytes, 'max_depth': 64},
              'scope': {'source_files_seen': files, 'source_design_document_occurrences': sum(map(len, sources.values())),
                        'archive_document_occurrences': sum(map(len, archived.values())),
                        'source_documents_outside_suffix_contract': outside,
                        'archive_without_supported_source': [{'doc_type': key[0], 'uuid': key[1], 'occurrences': len(archived[key])}
                                                             for key in sorted(archived.keys() - sources.keys())]},
              'documents': []}
    budget = Budget(max_fields)
    documents = []
    document_bytes = 0
    try:
        for key, blocks in sorted(sources.items()):
            matches = archived.get(key, [])
            row = {'doc_type': key[0], 'uuid': key[1], 'source_occurrences': len(blocks), 'archive_occurrences': len(matches)}
            if len(blocks) != 1 or len(matches) != 1:
                row.update(comparison='missing-or-ambiguous', source_heads=[reference(block[0]) for block in blocks],
                           archive_heads=[reference(block[0]) for block in matches])
                report['blockers'].append('missing-or-ambiguous-document')
            else:
                row.update(comparison='compared', **compare_document(blocks[0], matches[0], budget))
                if any(name in row['counts'] for name in ('ambiguous-history', 'unsupported', 'source-only', 'archive-only')):
                    report['blockers'].append('record-identity-or-replay-unsupported')
            # Replace the row's final LF with the array comma, except for its first member.
            try:
                row_bytes = len(serialize_report(row)) - (not documents)
            except UnicodeEncodeError:
                # Preserve the full report's character offset in the rejection.
                serialize_report({**report, 'documents': [*documents, row]})
                raise
            if len(serialize_report(report)) + document_bytes + row_bytes > max_output_bytes:
                raise BudgetExceeded('output-byte-budget-exceeded')
            documents.append(row)
            document_bytes += row_bytes
    except BudgetExceeded as error:
        report['coverage'] = 'partial'
        report['blockers'].append(str(error))
    for path, expected in pinned.items():
        if digest(read(path)) != expected:
            raise ValueError('input changed during diagnostic')
    report['field_differences_observed_before_budget_stop'] = budget.used
    report['blockers'] = sorted(set(report['blockers']))
    if report['blockers']:
        report['state'] = 'blocked'
    report['field_differences_emitted'] = sum(
        len(document.get('head', {}).get(area + '_changes', [])) +
        sum(len(record.get(area + '_changes', [])) for record in document.get('body_records', []))
        for document in documents for area in ('shell', 'payload'))
    if len(serialize_report(report)) + document_bytes > max_output_bytes:
        documents = []
        report['field_differences_emitted'] = 0
        report['scope']['source_documents_outside_suffix_contract'] = []
        report['scope']['archive_without_supported_source'] = []
        report.update(state='blocked', coverage='partial')
        report['blockers'] = sorted(set(report['blockers'] + ['output-byte-budget-exceeded']))
        if len(serialize_report(report)) > max_output_bytes:
            raise BudgetExceeded('output-metadata-byte-budget-exceeded')
    report['documents'] = documents
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('source_root', type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--max-fields', type=int, default=30000)
    parser.add_argument('--max-output-bytes', type=int, default=8 * 1024 * 1024)
    args = parser.parse_args()
    try:
        output = safe_path(args.output, missing=True)
        result = compare(args.archive, args.source_root, max_fields=args.max_fields, max_output_bytes=args.max_output_bytes)
        output_bytes = serialize_report(result)
        if len(output_bytes) > args.max_output_bytes:
            raise BudgetExceeded('output-byte-budget-exceeded-before-write')
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open('xb') as stream:
            stream.write(output_bytes)
        print(json.dumps({'state': result['state'], 'coverage': result['coverage'], 'documents': len(result['documents']),
                          'field_differences_emitted': result['field_differences_emitted'], 'engineering_verified': False}))
        return 0 if result['coverage'] == 'complete' else 2
    except BudgetExceeded as error:
        print(json.dumps({'state': 'blocked', 'coverage': 'partial', 'reason': str(error), 'engineering_verified': False}))
        return 2
    except (ValueError, OSError, UnicodeError, KeyError, TypeError, RecursionError, zipfile.BadZipFile) as error:
        print(json.dumps({'state': 'blocked', 'coverage': 'unknown', 'reason': str(error), 'engineering_verified': False}))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
