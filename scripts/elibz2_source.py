"""Inspect an official ELIBZ2 archive without replaying history or importing it.

Reports are observations, not migration permission or authoritative store records.
Original source bytes and metadata remain separate from any instance overrides.
"""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import zipfile

from bounded_io import limited_bytes, READ_BLOCK_BYTES
from epro2_source import d_path, member_path, strict_metadata_json

MAX_ARCHIVE = 2 * 1024 * 1024
MAX_MEMBER = 16 * 1024 * 1024
MAX_TOTAL = 32 * 1024 * 1024
IDENTITY = re.compile(r'(?:[a-f0-9]{16}|[a-f0-9]{32}|[a-f0-9]{64})\Z')


def source_headers(raw):
    """Inventory repeated document headers; never select a latest/effective body."""
    try:
        text = raw.decode('utf-8-sig', errors='strict')
    except UnicodeError as exc:
        raise ValueError('Invalid library source UTF-8') from exc
    rows = text.splitlines()
    if len(rows) > 100000:
        raise ValueError('Library source record limit')
    headers, controls = [], []
    for line, row in enumerate(rows, 1):
        if not row.strip():
            continue
        if (len(row.encode('utf-8')) > 1024 * 1024 or '||' not in row
                or (not row.endswith('|') and line != len(rows))):
            raise ValueError('Unsupported library source row framing')
        left, right = (row[:-1] if row.endswith('|') else row).split('||', 1)
        shell = strict_metadata_json(left.encode('utf-8'))
        payload = strict_metadata_json(right.encode('utf-8')) if right else None
        if not isinstance(shell, dict) or not isinstance(shell.get('type'), str):
            raise ValueError('Invalid library source shell')
        if payload is not None and not isinstance(payload, dict):
            raise ValueError('Invalid library source payload')
        if shell['type'] == 'DOCHEAD':
            if (not isinstance(payload, dict) or not isinstance(payload.get('uuid'), str)
                    or not IDENTITY.fullmatch(payload['uuid']) or not isinstance(payload.get('docType'), str)):
                raise ValueError('Invalid library document identity')
            headers.append(dict(line=line, doc_type=payload['docType'], uuid=payload['uuid'],
                                header=payload, shell=shell))
        if shell['type'] in ('EDIT_HEAD', 'DELETE_DOC', 'X_NET_GROUP', 'XNET_GROUP'):
            controls.append(dict(line=line, type=shell['type']))
    if not headers:
        raise ValueError('Library source has no document headers')
    counts = Counter((h['doc_type'], h['uuid']) for h in headers)
    return dict(headers=headers, history_controls=controls,
                documents=[dict(doc_type=t, uuid=u, header_occurrences=n) for (t, u), n in sorted(counts.items())],
                history_resolution='not-run', effective_content_verified=False)


def inspect_bytes(raw):
    if not isinstance(raw, bytes) or not 1 <= len(raw) <= MAX_ARCHIVE or not raw.startswith(b'PK\x03\x04'):
        raise ValueError('Unsupported/oversized ELIBZ2 archive')
    inventory, contents, seen, total = [], {}, {}, 0
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        infos = archive.infolist()
        if not 1 <= len(infos) <= 128:
            raise ValueError('Library archive entry limit')
        for info in infos:
            name = member_path(info)
            if name.casefold() in seen:
                raise ValueError('Duplicate/case-ambiguous library archive path')
            seen[name.casefold()] = info.is_dir()
            mode = info.external_attr >> 16
            if stat.S_ISLNK(mode) or (stat.S_IFMT(mode) and not (stat.S_ISREG(mode) or stat.S_ISDIR(mode))):
                raise ValueError('Library archive special file unsupported')
            if info.flag_bits & 1 or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise ValueError('Encrypted/unsupported library archive member')
            if not 0 <= info.file_size <= MAX_MEMBER or (info.is_dir() and info.file_size):
                raise ValueError('Library archive member size limit')
            total += info.file_size
            if total > MAX_TOTAL:
                raise ValueError('Library archive expanded byte limit')
        for key in seen:
            if any(str(parent) in seen and not seen[str(parent)] for parent in PurePosixPath(key).parents):
                raise ValueError('Library archive file/directory collision')
        sources = [i.filename for i in infos if not i.is_dir() and '/' not in i.filename and i.filename.endswith('.elibu')]
        if len(sources) != 1 or not any(i.filename == 'device2.json' and not i.is_dir() for i in infos):
            raise ValueError('One root ELIBU and device2.json required')
        for info in infos:
            length, digest, chunks = 0, hashlib.sha256(), []
            keep = info.filename in (sources[0], 'device2.json')
            with archive.open(info) as stream:
                while True:
                    chunk = stream.read(min(READ_BLOCK_BYTES, info.file_size + 1 - length))
                    if not chunk:
                        break
                    length += len(chunk)
                    if length > info.file_size:
                        raise ValueError('Library archive member exceeds declared size')
                    digest.update(chunk)
                    if keep:
                        chunks.append(chunk)
            if length != info.file_size:
                raise ValueError('Library archive member size mismatch')
            inventory.append(dict(path=info.filename, bytes=length, sha256=digest.hexdigest(), crc32=info.CRC))
            if keep:
                contents[info.filename] = b''.join(chunks)
    metadata = strict_metadata_json(contents['device2.json'])
    if not isinstance(metadata, dict):
        raise ValueError('Library metadata object required')
    for key in ('devices', 'symbols', 'footprints'):
        table = metadata.get(key)
        if not isinstance(table, dict) or len(table) > 4096:
            raise ValueError('Explicit bounded library metadata tables required')
        for uuid, item in table.items():
            if not IDENTITY.fullmatch(uuid) or not isinstance(item, dict) or item.get('uuid') != uuid:
                raise ValueError('Library metadata key/UUID mismatch')
    source = source_headers(contents[sources[0]])
    available = {(d['doc_type'], d['uuid']) for d in source['documents']}
    edges, external = [], []
    for uuid, device in metadata['devices'].items():
        attrs = device.get('attributes')
        if not isinstance(attrs, dict):
            raise ValueError('Explicit library device attributes required')
        for key, table, doc_type in (('Symbol', 'symbols', 'SYMBOL'), ('Footprint', 'footprints', 'FOOTPRINT')):
            target = attrs.get(key)
            state = ('missing-reference' if key not in attrs else 'empty-reference' if target == '' else
                     'invalid-reference' if not isinstance(target, str) or not IDENTITY.fullmatch(target) else
                     'missing-metadata' if target not in metadata[table] else
                     'missing-source-header' if (doc_type, target) not in available else 'declared-reference-present')
            edges.append(dict(device_uuid=uuid, field=key, target=target, state=state,
                              metadata_pointer=f'/devices/{uuid}/attributes/{key}'))
        # Preserve additional dependencies as unresolved declarations, not optional successes.
        for key in ('3D Model', 'NGSpice Model', 'Sim Model'):
            if key in attrs:
                external.append(dict(device_uuid=uuid, field=key, value=attrs[key], state='not-resolved'))
    report = dict(schema_version=1, kind='jlceda-elibz2-source-inventory',
                  archive_sha256=hashlib.sha256(raw).hexdigest(), archive_bytes=len(raw), expanded_bytes=total,
                  entries=inventory, source_entry=sources[0], source=source, library_metadata=metadata,
                  dependency_edges=edges, additional_dependencies=external,
                  unknown_metadata_tables=sorted(set(metadata)-{'devices', 'symbols', 'footprints', 'panelLibs'}),
                  summary=dict(devices=len(metadata['devices']), symbols=len(metadata['symbols']),
                               footprints=len(metadata['footprints']), header_occurrences=len(source['headers']),
                               unresolved_known_edges=sum(e['state'] != 'declared-reference-present' for e in edges)),
                  archive_identity_verified=False, migration_ready=False, engineering_verified=False,
                  host_import='not-run', pin_pad_mapping='not-verified', dependency_closure='not-verified',
                  limits=['Metadata/header presence only; repeated documents are history, not independent/effective definitions.',
                          'No history replay, full primitive schema, dependency closure, instance override merge or pin/pad proof.',
                          'No import or design write. Use existing immutable ingestion CLI to archive original bytes and this observation.'])
    return report, contents[sources[0]]


def inspect_file(input_path, output_directory):
    requested = Path(input_path)
    if requested.is_symlink():
        raise ValueError('Input symlink unsupported')
    source, output = d_path(requested), d_path(output_directory)
    if source.suffix != '.elibz2' or not source.is_file():
        raise ValueError('Explicit ELIBZ2 regular file required')
    raw = limited_bytes(source, MAX_ARCHIVE)
    report, elibu = inspect_bytes(raw)
    if limited_bytes(source, MAX_ARCHIVE) != raw:
        raise ValueError('Library archive changed during inspection')
    output.mkdir()  # Exclusive fresh run directory; no overwrite of stored evidence.
    with (output/'source.elibu').open('xb') as stream:
        stream.write(elibu)
    with (output/'inventory.json').open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(report, stream, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(',', ':'))
        stream.write('\n')
    return dict(output=str(output), archive_sha256=report['archive_sha256'], **report['summary'], migration_ready=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', required=True)
    parser.add_argument('--output-directory', required=True)
    args = parser.parse_args()
    try:
        d_path(Path.cwd())
        print(json.dumps(dict(ok=True, **inspect_file(args.input, args.output_directory))))
    except (ValueError, OSError, zipfile.BadZipFile, RuntimeError, NotImplementedError) as exc:
        print(json.dumps(dict(ok=False, error=str(exc))))
        return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
