"""Bounded EPRO2 source extraction. Original bytes and archive inventory are data."""
from __future__ import annotations
import argparse
import base64
import binascii
from collections import Counter, defaultdict
from contextlib import contextmanager
from decimal import Decimal, InvalidOperation
from functools import lru_cache
import hashlib
import io
import json
import math
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import zipfile
import zlib
from bounded_io import limited_bytes, READ_BLOCK_BYTES

MAX_ARCHIVE = 32 * 1024 * 1024
MAX_MEMBER = 16 * 1024 * 1024
MAX_TOTAL = 128 * 1024 * 1024
MAX_BROWSER_CAPTURE = 4 * 1024 * 1024
MAX_BROWSER_ARCHIVE = 768 * 1024
MAX_NATIVE_ENET = 4 * 1024 * 1024
MAX_NATIVE_SLOT_MANIFEST = 16 * 1024
MAX_REPEAT_CACHE_BYTES = 4 * 1024 * 1024
MAX_REPEAT_CACHE_ROWS = 8192
LEGACY_BROWSER_ARCHIVE = 512 * 1024
BROWSER_ARCHIVE_LIMITS = {'0.20.0': LEGACY_BROWSER_ARCHIVE, '0.21.0': LEGACY_BROWSER_ARCHIVE,
                          '0.22.0': MAX_BROWSER_ARCHIVE, '0.23.0': MAX_BROWSER_ARCHIVE,
                          '0.24.0': MAX_BROWSER_ARCHIVE, '0.25.0': MAX_BROWSER_ARCHIVE,
                          '0.26.0': MAX_BROWSER_ARCHIVE}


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
            if item.isascii():
                continue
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
                    try:
                        chunk = stream.read(min(READ_BLOCK_BYTES, info.file_size + 1 - length))
                    except zlib.error as exc:
                        raise ValueError('Invalid DEFLATE archive member') from exc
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
            member_sha256 = digest.hexdigest()
            inventory.append(dict(path=info.filename,kind='directory' if info.is_dir() else 'file',bytes=length,
                                  sha256=member_sha256,crc32=info.CRC))
            if info is sources[0]:
                source_bytes = b''.join(chunks)
                source_sha256 = member_sha256
            elif info is project[0]:
                metadata_bytes = b''.join(chunks)
        if not source_bytes:
            raise ValueError('Empty EPRU source')
        metadata = metadata_json(metadata_bytes)
    report = dict(schema_version=1,kind='jlceda-epro2-source-inventory',archive_sha256=hashlib.sha256(raw).hexdigest(),
                  archive_bytes=len(raw),expanded_bytes=total,entries=inventory,project_metadata=metadata,
                  source_entry=sources[0].filename,source_sha256=source_sha256,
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


def _require_shape(value, keys):
    if not isinstance(value, dict) or value.keys() != keys:
        raise ValueError('Unexpected browser capture fields')


def _artifact_digest(raw, stamp, limit):
    return (type(stamp['bytes']) is int and stamp['bytes'] == len(raw)
            and 0 < len(raw) <= limit and stamp['sha256'] == hashlib.sha256(raw).hexdigest())


def decode_browser_artifact(encoded, stamp, limit):
    _require_shape(stamp, {'bytes', 'sha256'})
    if not isinstance(encoded, str) or not 1 <= len(encoded) <= ((limit + 2) // 3) * 4:
        raise ValueError('Invalid encoded browser artifact size')
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError('Invalid browser artifact encoding') from exc
    if base64.b64encode(data).decode('ascii') != encoded or not _artifact_digest(data, stamp, limit):
        raise ValueError('Browser artifact byte digest mismatch')
    return data


def decode_browser_artifact_pair(capture, receipt, before, after, limit):
    first_stamp, second_stamp = receipt[before], receipt[after]
    first = decode_browser_artifact(capture[before], first_stamp, limit)
    if capture[after] != capture[before]:
        return first, decode_browser_artifact(capture[after], second_stamp, limit)
    # Identical canonical text has the same bytes. The second stamp is still
    # checked independently against the verified length and digest.
    _require_shape(second_stamp, {'bytes', 'sha256'})
    if (type(second_stamp['bytes']) is not int or second_stamp['bytes'] != len(first)
            or second_stamp['sha256'] != first_stamp['sha256']):
        raise ValueError('Browser artifact byte digest mismatch')
    return first, first


def _archive_page_uids(docs):
    """Collect direct UID declarations without retaining parsed EPRU rows."""
    from audit_jlceda_archive_body import TOMBSTONE
    from compare_jlceda_archive_records import record_key, unsupported_shell

    uid_pages, ambiguous = defaultdict(set), set()
    pages = []
    document_counts = Counter(uuid for _, uuid in docs)
    for (kind, page), occurrences in docs.items():
        if kind != 'SCH_PAGE':
            continue
        if len(occurrences) != 1 or document_counts[page] != 1:
            return {'state': 'ambiguous-archive-page'}
        components, claims = set(), defaultdict(list)
        rows = occurrences[0]
        if not valid_browser_id(page) or 'id' in rows[0][1] or unsupported_shell(rows[0][1]):
            return {'state': 'unsupported-archive-record'}
        atom_keys = set()
        for _, head, body in rows[1:]:
            key, issue = record_key({'shell': head})
            if issue or unsupported_shell(head) or (body is not TOMBSTONE and not isinstance(body, dict)):
                return {'state': 'unsupported-archive-record'}
            if key in atom_keys:
                return {'state': 'ambiguous-archive-record'}
            atom_keys.add(key)
            if body is TOMBSTONE:
                continue
            if head['type'] == 'COMPONENT':
                embedded = body.get('attrs', {})
                if not valid_browser_field(head['id']) or not isinstance(embedded, dict) or 'Unique ID' in embedded:
                    return {'state': 'unsupported-archive-record'}
                components.add(head['id'])
            elif head['type'] == 'ATTR' and body.get('key') == 'Unique ID':
                if not valid_browser_field(head['id']):
                    return {'state': 'unsupported-archive-record'}
                parent = body.get('parentId')
                claims[parent if isinstance(parent, str) else None].append(body.get('value'))
        declared = set()
        unbound = conflicts = 0
        for parent in claims.keys() - components:
            ambiguous.update(value for value in claims[parent] if valid_browser_field(value))
        for atom in components:
            values = claims.get(atom, ())
            valid = {value for value in values if valid_browser_field(value)}
            if not valid:
                unbound += 1
            elif len(values) != 1:
                conflicts += 1
                ambiguous.update(valid)
            else:
                declared.update(valid)
        for uid in declared:
            uid_pages[uid].add(page)
        pages.append((page, len(components), unbound, conflicts, declared))

    return {'state': 'exact-uid-key-census', 'pages': pages, 'locations': uid_pages, 'ambiguous': ambiguous}


def _enet_uid_keys(enet):
    if enet.get('version') != '2.0.0':
        return None, 'unsupported-enet-version'
    keys = enet['components']
    for uid, component in keys.items():
        props = component.get('props') if isinstance(component, dict) else None
        if not valid_browser_field(uid) or not isinstance(props, dict) or props.get('Unique ID', uid) != uid:
            return None, 'invalid-enet-identity'
    return set(keys), None


def _match_page_uids(index, keys, active_page):
    if index['state'] != 'exact-uid-key-census':
        return {'state': index['state']}
    pages = [{'active': page == active_page, 'components': components,
              'without_direct_uid': unbound, 'with_ambiguous_uid': conflicts,
              'direct_uid_keys': len(declared), 'keys_missing_in_export': len(declared - keys)}
             for page, components, unbound, conflicts, declared in index['pages']]

    matches = dict(active_page=0, other_page=0, ambiguous=0, not_located=0)
    for uid in keys:
        locations = index['locations'].get(uid, ())
        if uid in index['ambiguous'] or len(locations) > 1:
            matches['ambiguous'] += 1
        elif not locations:
            matches['not_located'] += 1
        elif active_page in locations:
            matches['active_page'] += 1
        else:
            matches['other_page'] += 1
    return {'state': 'exact-uid-key-census', 'pages': pages, 'export_keys': matches}


def _page_uid_observation(docs, enet, active_page):
    """Count exact direct UID key declarations. Do not deduce a pin or page scope."""
    keys, error = _enet_uid_keys(enet)
    return {'state': error} if error else _match_page_uids(_archive_page_uids(docs), keys, active_page)


def valid_browser_id(value):
    return isinstance(value, str) and re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', value) is not None


def valid_browser_field(value, allow_empty=False):
    return (isinstance(value, str) and (allow_empty or re.search(r'[^\s\ufeff]', value) is not None)
            and not re.search(r'[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]', value)
            and len(value.encode('utf-16-le')) <= 256)


def _check_archive_project(report, expected_project, *, required=False):
    metadata = report['project_metadata']
    if (required or 'uuid' in metadata) and metadata.get('uuid') != expected_project:
        raise ValueError('Unexpected archive project identity')


def _inspect_browser_capture(raw, *, inspect_archive=inspect_bytes, parse_documents=None):
    """Check the supplied bytes and archive members without asserting their origin."""
    if parse_documents is None:
        from audit_jlceda_archive_body import _documents
        parse_documents = _documents

    if not 1 <= len(raw) <= MAX_BROWSER_CAPTURE:
        raise ValueError('Browser capture exceeds byte budget')
    capture = strict_metadata_json(raw)
    _require_shape(capture, {'kind', 'schema_version', 'receipt', 'enet', 'archive_before', 'archive_after'})
    if capture['kind'] != 'eda-browser-archive-netlist-capture' or type(capture['schema_version']) is not int or capture['schema_version'] != 1:
        raise ValueError('Unsupported browser capture')
    receipt = capture['receipt']
    fixed = {
        'schema_version': 1, 'kind': 'eda-browser-online-context',
        'origin_authority': 'unknown', 'revision_authority': 'unknown', 'fresh_readback': 'not-run',
        'design_write': 'not-run', 'project_export': 'paired-digests', 'engineering_verified': False,
        'state': 'archive-netlist-candidate', 'reason': None, 'design_wide_coverage': 'unverified',
    }
    _require_shape(receipt, fixed.keys() | {'extension_version', 'context', 'project_modified_at', 'archive_before',
                                          'archive_after', 'archive_byte_state', 'schematic_netlist'})
    version = receipt['extension_version']
    if not isinstance(version, str) or version not in BROWSER_ARCHIVE_LIMITS or any(
        type(receipt[k]) is not type(v) or receipt[k] != v for k, v in fixed.items()
    ):
        raise ValueError('Unsupported browser receipt state')
    scope = receipt['context']
    _require_shape(scope, {'project_id', 'page_id', 'tab_id', 'document_type'})
    project, page, tab = (scope[k] for k in ('project_id', 'page_id', 'tab_id'))
    if (type(scope['document_type']) is not int or scope['document_type'] != 1 or not valid_browser_id(project)
            or not valid_browser_id(page) or not (valid_browser_id(tab) or tab == page + '@' + project)):
        raise ValueError('Invalid browser page identity')
    modified_at = receipt['project_modified_at']
    if modified_at is not None and not valid_browser_field(modified_at):
        raise ValueError('Invalid browser modification timestamp')
    net_stamp = receipt['schematic_netlist']
    _require_shape(net_stamp, {'api', 'bytes', 'format', 'samples', 'sha256'})
    if (net_stamp['api'] not in ('sch_Netlist.getNetlist', 'sch_ManufactureData.getNetlistFile')
            or net_stamp['format'] != 'JLCEDA' or type(net_stamp['samples']) is not int or net_stamp['samples'] != 2
            or not isinstance(capture['enet'], str)):
        raise ValueError('Unsupported ENET observation')
    enet_bytes = capture['enet'].encode('utf-8')
    if not _artifact_digest(enet_bytes, net_stamp, 1024 * 1024):
        raise ValueError('ENET byte digest mismatch')
    enet = strict_metadata_json(enet_bytes)
    if not isinstance(enet, dict) or enet.get('projectId') != project or not isinstance(enet.get('components'), dict):
        raise ValueError('ENET project identity or components missing')

    archives = decode_browser_artifact_pair(capture, receipt, 'archive_before', 'archive_after',
                                           BROWSER_ARCHIVE_LIMITS[version])
    byte_state = 'same-bytes' if archives[0] == archives[1] else 'different-bytes'
    if receipt['archive_byte_state'] != byte_state:
        raise ValueError('Archive byte state mismatch')
    before, before_source = inspect_archive(archives[0])
    _check_archive_project(before, project)
    prior = parse_documents(before_source)
    if byte_state == 'same-bytes':
        after, later = before, prior
    else:
        after, after_source = inspect_archive(archives[1])
        _check_archive_project(after, project)
        later = prior if after_source == before_source else parse_documents(after_source)
    one, two = ({v['path']: v for v in report['entries']} for report in (before, after))
    deltas = {'missing_after': len(one.keys() - two.keys()), 'added_after': len(two.keys() - one.keys()),
              'changed': sum(one[key] != two[key] for key in one.keys() & two.keys())}
    occurrences = [len(docs.get(('SCH_PAGE', page), ())) for docs in (prior, later)]
    state = 'candidate-checked' if not any(deltas.values()) and occurrences == [1, 1] else 'blocked'
    report = {
        'schema_version': 1, 'kind': 'jlceda-browser-archive-netlist-check', 'state': state,
        'capture_sha256': hashlib.sha256(raw).hexdigest(),
        'archive_byte_state': byte_state,
        'archive_member_deltas': deltas,
        'archive_member_counts': [len(one), len(two)],
        'active_page_occurrences': occurrences,
        'page_uid_observation': (_page_uid_observation(prior, enet, page) if state == 'candidate-checked'
                                 else {'state': 'unstable-archive-or-active-page'}),
        'schematic_netlist': dict(net_stamp, components=len(enet['components'])),
        'archive_before': receipt['archive_before'], 'archive_after': receipt['archive_after'],
        'host_authenticated': False, 'common_revision': 'unknown', 'design_wide_coverage': 'unverified',
        'engineering_verified': False,
    }
    evidence = {
        'project_uuid': project, 'active_page': page, 'extension_version': receipt['extension_version'],
        'capture_sha256': report['capture_sha256'], 'enet_sha256': net_stamp['sha256'], 'enet': capture['enet'],
    }
    return report, evidence, one, prior


def inspect_browser_capture(raw):
    report, _, _, _ = _inspect_browser_capture(raw)
    return report


def _read_browser_capture(file):
    requested = Path(file)
    if requested.is_symlink():
        raise ValueError('Input symlink unsupported')
    path = d_path(requested)
    if not path.is_file():
        raise ValueError('Explicit browser capture file required')
    return path, limited_bytes(path, MAX_BROWSER_CAPTURE)


def _unchanged_capture(path, raw):
    if limited_bytes(path, MAX_BROWSER_CAPTURE) != raw:
        raise ValueError('Browser capture changed during inspection')


def _archive_inventory_digest(inventory):
    serialized = json.dumps([inventory[path] for path in sorted(inventory)], sort_keys=True,
                            ensure_ascii=True, separators=(',', ':')).encode('ascii')
    return hashlib.sha256(serialized).hexdigest()


def _browser_scope_pipe(files):
    from audit_jlceda_archive_body import _documents

    # The calling CLI captures raw ENET over stdout. Verify the whole matrix
    # before emitting anything, including inputs inspected first.
    captures = [_read_browser_capture(file) for file in files]
    if len({str(path).casefold() for path, _ in captures}) != len(captures):
        raise ValueError('Distinct browser capture files required')
    # Cache exact bytes only after each receipt's independent stamp checks.
    inspect_archive = lru_cache(maxsize=2)(inspect_bytes)
    parse_documents = lru_cache(maxsize=1)(_documents)
    rows = []
    for _, raw in captures:
        report, evidence, inventory, _ = _inspect_browser_capture(raw, inspect_archive=inspect_archive,
                                                                parse_documents=parse_documents)
        if report['state'] != 'candidate-checked':
            raise ValueError('Unstable browser archive or active page')
        rows.append(dict(evidence, archive_inventory_sha256=_archive_inventory_digest(inventory)))
    for path, raw in captures:
        _unchanged_capture(path, raw)
    return rows


def _unique_archive_document(documents, kind, uuid, error='Expected document must occur once in the archive'):
    matches = documents.get((kind, uuid), ())
    if len(matches) != 1 or sum(len(rows) for (_, key), rows in documents.items() if uuid == key) != 1:
        raise ValueError(error)
    return matches[0]


def _checked_saved_bodies(documents, expected_page, expected_pcb, *, native=False, projected=()):
    from audit_jlceda_archive_body import TOMBSTONE, _payload_rows
    from compare_jlceda_archive_records import record_key, unsupported_shell

    error = ('Expected schematic and PCB must each occur once in the native archive' if native
             else 'Expected schematic and PCB must each occur once in the browser archive')

    def checked_body(kind, uuid):
        document = _unique_archive_document(documents, kind, uuid, error)
        # Canonicalization also rejects non-finite numbers in selected records.
        body = _payload_rows(document)
        # Split projection has already checked the META and active body records.
        if kind in projected:
            return body, True
        record_ids = set()
        for _, shell, payload in document[1:]:
            record_id, issue = record_key({'shell': shell})
            if (issue or record_id in record_ids or unsupported_shell(shell)
                    or (payload is not TOMBSTONE and not isinstance(payload, dict))):
                return body, False
            record_ids.add(record_id)
        return body, True

    return checked_body('SCH_PAGE', expected_page), checked_body('PCB', expected_pcb)


def _saved_document_digests(documents, expected_page, expected_pcb, *, native=False, projected=()):
    def payload_digest(rows):
        data = json.dumps(rows, ensure_ascii=True, separators=(',', ':')).encode('ascii')
        return hashlib.sha256(data).hexdigest()

    def document_digests(body, supported):
        body_digest = payload_digest(body)
        if not supported:
            return body_digest, None
        live_body = [row for row in body if row[1] != '' and (not native or row[0] != 'META')]
        if native:
            # Reordering existing objects alone does not distinguish native node content.
            return body_digest, payload_digest(sorted(live_body))
        return body_digest, body_digest if len(live_body) == len(body) else payload_digest(live_body)

    schematic, pcb = _checked_saved_bodies(documents, expected_page, expected_pcb, native=native, projected=projected)
    schematic_digest, schematic_live = document_digests(*schematic)
    pcb_digest, pcb_live = document_digests(*pcb)
    return ({'schematic_payload_sha256': schematic_digest, 'pcb_payload_sha256': pcb_digest},
            (schematic_live, pcb_live))


def _browser_saved_node_control(files, expected_project, expected_page, expected_pcb):
    """Compare four probe observations; positions do not authenticate saved nodes."""
    from audit_jlceda_archive_body import _documents

    if len(files) != 4 or not all(map(valid_browser_id, (expected_project, expected_page, expected_pcb))):
        raise ValueError('Four captures and explicit expected project, schematic and PCB IDs required')
    captures = [_read_browser_capture(file) for file in files]
    if len({str(path).casefold() for path, _ in captures}) != 4:
        raise ValueError('Distinct browser capture files required')

    inspect_archive = lru_cache(maxsize=2)(inspect_bytes)
    parse_documents = lru_cache(maxsize=1)(_documents)
    rows, live_payloads = [], []
    board = None
    for _, raw in captures:
        report, evidence, inventory, documents = _inspect_browser_capture(
            raw, inspect_archive=inspect_archive, parse_documents=parse_documents)
        if report['state'] != 'candidate-checked':
            raise ValueError('Unstable browser archive or active page')
        if (evidence['project_uuid'], evidence['active_page']) != (expected_project, expected_page):
            raise ValueError('Browser capture does not match the expected project and active page')
        if rows and evidence['extension_version'] != rows[0]['extension_version']:
            raise ValueError('Browser captures must use the same extension version')
        digests, live = _saved_document_digests(documents, expected_page, expected_pcb)
        archive_board = _archive_board(documents, expected_page, expected_pcb, browser=True)
        if board is not None and archive_board != board:
            raise ValueError('Browser archive board changed between observations')
        board = archive_board
        live_payloads.append(live)
        rows.append({
            'extension_version': evidence['extension_version'],
            'capture_sha256': report['capture_sha256'], 'archive_before': report['archive_before'],
            'archive_after': report['archive_after'], 'inventory': inventory,
            'archive_inventory_sha256': _archive_inventory_digest(inventory),
            'enet_sha256': evidence['enet_sha256'], 'enet_api': report['schematic_netlist']['api'],
            **digests,
        })

    for path, raw in captures:
        _unchanged_capture(path, raw)

    return dict(_compare_saved_node_content(rows, live_payloads, browser=True),
                archive_board_link='matching-declarations')


def _archive_board(documents, page, pcb, *, browser=False, select=_unique_archive_document):
    from compare_jlceda_archive_records import unsupported_shell

    origin = 'browser' if browser else 'native'

    def stable_document(kind, uuid):
        document = select(documents, kind, uuid)
        for _, shell, _ in document[1:]:
            # The browser content comparison already reports unsupported selected
            # design records. Validate the board declaration here in all cases.
            if (browser and kind in ('SCH_PAGE', 'PCB')
                    and shell['type'] != 'META' and shell.get('id') != 'META'):
                continue
            if unsupported_shell(shell):
                raise ValueError(f'Unsupported record in {origin} archive board link')
        return document

    def link(kind, uuid, key):
        document = stable_document(kind, uuid)
        meta = [(shell, data) for _, shell, data in document[1:]
                if shell['type'] == 'META' or shell.get('id') == 'META']
        if (len(meta) != 1 or (meta[0][0]['type'], meta[0][0].get('id')) != ('META', 'META')
                or not isinstance(meta[0][1], dict) or not valid_browser_id(meta[0][1].get(key))):
            raise ValueError('Missing, invalid or ambiguous archive board link')
        return meta[0][1][key]

    board = link('SCH', link('SCH_PAGE', page, 'schematic'), 'board')
    if link('PCB', pcb, 'board') != board:
        raise ValueError(f'{origin.capitalize()} archive schematic and PCB belong to different boards')
    stable_document('BOARD', board)
    return board


def _split_archive_document(source, kind, groups):
    """Project one observed export shape without replaying general EPRU history."""
    from audit_jlceda_archive_body import _canonical
    from compare_jlceda_archive_records import record_key, unsupported_shell

    error = 'Unsupported split archive document'
    if kind not in ('SCH', 'SCH_PAGE', 'PCB') or len(groups) != (2 if kind == 'SCH' else 3):
        raise ValueError(error)
    registry, declaration = groups[:2]
    if len(registry) != 1 or len(declaration) != 2:
        raise ValueError(error)
    prefix = b'\n'.join(row[0] for row in (*registry, *declaration))
    # The declaration triplet is consecutive. The body can follow other
    # documents (a FONT document intervenes in the 4.1.148 PCB1 export).
    if not (source.startswith(prefix + b'\n') or b'\n' + prefix + b'\n' in source
            or source == prefix or source.endswith(b'\n' + prefix)):
        raise ValueError(error)
    _, registry_shell, head = registry[0]
    _, declaration_shell, declaration_head = declaration[0]
    _, meta_shell, meta = declaration[1]
    ticket = registry_shell.get('ticket')
    if (type(ticket) is not int or not 1 <= ticket <= 2**53 - 3
            or registry_shell != {'type': 'DOCHEAD', 'ticket': ticket}
            or declaration_shell != {'type': 'DOCHEAD', 'ticket': ticket + 1}
            or meta_shell != {'type': 'META', 'id': 'META', 'ticket': ticket + 2}
            or type(declaration_shell.get('ticket')) is not int or type(meta_shell.get('ticket')) is not int
            or not isinstance(meta, dict) or _canonical(head) != _canonical(declaration_head)):
        raise ValueError(error)
    expected = {'client', 'docType', 'editVersion', 'updateTime', 'uuid', 'version'}
    if (set(head) - {'user'} != expected or not valid_browser_id(head['client'])
            or not isinstance(head['editVersion'], str)
            or not re.fullmatch(r'4\.1\.\d+(?:\.[A-Za-z0-9_-]+)?', head['editVersion'])
            or type(head['updateTime']) is not int or not 1 <= head['updateTime'] <= 2**53 - 1
            or not isinstance(head['version'], str) or head['version'] != str(head['updateTime'])):
        raise ValueError(error)
    if kind == 'SCH':
        return declaration, []

    body = groups[2]
    _, body_shell, body_head = body[0]
    body_identity = dict(body_head, client=head['client'])
    if (body_shell != {'type': 'DOCHEAD'} or not valid_browser_id(body_head.get('client'))
            or body_head['client'] == head['client'] or _canonical(body_identity) != _canonical(head)
            or len(body) < 2 or (body[1][1].get('type'), body[1][1].get('id')) != ('CANVAS', 'CANVAS')):
        raise ValueError(error)

    records, replaced, superseded_tickets, superseded = {}, set(), set(), []
    for position, row in enumerate(body[1:], start=1):
        line, shell, payload = row
        key, issue = record_key({'shell': shell})
        if (set(shell) != {'type', 'id', 'ticket'} or type(shell['ticket']) is not int
                or shell['ticket'] != position or unsupported_shell(shell) or issue
                or not isinstance(payload, dict) or 'META' in (shell['type'], shell['id'])):
            raise ValueError('Unsupported split archive body record')
        previous = records.get(key)
        if previous is not None:
            layer = json.loads(key.removeprefix('array:')) if key.startswith('array:') else None
            if (kind != 'PCB' or key in replaced or (previous[1]['type'], shell['type']) != ('LAYER', 'LAYER')
                    or not isinstance(layer, list) or len(layer) != 2 or layer[0] != 'LAYER'
                    or type(layer[1]) is not int or layer[1] < 0):
                raise ValueError('Ambiguous split archive body record')
            replaced.add(key)
            previous_ticket = previous[1]['ticket']
            superseded_tickets.add(previous_ticket)
            superseded.append({'superseded_ticket': previous_ticket, 'selected_ticket': position,
                               'superseded_row_sha256': hashlib.sha256(previous[0]).hexdigest(),
                               'selected_row_sha256': hashlib.sha256(line).hexdigest()})
        records[key] = row
    active = (row for row in body[1:] if row[1]['ticket'] not in superseded_tickets)
    return [*declaration, *active], superseded


def _native_archive_documents(source, page, pcb):
    from audit_jlceda_archive_body import _documents

    documents = _documents(source)
    shapes, superseded = {}, []

    def select(docs, kind, uuid):
        groups = docs.get((kind, uuid), ())
        if len(groups) <= 1 or any(other_uuid == uuid and other_kind != kind for other_kind, other_uuid in docs):
            return _unique_archive_document(docs, kind, uuid)
        selected, discarded = _split_archive_document(source, kind, groups)
        docs[(kind, uuid)] = [selected]
        shapes[kind] = len(groups)
        superseded.extend(discarded)
        return selected

    board = _archive_board(documents, page, pcb, select=select)
    projection = {'documents': shapes, 'superseded_pcb_layers': superseded} if shapes else None
    return board, documents, projection


def _native_archive_design(source, page, pcb):
    board, documents, projection = _native_archive_documents(source, page, pcb)
    digests, live = _saved_document_digests(
        documents, page, pcb, native=True, projected=projection['documents'] if projection else (),
    )
    return board, digests, live, documents, projection


def _inspect_saved_archive(file, expected_project, expected_page, expected_pcb):
    from compare_jlceda_archive_records import read, safe_path

    path = safe_path(file)
    report, source = inspect_bytes(read(path, MAX_ARCHIVE))
    _check_archive_project(report, expected_project, required=True)
    _, digests, live, _, projection = _native_archive_design(source, expected_page, expected_pcb)
    stamp = {'bytes': report['archive_bytes'], 'sha256': report['archive_sha256']}
    if not _artifact_digest(read(path, MAX_ARCHIVE), stamp, MAX_ARCHIVE):
        raise ValueError('Native input changed during inspection')
    return {
        'schema_version': 1, 'kind': 'jlceda-saved-archive-inspection',
        'state': 'blocked' if None in live else 'candidate-checked',
        'archive': stamp, 'source_sha256': report['source_sha256'], 'archive_board_link': 'matching-declarations',
        'archive_projection': projection, **digests,
        'revision_authority': 'unknown', 'fresh_readback': 'not-verified', 'engineering_verified': False,
    }


def _native_enet_document(raw, expected_project):
    decoded = strict_metadata_json(raw)
    if (not isinstance(decoded, dict) or decoded.get('version') != '2.0.0'
            or decoded.get('projectId') != expected_project or not isinstance(decoded.get('components'), dict)):
        raise ValueError('Unexpected native ENET project, version or components')
    pins_observed = False
    for uid, item in decoded['components'].items():
        if not uid or not isinstance(item, dict) or not isinstance(item.get('props'), dict) or not isinstance(item.get('pinInfoMap'), dict):
            raise ValueError('Invalid native ENET component')
        if item['props'].get('Unique ID', uid) != uid:
            raise ValueError('Native ENET component ID mismatch')
        for number, pin in item['pinInfoMap'].items():
            if (not number or not isinstance(pin, dict) or pin.get('number') != number
                    or not isinstance(pin.get('name'), str) or not isinstance(pin.get('net'), str)):
                raise ValueError('Invalid native ENET pin')
            pins_observed = True
    if not pins_observed:
        raise ValueError('Native ENET has no observed pins')
    return decoded


class NativeSavedNodeInputError(ValueError):
    def __init__(self, message, slot, artifact, phase):
        super().__init__(message)
        self.location = dict(capture_slot=slot, artifact=artifact, phase=phase)


@contextmanager
def _native_input_location(slot, artifact, phase):
    try:
        yield
    except (OSError, ValueError, zipfile.BadZipFile, EOFError, RuntimeError) as exc:
        if isinstance(exc, OSError):
            message = 'Cannot access native input file'
        elif isinstance(exc, (zipfile.BadZipFile, EOFError)):
            message = 'Invalid or truncated EPRO2 archive'
        elif isinstance(exc, UnicodeError):
            message = 'Invalid native input text encoding'
        elif isinstance(exc, RuntimeError):
            message = 'Native input validation failed'
        else:
            message = str(exc)
        raise NativeSavedNodeInputError(message, slot, artifact, phase) from exc


def _native_slot_manifest(raw, expected, slots, inputs):
    try:
        manifest = strict_metadata_json(raw)
    except ValueError as exc:
        raise ValueError('Invalid native slot manifest JSON') from exc
    fields = ('project_id', 'page_id', 'pcb_id')
    if not isinstance(manifest, dict) or manifest.keys() != {*fields, 'schema_version', 'slots'}:
        raise ValueError('Invalid native slot manifest fields')
    if type(manifest['schema_version']) is not int or manifest['schema_version'] != 1:
        raise ValueError('Unsupported native slot manifest schema version')
    if tuple(manifest[field] for field in fields) != expected:
        raise ValueError('Native slot manifest IDs differ from expected IDs')
    entries = manifest['slots']
    if not isinstance(entries, dict) or entries.keys() != set(slots):
        raise ValueError('Invalid native slot manifest slots')
    for slot, entry in entries.items():
        with _native_input_location(slot, 'manifest', 'validate'):
            if (not isinstance(entry, dict) or entry.keys() != {'node_id', 'artifacts'}
                    or not valid_browser_id(entry['node_id'])):
                raise ValueError('Invalid native manifest slot entry')
            artifacts = entry['artifacts']
            if not isinstance(artifacts, dict) or artifacts.keys() != inputs.keys():
                raise ValueError('Invalid native manifest artifact set')
        for artifact, stamp in artifacts.items():
            with _native_input_location(slot, artifact, 'manifest'):
                if (not isinstance(stamp, dict) or stamp.keys() != {'bytes', 'sha256'}
                        or type(stamp['bytes']) is not int or not 0 < stamp['bytes'] <= inputs[artifact][1]
                        or not isinstance(stamp['sha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', stamp['sha256'])):
                    raise ValueError('Invalid native manifest artifact stamp')
    a_first, a_reopen, b_first, b_reopen = (entries[slot]['node_id'] for slot in slots)
    if a_first != a_reopen or b_first != b_reopen or a_first == b_first:
        raise ValueError('Native manifest node IDs must match on reopen and differ between A and B')
    return entries


def _full_source_repeat_digest(source, replay_cache=None):
    import re
    from audit_jlceda_archive_body import TOMBSTONE, _documents

    class FloatToken:
        def __init__(self, text):
            self.text = text

    def exact(value):
        if isinstance(value, FloatToken):
            return ('number-token', value.text)
        if isinstance(value, dict):
            return ('object', sorted((key, exact(item)) for key, item in value.items()))
        if isinstance(value, list):
            return ('array', [exact(item) for item in value])
        return ('scalar', value)

    previous = replay_cache.get('rows', {}) if replay_cache is not None else {}
    documents = _documents(source, parse_float=FloatToken, cached_body_rows=previous)
    # Bound retained source bytes and per-row overhead. Only one successful
    # source survives the call. Normalized values never escape the control.
    retain = replay_cache is not None and len(source) <= MAX_REPEAT_CACHE_BYTES
    current = {}
    ordered = []
    for key, occurrences in sorted(documents.items()):
        normalized = []
        for records in occurrences:
            rows = []
            for line, shell, payload in records:
                if shell is None:
                    row_value = previous[line]
                elif shell['type'] == 'DOCHEAD' and 'client' in payload:
                    client = payload['client']
                    if type(client) is not str or not re.fullmatch(r'[0-9a-f]{16}', client):
                        raise ValueError('Invalid DOCHEAD client for observation-v1')
                    payload = dict(payload)
                    del payload['client']
                    row_value = (exact(shell), 'dochead-with-client', exact(payload))
                else:
                    row_value = (exact(shell), 'tombstone' if payload is TOMBSTONE else 'payload',
                                 None if payload is TOMBSTONE else exact(payload))
                rows.append(row_value)
                if retain and (shell is None or shell['type'] != 'DOCHEAD'):
                    current[line] = row_value
                    if len(current) > MAX_REPEAT_CACHE_ROWS:
                        retain = False
                        current.clear()
            normalized.append(rows)
        ordered.append((key, normalized))
    # Strict JSON and exact() build acyclic containers, including reused rows.
    encoded = json.dumps(ordered, sort_keys=True, ensure_ascii=True, allow_nan=False,
                         check_circular=False, separators=(',', ':'))
    digest = hashlib.sha256(encoded.encode('ascii')).hexdigest()
    if replay_cache is not None:
        replay_cache['rows'] = current
    return digest


def _native_saved_node_control(files, expected_project, expected_page, expected_pcb, *,
                               pcb_evidence=None, native_slot_manifest=None, observation_v1=False):
    """Check supplied original bytes without assigning a producer or revision."""
    from compare_jlceda_archive_records import read, safe_path

    if (len(files) != 8 or not all(map(valid_browser_id, (expected_project, expected_page, expected_pcb)))
            or expected_page == expected_pcb):
        raise ValueError('Four archive/ENET pairs and explicit expected project, schematic and PCB IDs required')
    slots = ('a-first', 'a-reopen', 'b-first', 'b-reopen')
    inputs = {'archive': (files[::2], MAX_ARCHIVE), 'enet': (files[1::2], MAX_NATIVE_ENET)}
    if pcb_evidence is not None:
        from ipc356_source import parse_ipc356
        from ipc_pad_capture import (MAX_IPC_BYTES, _archive_pad_declarations, _archive_pad_report,
                                     _enet_pad_evidence, _native_ipc_pad_report, _typed_pad_rows)

        if len(pcb_evidence) != 8:
            raise ValueError('Four IPC/typed pad pairs required')
        inputs.update({'ipc': (pcb_evidence[::2], MAX_IPC_BYTES),
                       'typed-pads': (pcb_evidence[1::2], MAX_BROWSER_CAPTURE)})
    paths = {}
    for index, slot in enumerate(slots):
        for artifact, (filenames, _) in inputs.items():
            with _native_input_location(slot, artifact, 'read'):
                paths[slot, artifact] = safe_path(filenames[index])
    manifest_path = manifest_raw = manifest_slots = None
    if native_slot_manifest is not None:
        if pcb_evidence is None:
            raise ValueError('Native slot manifest requires IPC and typed pad evidence')
        with _native_input_location(None, 'manifest', 'read'):
            manifest_path = safe_path(native_slot_manifest)
            manifest_raw = read(manifest_path, MAX_NATIVE_SLOT_MANIFEST)
        with _native_input_location(None, 'manifest', 'validate'):
            manifest_slots = _native_slot_manifest(
                manifest_raw, (expected_project, expected_page, expected_pcb), slots, inputs,
            )
    if len({str(path).casefold() for path in paths.values()}) != len(paths):
        raise ValueError('Distinct native input files required')

    repeat_cache = {}

    @lru_cache(maxsize=1)
    def inspect_design(source):
        # Different ZIP containers can carry the same EPRU.
        board, digests, live, documents, projection = _native_archive_design(source, expected_page, expected_pcb)
        pad_declarations = None
        if pcb_evidence is not None and None not in live:
            pad_declarations = _archive_pad_declarations(documents[('PCB', expected_pcb)][0])
        if observation_v1:
            digests = dict(digests, full_source_repeat_sha256=_full_source_repeat_digest(source, repeat_cache))
        return board, digests, live, _archive_page_uids(documents), projection, pad_declarations

    rows, live_payloads, reads = [], [], []
    board = None
    previous_archive = previous_enet = None
    for slot in slots:
        originals = {}
        for artifact, (_, limit) in inputs.items():
            with _native_input_location(slot, artifact, 'read'):
                originals[artifact] = read(paths[slot, artifact], limit)
        archive, enet = (originals[k] for k in ('archive', 'enet'))
        with _native_input_location(slot, 'enet', 'validate'):
            if enet != previous_enet:
                enet_document = _native_enet_document(enet, expected_project)
                keys, uid_error = _enet_uid_keys(enet_document)
                enet_sha256 = hashlib.sha256(enet).hexdigest()
            previous_enet = enet
        with _native_input_location(slot, 'archive', 'validate'):
            # Reuse only a byte-identical prior slot. Repacked ZIPs still get
            # independent inventories, and every input path is reread below.
            if archive != previous_archive:
                report, source = inspect_bytes(archive)
            previous_archive = archive
            archive_board, digests, live, uid_index, projection, pad_declarations = inspect_design(source)
            _check_archive_project(report, expected_project, required=pcb_evidence is not None or bool(projection))
            if board is not None and archive_board != board:
                raise ValueError('Native archive board changed between observations')
        inventory = {entry['path']: entry for entry in report['entries']}
        board = archive_board
        archive_stamp = {'bytes': report['archive_bytes'], 'sha256': report['archive_sha256']}
        enet_stamp = {'bytes': len(enet), 'sha256': enet_sha256}
        stamps = {'archive': archive_stamp, 'enet': enet_stamp}
        census = {'state': uid_error} if uid_error else _match_page_uids(uid_index, keys, expected_page)
        row = {
            'archive': archive_stamp, 'enet': enet_stamp, 'inventory': inventory,
            'archive_inventory_sha256': _archive_inventory_digest(inventory), **digests,
            'page_uid_observation': census,
            **({'archive_projection': projection} if projection else {}),
        }
        if observation_v1:
            row['source_entry'] = report['source_entry']
        if pcb_evidence is not None:
            ipc, pads = (originals[k] for k in ('ipc', 'typed-pads'))
            with _native_input_location(slot, 'ipc', 'validate'):
                ipc_records = parse_ipc356(ipc)
            with _native_input_location(slot, 'typed-pads', 'validate'):
                typed = _typed_pad_rows(pads, expected_project, expected_pcb)
                pcb_report = _native_ipc_pad_report(ipc, pads, ipc_records, typed, observation_v1=observation_v1)
            row['pcb_evidence'] = pcb_report
            pad_rows, designators, identities = typed
            row['typed_observation'] = ([pad for pad, _ in pad_rows], designators,
                                        {component: uid for component, (uid, _) in identities.items()})
            row['enet_pad_evidence'] = _enet_pad_evidence(enet_document, typed, uid_error)
            stamps.update({'ipc': pcb_report['ipc'], 'typed-pads': pcb_report['typed_pads']})
            if pad_declarations is not None:
                scope = (expected_project, archive_board, expected_page, expected_pcb)
                row['archive_pad_evidence'] = _archive_pad_report(
                    pad_declarations, typed, scope, archive_stamp, pcb_report['typed_pads'],
                    pcb_report['comparison']['duplicate_pcb_keys'],
                )
        if manifest_slots is not None:
            for artifact, stamp in stamps.items():
                with _native_input_location(slot, artifact, 'manifest'):
                    declared = manifest_slots[slot]['artifacts'][artifact]
                    if declared['bytes'] != stamp['bytes'] or declared['sha256'] != stamp['sha256']:
                        raise ValueError('Native input differs from manifest artifact stamp')
        rows.append(row)
        reads.extend((slot, artifact, stamp) for artifact, stamp in stamps.items())
        live_payloads.append(live)
    for slot, artifact, stamp in reads:
        path, (_, limit) = paths[slot, artifact], inputs[artifact]
        with _native_input_location(slot, artifact, 'reread'):
            if not _artifact_digest(read(path, limit), stamp, limit):
                raise ValueError('Native input changed during inspection')
    result = _compare_saved_node_content(rows, live_payloads, browser=False, observation_v1=observation_v1)
    if manifest_slots is not None:
        with _native_input_location(None, 'manifest', 'reread'):
            if read(manifest_path, MAX_NATIVE_SLOT_MANIFEST) != manifest_raw:
                raise ValueError('Native slot manifest changed during inspection')
        result['native_slot_manifest'] = {
            'schema_version': 1, 'bytes': len(manifest_raw), 'sha256': hashlib.sha256(manifest_raw).hexdigest(),
        }
    return result


def _compare_saved_node_content(rows, live_payloads, *, browser, observation_v1=False):
    def compare(left, right):
        archive_keys = ('archive_before', 'archive_after') if browser else ('archive',)
        enet_key = 'enet_sha256' if browser else 'enet'
        comparison = {
            **({'capture_bytes_equal': left['capture_sha256'] == right['capture_sha256']} if browser else {}),
            'archive_container_bytes_equal': all(left[k] == right[k] for k in archive_keys),
            'archive_member_inventory_equal': left['inventory'] == right['inventory'],
            'schematic_payloads_equal': left['schematic_payload_sha256'] == right['schematic_payload_sha256'],
            'pcb_payloads_equal': left['pcb_payload_sha256'] == right['pcb_payload_sha256'],
            'enet_bytes_equal': left[enet_key] == right[enet_key],
            **({'enet_api_equal': left['enet_api'] == right['enet_api']} if browser else {}),
        }
        if observation_v1:
            source_entry = left['source_entry']
            comparison['normalized_repeat_equal'] = (
                source_entry == right['source_entry']
                and left['full_source_repeat_sha256'] == right['full_source_repeat_sha256']
                and {key: value for key, value in left['inventory'].items() if key != source_entry}
                == {key: value for key, value in right['inventory'].items() if key != source_entry}
            )
        if 'pcb_evidence' in left:
            one, two = left['pcb_evidence'], right['pcb_evidence']
            comparison.update(ipc_bytes_equal=one['ipc']['sha256'] == two['ipc']['sha256'],
                              ipc_body_equal=one['ipc']['body_sha256'] == two['ipc']['body_sha256'],
                              typed_pad_bytes_equal=one['typed_pads']['sha256'] == two['typed_pads']['sha256'],
                              typed_pad_observation_equal=left['typed_observation'] == right['typed_observation'])
        return comparison

    node_a, node_b, between = compare(rows[0], rows[1]), compare(rows[2], rows[3]), compare(rows[0], rows[2])
    blockers = []
    for label, repeated in (('a', node_a), ('b', node_b)):
        if not (repeated.get('normalized_repeat_equal', repeated['archive_member_inventory_equal'])
                and repeated['enet_bytes_equal']
                and repeated.get('enet_api_equal', True)):
            blockers.append(f'node-{label}-repeat-mismatch')
        if not (repeated.get('ipc_body_equal', True) and repeated.get('typed_pad_observation_equal', True)):
            blockers.append(f'node-{label}-pcb-repeat-mismatch')
    for slot, row in zip(('a-first', 'a-reopen', 'b-first', 'b-reopen'), rows, strict=True):
        if row.get('pcb_evidence', {}).get('blockers'):
            blockers.append(f'{slot}-ipc-pad-comparison-blocked')
        if row.get('archive_pad_evidence', {}).get('blockers'):
            blockers.append(f'{slot}-archive-pad-comparison-blocked')
        if row.get('enet_pad_evidence', {}).get('blockers'):
            blockers.append(f'{slot}-enet-pad-comparison-blocked')
    if browser and not between['enet_api_equal']:
        blockers.append('inconsistent-enet-api')
    if any(None in pair for pair in live_payloads):
        blockers.append('unsupported-selected-design-records')
    if between['schematic_payloads_equal'] and between['pcb_payloads_equal']:
        blockers.append('no-selected-design-payload-difference')
    elif live_payloads[0] == live_payloads[2] and None not in live_payloads[0]:
        blockers.append('no-selected-live-design-payload-difference')
    return {
        'schema_version': 1, 'kind': 'jlceda-browser-saved-node-control' if browser else 'jlceda-native-saved-node-control',
        **({} if browser else {'input_binding': 'caller-supplied-files', 'archive_board_link': 'matching-declarations',
                               'archive_enet_binding': 'unverified'}),
        **({'observation_policy': 'observation-v1'} if observation_v1 else {}),
        'state': 'blocked' if blockers else 'candidate-checked', 'blockers': blockers,
        'captures': [{key: value for key, value in row.items() if key not in ('inventory', 'typed_observation')}
                     for row in rows],
        'node_a': node_a, 'node_b': node_b, 'between_nodes': between,
        'revision_authority': 'unknown', 'fresh_readback': 'not-verified',
        'host_authenticated': False, 'design_wide_coverage': 'unverified', 'engineering_verified': False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--input')
    mode.add_argument('--browser-capture')
    mode.add_argument('--browser-scope-pipe', nargs=3, help=argparse.SUPPRESS)
    mode.add_argument('--inspect-saved-archive', metavar='EPRO2')
    mode.add_argument('--browser-saved-node-control', nargs=4, metavar=('A_FIRST', 'A_REOPEN', 'B_FIRST', 'B_REOPEN'))
    mode.add_argument('--native-saved-node-control', nargs=8, metavar=(
        'A_EPRO2', 'A_ENET', 'A_REOPEN_EPRO2', 'A_REOPEN_ENET', 'B_EPRO2', 'B_ENET', 'B_REOPEN_EPRO2', 'B_REOPEN_ENET'))
    parser.add_argument('--pcb-evidence', nargs=8, metavar=(
        'A_IPC', 'A_PADS', 'A_REOPEN_IPC', 'A_REOPEN_PADS', 'B_IPC', 'B_PADS', 'B_REOPEN_IPC', 'B_REOPEN_PADS'),
        help='Optional IPC and typed pads for each native saved-node slot')
    parser.add_argument('--observation-v1', action='store_true',
                        help='Opt in to bounded repeat and geometry consistency checks for native replay')
    parser.add_argument('--expected-project')
    parser.add_argument('--native-slot-manifest', metavar='JSON',
                        help='Verify a caller-supplied native slot manifest against the supplied original files')
    parser.add_argument('--expected-page')
    parser.add_argument('--expected-pcb')
    parser.add_argument('--output-directory')
    args = parser.parse_args()
    if (args.input is None) != (args.output_directory is None):
        parser.error('--output-directory is required only with --input')
    if args.pcb_evidence is not None and args.native_saved_node_control is None:
        parser.error('--pcb-evidence requires --native-saved-node-control')
    if args.native_slot_manifest is not None and (args.native_saved_node_control is None or args.pcb_evidence is None):
        parser.error('--native-slot-manifest requires --native-saved-node-control and --pcb-evidence')
    if args.observation_v1 and args.native_saved_node_control is None:
        parser.error('--observation-v1 requires --native-saved-node-control')
    expected = (args.expected_project, args.expected_page, args.expected_pcb)
    if args.browser_saved_node_control is not None:
        if not all(map(valid_browser_id, expected)):
            parser.error('--browser-saved-node-control requires --expected-project, --expected-page and --expected-pcb')
    elif args.native_saved_node_control is not None or args.inspect_saved_archive is not None:
        if not all(map(valid_browser_id, expected)):
            parser.error('Native archive checks require --expected-project, --expected-page and --expected-pcb')
    elif any(value is not None for value in expected):
        parser.error('Expected IDs are supported only with saved archive or saved node checks')
    try:
        d_path(Path.cwd())
        if args.browser_saved_node_control is not None:
            checked = _browser_saved_node_control(args.browser_saved_node_control, *expected)
            print(json.dumps(checked, ensure_ascii=False))
            return 0 if checked['state'] == 'candidate-checked' else 3
        if args.native_saved_node_control is not None:
            checked = _native_saved_node_control(
                args.native_saved_node_control, *expected, pcb_evidence=args.pcb_evidence,
                native_slot_manifest=args.native_slot_manifest, observation_v1=args.observation_v1,
            )
            print(json.dumps(checked, ensure_ascii=False))
            return 0 if checked['state'] == 'candidate-checked' else 3
        if args.inspect_saved_archive is not None:
            checked = _inspect_saved_archive(args.inspect_saved_archive, *expected)
            print(json.dumps(checked, ensure_ascii=False))
            return 0 if checked['state'] == 'candidate-checked' else 3
        if args.browser_scope_pipe is not None:
            print(json.dumps(_browser_scope_pipe(args.browser_scope_pipe), ensure_ascii=False))
            return 0
        if args.browser_capture is not None:
            path, raw = _read_browser_capture(args.browser_capture)
            checked = inspect_browser_capture(raw)
            _unchanged_capture(path, raw)
            print(json.dumps(checked, ensure_ascii=False))
            return 0 if checked['state'] == 'candidate-checked' else 3
        result = extract_source(args.input, args.output_directory)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except NativeSavedNodeInputError as exc:
        print(json.dumps(dict(error=str(exc), **exc.location), ensure_ascii=False), file=sys.stderr)
        return 1
    except (OSError, ValueError, zipfile.BadZipFile, RuntimeError) as exc:
        print(json.dumps(dict(error=str(exc)), ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
