"""Independently rebuild bounded native archive observations; no EDA execution."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re

from verify_jlceda_probe import require, same_json, strict_loads

LIMITS = dict(max_source_bytes=4194304, max_records=20000, max_documents=1024,
              max_json_depth=48, max_json_nodes=200000)
UNSUPPORTED = ['collaborative-history-replay', 'pending-revoke-and-client-overrides',
               'document-edit-and-deletion-controls', 'empty-payload-tombstones',
               'legacy-signal-alias-normalization', 'native-payload-schema-validation',
               'topology-and-physical-connectivity', 'dependency-closure',
               'official-host-open-save-reopen']
ALIASES = {'X_SIGNALS', 'X_SIGNAL_GROUP', 'X_SIGNALS_GROUP', 'X_NET_GROUP', 'X_NET'}
TYPE = re.compile(r'[A-Z][A-Z0-9_]{0,63}\Z')
UPPERCASE_PATH = Path(__file__).resolve().parents[1] / 'knowledge/config/jlceda-native-uppercase-v17.json'
UPPERCASE_SHA256 = '284ee062d00dd9f8a330ed9de97c17515132718cba13e6d24ba319c2b3ef1658'


def unicode_upper(value):
    raw = UPPERCASE_PATH.read_bytes()
    # Git can translate LF/CRLF. Pin the repository's normalized UTF-8 content.
    normalized = raw.replace(b'\r\n', b'\n')
    require(hashlib.sha256(normalized).hexdigest() == UPPERCASE_SHA256,
            'Native Unicode mapping content mismatch')
    mapping = strict_loads(normalized.decode('utf-8'))['mapping']
    return ''.join(mapping.get(str(ord(char)), char) for char in value)


def identity(value):
    require(isinstance(value, str) and 0 < len(value.encode('utf-16-le')) // 2 <= 512,
            'Bounded native identity required')
    value.encode('utf-8')
    require(not any(ord(c) < 32 or ord(c) == 127 or c == '|' for c in value),
            'Control or delimiter in native identity')
    return value


def value_text(text):
    # Check depth before the JSON decoder can recurse. Root container counts as 1.
    depth = 0
    quoted = escaped = False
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
        elif char in '{[':
            depth += 1
            require(depth <= LIMITS['max_json_depth'], 'Native JSON depth budget exceeded')
        elif char in '}]':
            depth -= 1
    require(not text.startswith('\ufeff'), 'BOM inside native JSON')
    value = strict_loads(text)
    pending = [value]
    count = 0
    while pending:
        child = pending.pop()
        count += 1
        require(count <= LIMITS['max_json_nodes'], 'Native JSON node budget exceeded')
        if isinstance(child, str):
            child.encode('utf-8')
        elif isinstance(child, (dict, list)):
            if isinstance(child, dict):
                for key in child:
                    key.encode('utf-8')
                pending.extend(child.values())
            else:
                pending.extend(child)
    return value


def object_text(text):
    value = value_text(text)
    require(isinstance(value, dict), 'Native JSON object required')
    return value


def clock(value):
    require(type(value) in (int, float) and value == int(value) and
            0 <= value <= 2**53 - 1, 'Safe nonnegative native ticket required')


def rebuild_source(source):
    return _rebuild_source_version(source, 2)


def _rebuild_source_version(source, version):
    require(type(version) is int and version in (2, 3), 'Supported native observation version required')
    require(isinstance(source, str), 'Native source must be text')
    source_bytes = source.encode('utf-8')
    require(len(source_bytes) <= LIMITS['max_source_bytes'], 'Native source limit exceeded')
    documents = []
    seen_docs = set()
    ids = set()
    normalized_ids = set()
    current = None
    position = 1 if source.startswith('\ufeff') else 0
    byte_position = 3 if position else 0
    line_number = 1
    records = first_tickets = normalized_count = tombstones = 0
    doc_types = Counter()
    atom_types = Counter()
    while position < len(source):
        records += 1
        require(records <= LIMITS['max_records'], 'Native record budget exceeded')
        newline = source.find('\n', position)
        has_lf = newline != -1
        end = newline if has_lf else len(source)
        physical = source[position:end]
        raw = physical[:-1] if has_lf and physical.endswith('\r') else physical
        require(raw and '\r' not in raw, 'Unsupported blank or bare CR record')
        boundary = raw.find('||')
        require(boundary > 0, 'Malformed native record boundary')
        outer_quote, tail = raw[:boundary], raw[boundary+2:]
        terminated = tail.endswith('|')
        require(not has_lf or terminated, 'Unsupported bare-newline recovery')
        payload_quote = tail[:-1] if terminated else tail
        require(version == 3 or bool(payload_quote), 'Empty-payload histories unsupported')
        outer = object_text(outer_quote)
        kind = outer.get('type')
        require(isinstance(kind, str) and TYPE.fullmatch(kind), 'Invalid native atom type')
        require(kind not in ALIASES | {'EDIT_HEAD', 'DELETE_DOC', 'REVOKE', 'PEND'}, 'Unsupported native control/alias')
        head = kind == 'DOCHEAD'
        require(bool(payload_quote) or kind not in {'DOCHEAD', 'META'}, 'DOCHEAD/META tombstone unsupported')
        payload = object_text(payload_quote) if payload_quote else None
        allowed = {'type', 'ticket'} if head else {'type', 'ticket', 'id', 'firstTicket'}
        require(set(outer) <= allowed, 'Unsupported native outer fields')
        if not head or 'ticket' in outer:
            clock(outer.get('ticket'))
        if 'firstTicket' in outer:
            clock(outer['firstTicket'])
            first_tickets += 1
        raw_id = normalized_id = None
        normalization = 'document-head'
        if not head:
            raw_id = identity(outer.get('id'))
            if raw_id.startswith('['):
                value = value_text(raw_id)
                require(isinstance(value, list) and len(value) >= 2 and
                        isinstance(value[0], str) and value[0] not in ALIASES and value[0] == kind,
                        'Unsupported native array identity')
            normalization = 'whole-id-uppercase' if kind in {'NET', 'RULE_SELECTOR'} else 'exact'
            normalized_id = unicode_upper(raw_id) if normalization == 'whole-id-uppercase' else raw_id
            normalized_count += int(normalization == 'whole-id-uppercase')
        record = dict(outer=outer, payload=payload, payload_state='empty' if payload is None else 'object',
                      outer_quote=outer_quote, payload_quote=payload_quote,
                      locator=dict(line=line_number, byte_start=byte_position,
                                   byte_end=byte_position+len(raw.encode('utf-8')), quote=raw),
                      raw_id=raw_id, normalized_id=normalized_id, identity_normalization=normalization)
        atom_types[kind] += 1
        if head:
            uuid = identity(payload.get('uuid'))
            doc_type = identity(payload.get('docType'))
            require(TYPE.fullmatch(doc_type), 'Invalid native document type')
            client = identity(payload.get('client'))
            require(uuid not in seen_docs, 'Repeated native document identity')
            require(len(documents) < LIMITS['max_documents'], 'Native document budget exceeded')
            seen_docs.add(uuid)
            current = dict(uuid=uuid, doc_type=doc_type, client=client, head=record, records=[])
            documents.append(current)
            ids, normalized_ids = set(), set()
            doc_types[doc_type] += 1
        else:
            require(current is not None, 'Native atom precedes DOCHEAD')
            require(raw_id not in ids and normalized_id not in normalized_ids,
                    'Repeated exact or normalized native atom identity')
            ids.add(raw_id)
            normalized_ids.add(normalized_id)
            current['records'].append(record)
            tombstones += int(payload is None)
        consumed = physical + ('\n' if has_lf else '')
        byte_position += len(consumed.encode('utf-8'))
        position = end + (1 if has_lf else 0)
        line_number += 1
    require(documents, 'Native source needs DOCHEAD')
    result = dict(schema_version=version, kind='jlceda-native-static-archive',
                profile_id='jlceda-native-static-archive-v'+str(version), state='observed',
                identity_unicode_version='17.0',
                source_text=source, source_sha256=hashlib.sha256(source_bytes).hexdigest(),
                documents=documents, summary=dict(document_count=len(documents), record_count=records,
                    atom_count=records-len(documents), first_ticket_count=first_tickets,
                    normalized_identity_count=normalized_count,
                    document_types=dict(sorted(doc_types.items())), atom_types=dict(sorted(atom_types.items()))),
                network_membership='unknown', dependency_closure='not-proven',
                host_verification='not-run', engineering_verification='not-run',
                limits=LIMITS.copy(), unsupported_features=[item for item in UNSUPPORTED
                    if version == 2 or item != 'empty-payload-tombstones'])
    if version == 3:
        result['summary'].update(tombstone_count=tombstones, live_atom_count=records-len(documents)-tombstones)
    return result


def validate_report(report):
    require(isinstance(report, dict), 'Native observation report must be object')
    expected = rebuild_source(report.get('source_text'))
    require(same_json(report, expected), 'Native report differs from independent source rebuild')
    return dict(state=expected['state'], source_sha256=expected['source_sha256'],
                summary=expected['summary'], scope='Static record observation; no host, schema or electrical acceptance')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(validate_report(strict_loads(args.report.read_bytes().decode('utf-8'))), ensure_ascii=False))


if __name__ == '__main__':
    main()
