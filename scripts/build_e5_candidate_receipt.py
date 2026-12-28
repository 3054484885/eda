"""Assemble candidate lifecycle evidence; checksums never authenticate EDA."""
from __future__ import annotations
import hashlib, json, os, re, stat
from datetime import datetime
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

SCHEMA = Path(__file__).resolve().parents[1] / 'knowledge/schemas/m41-e5-candidate-lifecycle-v2.schema.json'
SHA = re.compile(r'[0-9a-f]{64}')
RUN = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?')
MAX_SAFE = 9007199254740991


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _checked_path_stat(path: Path, *, exists=True):
    path = Path(path)
    require('..' not in path.parts, 'nontraversing-path-required')
    path = path.absolute()
    require(os.name != 'nt' or path.drive.upper() == 'D:', 'project-path-must-be-on-D')
    for part in path.parts[1:]:
        require(not part.endswith(('.', ' ')) and not re.search(r'[<>:"|?*\x00-\x1f\x7f]', part) and
                not re.fullmatch(r'(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?', part, re.I), 'unsafe-evidence-path')
    for parent in reversed((path, *path.parents)):
        try:
            info = parent.lstat()
        except FileNotFoundError:
            require(not exists, 'missing-evidence-path')
            info = None
            continue
        require(not stat.S_ISLNK(info.st_mode) and not getattr(info, 'st_file_attributes', 0) & 0x400,
                'linked-evidence-path')
    return path, info


def secure_path(path: Path, *, exists=True):
    return _checked_path_stat(path, exists=exists)[0]


def read_bytes(path: Path, limit):
    path, before = _checked_path_stat(path)
    return _read_checked_file(path, before, limit)


def _read_checked_file(path, before, limit):
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and 0 <= before.st_size <= limit,
            'invalid-evidence-file-boundary')
    with path.open('rb') as handle:
        opened = os.fstat(handle.fileno())
        raw = handle.read(before.st_size + 1)  # Detect growth without reserving the full file limit.
        after = os.fstat(handle.fileno())
    identity = lambda value: (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
    # Python on Windows exposes different ctime meanings through lstat/fstat.
    # Compare each API with itself, and inode/size/mtime across the open boundary.
    require(len(raw) == before.st_size and identity(before) == identity(path.lstat()) and
            identity(opened) == identity(after) and identity(before)[:4] == identity(opened)[:4],
            'evidence-file-changed-during-read')
    return raw


def unique_members(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate-json-member')
        result[key] = value
    return result


def invalid_constant(value):
    raise ValueError('invalid-json-constant')

def load(path: Path, *, pinned=None):
    raw = read_bytes(path, 16 * 1024 * 1024)
    require(not raw.startswith(b'\xef\xbb\xbf'), 'json-BOM-unsupported')
    result = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_members, parse_constant=invalid_constant)
    require(type(result) is dict, 'json-object-required')
    if pinned is not None:
        pinned[path] = hashlib.sha256(raw).hexdigest()
    return result

def instant(value):
    if not isinstance(value, str): return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed if parsed.tzinfo is not None and parsed.utcoffset() is not None else None
    except ValueError: return None


def checksum(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def inventory_rows(value, *, sorted_input=False):
    require(type(value) is list and 0 < len(value) <= 512, 'inventory-size-invalid')
    rows, seen, total = [], set(), 0
    for row in value:
        require(type(row) is dict and set(row) == {'path', 'bytes', 'sha256'}, 'inventory-row-shape-invalid')
        name = row['path']
        require(type(name) is str and 0 < len(name) <= 1024 and '\\' not in name and not name.startswith('/'), 'inventory-path-invalid')
        for part in name.split('/'):
            require(part not in ('', '.', '..') and not part.endswith(('.', ' ')) and
                    not re.search(r'[<>:"|?*\x00-\x1f\x7f]', part) and
                    not re.fullmatch(r'(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?', part, re.I),
                    'inventory-path-invalid')
        require(name.casefold() not in seen and type(row['bytes']) is int and 0 <= row['bytes'] <= 16 * 1024 * 1024 and
                type(row['sha256']) is str and SHA.fullmatch(row['sha256']) is not None, 'inventory-row-value-invalid')
        name.encode('utf-8', errors='strict')
        seen.add(name.casefold())
        total += row['bytes']
        require(total <= 128 * 1024 * 1024, 'inventory-total-budget-exceeded')
        rows.append({'path': name, 'bytes': row['bytes'], 'sha256': row['sha256']})
    ordered = sorted(rows, key=lambda row: row['path'].encode('utf-16-be'))
    require(not sorted_input or rows == ordered, 'inventory-not-UTF16-sorted')
    return ordered


def inventory_digest(rows):
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def actual_inventory(root: Path):
    secure_path(root)
    require(root.is_dir(), 'project-root-not-directory')
    rows, pending, entries = [], [root], 0
    while pending:
        directory = pending.pop()
        for child in directory.iterdir():
            entries += 1
            require(entries <= 1024, 'project-entry-budget-exceeded')
            checked, before = _checked_path_stat(child)
            if stat.S_ISDIR(before.st_mode):
                pending.append(child)
                continue
            raw = _read_checked_file(checked, before, 16 * 1024 * 1024)
            rows.append({'path': child.relative_to(root).as_posix(), 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()})
    return inventory_rows(rows)


def check_schema(value, definition=None):
    schema = load(SCHEMA)
    if definition:
        schema = {'$ref': '#/$defs/' + definition, '$defs': schema['$defs']}
    errors = sorted(Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(value), key=lambda error: str(list(error.path)))
    require(not errors, 'schema-invalid:' + ('/'.join(str(item) for item in errors[0].path) if errors else ''))


def build_v2(writer: Path, reader: Path, seal_path: Path, final_path: Path):
    writer, reader, seal_path, final_path = (secure_path(path) for path in (writer, reader, seal_path, final_path))
    require(final_path.name == 'final-project-inventory.json' and final_path.parent == writer.parent,
            'writer-final-inventory-location-invalid')
    pinned = {}
    read = lambda path: load(path, pinned=pinned)
    w, r, seal, final = (read(path) for path in (writer, reader, seal_path, final_path))
    check_schema(final, 'writerFinalInventory')
    wp, rp = (read(path.parent / 'launch.json') for path in (writer, reader))
    wl, rl = (read(path.parent / 'lifecycle-observation.json') for path in (writer, reader))
    wh, rh = (read(path.parent / 'probe-result.json') for path in (writer, reader))
    blockers = []
    def check(ok, reason):
        if not ok:
            blockers.append(reason)

    for label, launch, life, report, probe in (('writer', wp, wl, w, wh), ('reader', rp, rl, r, rh)):
        run, pid = launch.get('supervisor_run_id'), launch.get('pid')
        check(type(run) is str and RUN.fullmatch(run) is not None, label + '-run-id-invalid')
        check(type(pid) is int and 0 < pid <= MAX_SAFE, label + '-pid-invalid')
        check(type(launch.get('exe')) is str and re.match(r'(?i)^D:\\[^\x00-\x1f]+$', launch['exe']) is not None,
              label + '-executable-path-invalid')
        for envelope in (life, report, probe):
            check(envelope.get('supervisor_run_id') == run and type(envelope.get('pid')) is int and envelope['pid'] == pid,
                  label + '-sidecar-run-identity-mismatch')
        check(life.get('exited') is True and type(life.get('exit_code')) is int and life['exit_code'] == 0 and
              life.get('possible_residual_pids') == [] and life.get('census_error') is None,
              label + '-exit-unconfirmed')
        check(probe.get('status') == 'probe-operations-returned' and probe.get('host_started') is True,
              label + '-host-result-incomplete')
    check(wp.get('supervisor_run_id') != rp.get('supervisor_run_id') and wp.get('pid') != rp.get('pid'),
          'process-identities-not-distinct')
    check(w.get('status') == 'e5-save-close-host-candidate' and w.get('engineering_verified') is False and
          wh.get('mode') == 'e5-writer' and wh.get('design_write') == 'save-close-host-candidate', 'writer-state')
    check(r.get('status') == 'e5-reader-host-candidate' and r.get('engineering_verified') is False and
          rh.get('mode') == 'project-export' and rh.get('design_write') == 'not-run', 'reader-state')
    check(final['run_id'] == wp.get('supervisor_run_id') and final['pid'] == wp.get('pid') and
          final['writer_exit_observed_at'] == wl.get('observed_utc'), 'writer-final-run-or-exit-mismatch')
    require(type(wh.get('project_files')) is dict and type(rh.get('project_files')) is dict,
            'host-project-inventory-missing')
    before = inventory_rows(wh.get('project_files', {}).get('before'))
    saved = inventory_rows(final['inventory'], sorted_input=True)
    saved_digest = inventory_digest(saved)
    check(inventory_digest(before) == wp.get('inventory_sha256') == final['input_inventory_sha256'],
          'writer-input-inventory-mismatch')
    check(saved_digest == final['inventory_sha256'] and inventory_rows(wh.get('project_files', {}).get('after')) == saved,
          'writer-final-inventory-mismatch')
    writer_actual = actual_inventory(writer.parent / 'input' / 'project')
    check(writer_actual == saved, 'writer-post-exit-bytes-changed')
    unchanged = before == saved
    check(type(w.get('project_bytes_unchanged')) is bool and w['project_bytes_unchanged'] == unchanged and
          type(wh.get('project_bytes_unchanged')) is bool and wh['project_bytes_unchanged'] == unchanged,
          'writer-change-flag-mismatch')
    check(seal.get('schema_version') == 1 and type(seal.get('schema_version')) is int and
          seal.get('kind') == 'e5-complete-project-snapshot' and seal.get('state') == 'byte-snapshot-sealed-candidate' and
          type(seal.get('snapshot_id')) is str and bool(seal['snapshot_id'].strip()) and seal.get('project_root') == 'project',
          'snapshot-contract')
    check(seal.get('source_run_id') == wp.get('supervisor_run_id'), 'snapshot-writer-lineage-mismatch')
    manifests = [row['path'] for row in saved if row['path'].lower().endswith('.eprj3')]
    check(len(manifests) == 1 and manifests[0] == seal.get('project_manifest'), 'snapshot-manifest-mismatch')
    check(inventory_rows(seal.get('inventory'), sorted_input=True) == saved and
          seal.get('root_sha256') == seal.get('inventory_sha256') == saved_digest, 'saved-snapshot-inventory-mismatch')
    check(actual_inventory(seal_path.parent / 'project') == saved, 'sealed-project-bytes-mismatch')
    check(rp.get('inventory_sha256') == saved_digest and
          inventory_rows(rh.get('project_files', {}).get('before')) == saved and
          inventory_rows(rh.get('project_files', {}).get('after')) == saved and
          actual_inventory(reader.parent / 'input' / 'project') == saved, 'reader-snapshot-inventory-mismatch')
    check(r.get('project_bytes_unchanged') is True and rh.get('project_bytes_unchanged') is True, 'reader-copy-mutated')
    times = [instant(item) for item in (wp.get('started_utc'), wl.get('observed_utc'), final.get('observed_at'),
                                      seal.get('created_at'), rp.get('started_utc'), rl.get('observed_utc'))]
    check(all(times), 'lifecycle-timestamps-missing')
    if all(times):
        check(all(left <= right for left, right in zip(times, times[1:])), 'lifecycle-order-invalid')
    # Re-enumerate after all sidecar and snapshot reads to detect later changes.
    check(actual_inventory(writer.parent / 'input' / 'project') == writer_actual and
          actual_inventory(seal_path.parent / 'project') == saved and
          actual_inventory(reader.parent / 'input' / 'project') == saved, 'project-changed-during-verification')
    for path, digest in pinned.items():
        require(hashlib.sha256(read_bytes(path, 16 * 1024 * 1024)).hexdigest() == digest,
                'sidecar-changed-during-verification')
    return {'schema_version': 2, 'kind': 'm41-e5-candidate-lifecycle-receipt',
            'state': 'blocked' if blockers else 'candidate', 'engineering_verified': False, 'producer_authenticated': False,
            'revision_authority': 'unknown', 'process_exit_authority': 'unverified',
            'writer_run_id': wp.get('supervisor_run_id'), 'reader_run_id': rp.get('supervisor_run_id'),
            'writer_pid': wp.get('pid') if type(wp.get('pid')) is int and 0 < wp['pid'] <= MAX_SAFE else None,
            'reader_pid': rp.get('pid') if type(rp.get('pid')) is int and 0 < rp['pid'] <= MAX_SAFE else None,
            'writer_input_inventory_sha256': final['input_inventory_sha256'], 'writer_saved_inventory_sha256': saved_digest,
            'snapshot_id': seal.get('snapshot_id'), 'root_sha256': seal.get('root_sha256'),
            'writer_exit_observed_at': wl.get('observed_utc'), 'writer_final_inventory_observed_at': final['observed_at'],
            'snapshot_sealed_at': seal.get('created_at'), 'reader_started_at': rp.get('started_utc'),
            'reader_exit_observed_at': rl.get('observed_utc'), 'blockers': sorted(set(blockers))}

def main() -> int:
    import argparse

    ap=argparse.ArgumentParser()
    ap.add_argument("--writer", type=Path)
    ap.add_argument("--reader", type=Path)
    ap.add_argument("--seal", type=Path)
    ap.add_argument("--output", type=Path)
    ap.add_argument("--verify", type=Path)
    ap.add_argument("--writer-final-inventory", type=Path)
    a=ap.parse_args()
    if a.verify:
        value=load(a.verify); supplied=value.pop("receipt_sha256", None)
        expected=checksum(value)
        print(json.dumps({"valid": supplied == expected, "path": str(a.verify), "verification_scope": "receipt-checksum-only",
                          "producer_authenticated": False, "engineering_verified": False}))
        return 0 if supplied == expected else 2
    if not all((a.writer, a.reader, a.seal, a.output)): ap.error("writer, reader, seal and output are required unless --verify is used")
    if a.writer_final_inventory:
        receipt = build_v2(a.writer, a.reader, a.seal, a.writer_final_inventory)
        receipt['receipt_sha256'] = checksum(receipt)
        check_schema(receipt)
        write_receipt(a.output, receipt)
        print(json.dumps({'state': receipt['state'], 'blockers': receipt['blockers'], 'output': str(a.output)}))
        return 0 if receipt['state'] == 'candidate' else 2
    w=load(a.writer); r=load(a.reader); s=load(a.seal)
    blockers=[]
    wp=load(a.writer.parent/"launch.json"); rp=load(a.reader.parent/"launch.json")
    wl=load(a.writer.parent/"lifecycle-observation.json"); rl=load(a.reader.parent/"lifecycle-observation.json")
    if wp.get("pid") == rp.get("pid"): blockers.append("process-identities-not-distinct")
    for label, value in (("writer", wp.get("pid")), ("reader", rp.get("pid"))):
        if type(value) is not int or not 0 < value <= MAX_SAFE: blockers.append(label + "-pid-invalid")
    for label, value in (("writer", wp.get("supervisor_run_id")), ("reader", rp.get("supervisor_run_id"))):
        if not isinstance(value, str) or not value or len(value) > 128 or any(ch not in "0123456789abcdef-" for ch in value.lower()): blockers.append(label + "-run-id-invalid")
    for label, value in (("writer", wp.get("exe")), ("reader", rp.get("exe"))):
        if not isinstance(value, str) or not value.lower().startswith("d:\\"): blockers.append(label + "-executable-path-invalid")
    if not (wl.get("exited") is True and wl.get("exit_code") == 0 and not wl.get("possible_residual_pids")): blockers.append("writer-exit-unconfirmed")
    if not (rl.get("exited") is True and rl.get("exit_code") == 0 and not rl.get("possible_residual_pids")): blockers.append("reader-exit-unconfirmed")
    if w.get("status") != "e5-save-close-host-candidate": blockers.append("writer-state")
    if r.get("status") != "e5-tab-baseline-candidate": blockers.append("reader-state")
    if r.get("project_bytes_unchanged") is not True: blockers.append("reader-copy-mutated")
    if not isinstance(s.get("snapshot_id"), str) or not isinstance(s.get("root_sha256"), str): blockers.append("snapshot-identity")
    if s.get("source_run_id") != wp.get("supervisor_run_id"): blockers.append("snapshot-writer-lineage-mismatch")
    if s.get("kind") != "e5-complete-project-snapshot" or s.get("state") != "byte-snapshot-sealed-candidate" or s.get("inventory_sha256") != s.get("root_sha256"): blockers.append("snapshot-contract")
    if wp.get("inventory_sha256") != s.get("root_sha256"): blockers.append("writer-snapshot-inventory-mismatch")
    if rp.get("inventory_sha256") != s.get("root_sha256"): blockers.append("reader-snapshot-inventory-mismatch")
    writer_exit=instant(wl.get("observed_utc")); sealed=instant(s.get("created_at")); reader_start=instant(rp.get("started_utc"))
    if not all((writer_exit, sealed, reader_start)): blockers.append("lifecycle-timestamps-missing")
    elif not (writer_exit <= sealed <= reader_start): blockers.append("lifecycle-order-invalid")
    receipt={"schema_version":1,"kind":"m41-e5-candidate-lifecycle-receipt","state":"candidate" if not blockers else "blocked","engineering_verified":False,"writer_run_id":wp.get("supervisor_run_id"),"reader_run_id":rp.get("supervisor_run_id"),"writer_pid":wp.get("pid"),"reader_pid":rp.get("pid"),"snapshot_id":s.get("snapshot_id"),"root_sha256":s.get("root_sha256"),"writer_exit_observed_at":wl.get("observed_utc"),"snapshot_sealed_at":s.get("created_at"),"reader_started_at":rp.get("started_utc"),"writer_before_tab_evidence_id":w.get("before_evidence_id"),"writer_after_tab_evidence_id":w.get("after_evidence_id"),"reader_status":r.get("status"),"blockers":blockers}
    receipt["receipt_sha256"]=checksum(receipt)
    write_receipt(a.output, receipt)
    print(json.dumps({"state":receipt["state"],"blockers":blockers,"output":str(a.output)}))
    return 0 if not blockers else 2


def write_receipt(path, value):
    path = secure_path(path, exists=False)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('x', encoding='utf-8', newline='\n') as output:
        output.write(json.dumps(value, ensure_ascii=False, indent=2) + '\n')


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ValueError, OSError, UnicodeError, KeyError, TypeError, RecursionError) as error:
        print(json.dumps({'state': 'blocked', 'reason': str(error), 'engineering_verified': False}))
        raise SystemExit(2)
