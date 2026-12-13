"""Bounded EPRO2 source extraction. Original bytes and archive inventory are data."""
from __future__ import annotations
import argparse
from decimal import Decimal, InvalidOperation
import hashlib
import io
import json
import math
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import zipfile
from bounded_io import limited_bytes, READ_BLOCK_BYTES

MAX_ARCHIVE = 32 * 1024 * 1024
MAX_MEMBER = 16 * 1024 * 1024
MAX_TOTAL = 128 * 1024 * 1024


def d_path(value):
    path = Path(value).resolve()
    if sys.platform == 'win32' and path.drive.upper() != 'D:':
        raise ValueError('Project path must resolve on D:')
    return path


def member_path(info):
    name = info.filename
    if info.orig_filename != name or not name or '\\' in name or name.startswith('/'):
        raise ValueError('Unsafe archive path')
    parts = name.removesuffix('/').split('/')
    for part in parts:
        if not part or part in ('.', '..') or re.search(r'[<>:"|?*\x00-\x1f]', part) or part.endswith(('.', ' ')) or re.match(r'^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)', part, re.I):
            raise ValueError('Unsafe archive path segment')
    return str(PurePosixPath(*parts))


def strict_metadata_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('Duplicate project metadata key')
            result[key] = value
        return result
    def invalid_constant(_):
        raise ValueError('Nonfinite project metadata')
    def real(lexeme):
        # Check before float conversion: overflow, integer rounding and nonzero
        # underflow must not silently alter source metadata in the inventory.
        try:
            exact = Decimal(lexeme)
            parsed = float(lexeme)
        except (ValueError, OverflowError, InvalidOperation) as exc:
            raise ValueError('Invalid project metadata number') from exc
        if not math.isfinite(parsed) or (exact != 0 and parsed == 0):
            raise ValueError('Nonfinite/underflow project metadata number')
        if exact == exact.to_integral_value() and (abs(exact) > 2**53 - 1 or Decimal.from_float(parsed) != exact):
            raise ValueError('Unsafe project metadata integer')
        # Decimal(str(...)) checks JSON round-trip value, rather than requiring
        # binary exactness (which would reject ordinary values such as 0.1).
        if Decimal(str(parsed)) != exact:
            raise ValueError('Lossy project metadata number')
        return parsed
    try:
        value = json.loads(raw.decode('utf-8-sig'), object_pairs_hook=pairs, parse_float=real, parse_constant=invalid_constant)
    except (UnicodeError, json.JSONDecodeError, RecursionError) as exc:
        raise ValueError('Invalid project metadata JSON') from exc
    stack = [(value, 0)]
    while stack:
        item, depth = stack.pop()
        if depth > 32:
            raise ValueError('Project metadata depth limit')
        if isinstance(item, dict):
            stack.extend((v, depth + 1) for v in item.values())
            stack.extend((k, depth + 1) for k in item)
        elif isinstance(item, list):
            stack.extend((v, depth + 1) for v in item)
        elif isinstance(item, str):
            try:
                item.encode('utf-8', errors='strict')
            except UnicodeError as exc:
                raise ValueError('Invalid project metadata Unicode') from exc
        elif isinstance(item, int) and not isinstance(item, bool) and abs(item) > 2**53 - 1:
            raise ValueError('Unsafe project metadata integer')
        elif isinstance(item, float) and not math.isfinite(item):
            raise ValueError('Nonfinite project metadata number')
    return value


def metadata_json(raw):
    value = strict_metadata_json(raw)
    if not isinstance(value, dict) or not isinstance(value.get('title'), str) or not value['title']:
        raise ValueError('Explicit project metadata title required')
    return value


def inspect_bytes(raw):
    if not isinstance(raw, bytes) or not 1 <= len(raw) <= MAX_ARCHIVE or not raw.startswith(b'PK\x03\x04'):
        raise ValueError('Unsupported/oversized EPRO2 archive')
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        infos = archive.infolist()
        if not 1 <= len(infos) <= 512:
            raise ValueError('Archive entry limit')
        seen, inventory, total = {}, [], 0
        for info in infos:
            path = member_path(info)
            key = path.casefold()
            if key in seen:
                raise ValueError('Duplicate/case-ambiguous archive path')
            seen[key] = info.is_dir()
            mode = info.external_attr >> 16
            if stat.S_ISLNK(mode) or (stat.S_IFMT(mode) and not (stat.S_ISREG(mode) or stat.S_ISDIR(mode))):
                raise ValueError('Archive special file unsupported')
            if info.flag_bits & 1 or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise ValueError('Encrypted/unsupported archive member')
            if info.file_size < 0 or info.file_size > MAX_MEMBER or (info.is_dir() and info.file_size != 0):
                raise ValueError('Archive member size limit')
            total += info.file_size
            if total > MAX_TOTAL:
                raise ValueError('Archive expanded byte limit')
        for key in seen:
            for parent in PurePosixPath(key).parents:
                if str(parent) in seen and not seen[str(parent)]:
                    raise ValueError('Archive file/directory collision')
        sources = [i for i in infos if not i.is_dir() and '/' not in i.filename and i.filename.endswith('.epru')]
        project = [i for i in infos if not i.is_dir() and i.filename == 'project2.json']
        if len(sources) != 1 or len(project) != 1 or project[0].file_size > 1024 * 1024:
            raise ValueError('One root EPRU and project2.json required')
        source_bytes = metadata_bytes = None
        for info in infos:
            digest, length, chunks = hashlib.sha256(), 0, []
            keep = info is sources[0] or info is project[0]
            with archive.open(info) as stream:
                while True:
                    chunk = stream.read(min(READ_BLOCK_BYTES, info.file_size + 1 - length))
                    if not chunk:
                        break
                    length += len(chunk)
                    if length > info.file_size:
                        raise ValueError('Archive member expanded beyond declared size')
                    digest.update(chunk)
                    if keep:
                        chunks.append(chunk)
            if length != info.file_size:
                raise ValueError('Archive member size mismatch')
            inventory.append(dict(path=info.filename,kind='directory' if info.is_dir() else 'file',bytes=length,
                                  sha256=digest.hexdigest(),crc32=info.CRC))
            if info is sources[0]:
                source_bytes = b''.join(chunks)
            elif info is project[0]:
                metadata_bytes = b''.join(chunks)
        if not source_bytes:
            raise ValueError('Empty EPRU source')
        metadata = metadata_json(metadata_bytes)
    report = dict(schema_version=1,kind='jlceda-epro2-source-inventory',archive_sha256=hashlib.sha256(raw).hexdigest(),
                  archive_bytes=len(raw),expanded_bytes=total,entries=inventory,project_metadata=metadata,
                  source_entry=sources[0].filename,source_sha256=hashlib.sha256(source_bytes).hexdigest(),
                  extracted_source_filename='source.epru',semantic_validation='not-run',host_verification='not-run',
                  limits=['Byte extraction only; EPRU parsing and engineering correctness are not established.',
                          'All members are hashed/CRC-read; only EPRU bytes are emitted. Images/other members remain in original archive.',
                          'Inventory is not an immutable store record. Preserve original archive and use existing ingestion/derivation CLI.'])
    return report, source_bytes


def extract_source(input_path, output_directory):
    requested = Path(input_path)
    if requested.is_symlink():
        raise ValueError('Input symlink unsupported')
    path, output = d_path(requested), d_path(output_directory)
    if path.suffix != '.epro2' or not path.is_file():
        raise ValueError('Explicit EPRO2 regular file required')
    before = path.stat()
    raw = limited_bytes(path, MAX_ARCHIVE)
    after = path.stat()
    if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns) or len(raw) != after.st_size:
        raise ValueError('Archive changed during read')
    report, source = inspect_bytes(raw)
    if limited_bytes(path, MAX_ARCHIVE) != raw:
        raise ValueError('Archive changed during inspection')
    # The directory must be new; inventory is written last. Partial I/O failures
    # leave evidence without a success promise, never overwrite an earlier run.
    output.mkdir()
    with (output/'source.epru').open('xb') as stream:
        stream.write(source)
    with (output/'inventory.json').open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(report, stream, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(',', ':'))
        stream.write('\n')
    return dict(output=str(output),source_sha256=report['source_sha256'],archive_sha256=report['archive_sha256'],
                entries=len(report['entries']),semantic_validation='not-run')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', required=True)
    parser.add_argument('--output-directory', required=True)
    args = parser.parse_args()
    try:
        d_path(Path.cwd())
        result = extract_source(args.input, args.output_directory)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (OSError, ValueError, zipfile.BadZipFile, RuntimeError) as exc:
        print(json.dumps(dict(error=str(exc)), ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
