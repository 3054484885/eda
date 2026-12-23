"""Verify the known E1 Windows sentinel contract from a source ETL and its receipts."""

import argparse
from collections import Counter
import hashlib
import json
import ntpath
import os
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path


EV = '{http://schemas.microsoft.com/win/2004/08/events/event}'
TR = '{http://schemas.microsoft.com/win/2004/08/events/trace}'
HEADER = '{68fdd900-4a3e-11d1-84f4-0000f80464e3}'
PROCESS = '{3d6fa8d0-fe05-11d0-9dda-00c04fd7ba7c}'
FILE = '{90cbdc39-4a3e-11d1-84f4-0000f80464e3}'
FILE_MODE = 0x02000001
EPOCH = datetime(1601, 1, 1, tzinfo=timezone.utc)


class VerificationError(ValueError):
    pass


def need(condition, issue):
    if not condition:
        raise VerificationError(issue)


def one(items, label):
    result = list(items)
    need(len(result) == 1, f'{label}: expected one event, found {len(result)}')
    return result[0]


def num(value):
    text = value.strip()
    return int(text, 16 if text.lower().startswith('0x') else 10)


def filetime(text):
    time = datetime.fromisoformat(text.replace('Z', '+00:00'))
    need(time.utcoffset() == timezone.utc.utcoffset(None), 'receipt timestamp must use UTC')
    delta = time - EPOCH
    return ((delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds) * 10


def receipts(receipt, canary):
    # Earlier sentinel receipts predate the shared controller. If the extended
    # fields are present, require an explicit completed synthetic run.
    if {'synthetic', 'workloadReturned', 'controllerPid'} & receipt.keys():
        need(receipt.get('synthetic') is True and receipt.get('workloadReturned') is True,
             'expected completed synthetic workload')
        pid = receipt.get('controllerPid')
        need(type(pid) is int and pid > 0 and pid == canary['event']['ppid'],
             'unexpected sentinel controller')
    for key, expected in dict(start=0, stop=0, canaryExit=0, mode=FILE_MODE | 0x00800000,
                              eventsLost=0, logBuffersLost=0).items():
        need(type(receipt.get(key)) is int and receipt[key] == expected, f'STOP receipt: invalid {key}')
    run = receipt['run']
    need(bool(re.fullmatch(r'EDA-E1-[0-9a-f]{32}', run)), 'invalid session name')
    mapping = receipt['mappingBefore']
    need(bool(re.fullmatch(r'\\Device\\HarddiskVolume\d+', mapping, re.I)) and
         mapping.casefold() == receipt['mappingAfter'].casefold(), 'D: mapping absent or changed')
    base = 'D:\\' + run
    root = canary['root']
    need(ntpath.dirname(root).casefold() == base.casefold() and
         bool(re.fullmatch(r'e1-canary-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', ntpath.basename(root))),
         'canary directory is not the expected session child')
    before, after = (filetime(receipt[key]) for key in ('mappingBeforeUtc', 'mappingAfterUtc'))
    rows = []
    event = canary['event']
    parent = (before, after)
    for depth in range(3):
        need(isinstance(event, dict) and event.get('depth') == depth, f'invalid canary depth {depth}')
        start, end = (filetime(event[key]) for key in ('started', 'finished'))
        need(parent[0] <= start <= end <= parent[1], f'depth {depth}: timestamps outside parent or mapping window')
        pid, ppid = event['pid'], event['ppid']
        need(type(pid) is int and type(ppid) is int and pid > 0 and ppid > 0 and pid != ppid and
             all(row[0] != pid for row in rows) and (not rows or rows[-1][0] == ppid),
             f'depth {depth}: invalid canary process ancestry')
        paths = [ntpath.join(root, f'{depth}.{suffix}') for suffix in ('tmp', 'marker')]
        need([event.get('from'), event.get('to')] == paths, f'depth {depth}: inconsistent canary paths')
        rows.append((pid, ppid, *(mapping + path[2:] for path in paths)))
        parent = (start, end)
        event = event.get('child')
    need(event is None, 'unexpected fourth sentinel process')
    return rows, (before, after), base


@dataclass(frozen=True)
class Event:
    ordinal: int
    pid: int
    tid: int
    op: str
    version: str
    fields: dict

    def value(self, key):
        try:
            return num(self.fields[key])
        except (KeyError, ValueError) as exc:
            raise VerificationError(f'event {self.ordinal} ({self.op}): invalid {key}') from exc

    def path(self, key, expected):
        return self.fields.get(key, '').casefold() == expected.casefold()


def projection(xml, root_pid, paths):
    stream = ET.iterparse(xml, events=('start', 'end'))
    _, root = next(stream)
    need(root.tag == 'Events', 'unexpected tracerpt root')
    headers, processes, files = [], [], []
    active = set()
    names = {path.casefold() for path in paths}
    count = 0
    for event, node in stream:
        if event != 'end' or node.tag != EV + 'Event':
            continue
        count += 1
        guid = (node.findtext(TR + 'ExtendedTracingInfo/' + TR + 'EventGuid') or '').lower()
        if guid in (HEADER, PROCESS, FILE):
            op = node.findtext(EV + 'RenderingInfo/' + EV + 'Opcode')
            if op and (guid == FILE or op in ('Header', 'Start', 'End')):
                system = node.find(EV + 'System')
                execution = system.find(EV + 'Execution')
                pid, tid = (int(execution.attrib[key]) for key in ('ProcessID', 'ThreadID'))
                pairs = [(field.attrib.get('Name'), (field.text or '').strip())
                         for field in node.findall(EV + 'EventData/' + EV + 'Data')]
                data = dict(pairs)
                if guid == PROCESS:
                    subject = num(data['ProcessId'])
                    if op == 'Start' and (subject == root_pid or num(data['ParentId']) in active):
                        active.add(subject)
                    elif op == 'End':
                        active.discard(subject)
                # Keep every process boundary. The receipt may omit a child.
                relevant = (guid in (HEADER, PROCESS) or
                            (guid == FILE and (pid in active or any(data.get(k, '').casefold() in names
                                                               for k in ('FileName', 'OpenPath')))))
                if relevant:
                    need(len(data) == len(pairs), f'event {count}: duplicate fields')
                    item = Event(count, pid, tid, op, system.findtext(EV + 'Version'), data)
                    {HEADER: headers, PROCESS: processes, FILE: files}[guid].append(item)
        root.remove(node)
    return count, one(headers, 'original ETL header'), processes, files


def process_tree(processes, root_pid, controller_pid):
    """Discover descendants from ordered process payloads, without trusting a PID list."""
    active, finished, keys = {}, {}, set()
    previous = 0
    for event in processes:
        need(event.ordinal > previous and event.op in ('Start', 'End'), 'unordered process boundaries')
        previous = event.ordinal
        pid, parent = event.value('ProcessId'), event.value('ParentId')
        if event.op == 'Start':
            need(pid not in active and pid not in finished, f'PID {pid}: ambiguous reuse')
            if pid != root_pid and parent not in active:
                continue
            key = event.value('UniqueProcessKey')
            need(pid > 0 and pid != parent and event.version == '4' and key > 0 and key not in keys
                 and (pid != root_pid or parent == controller_pid), f'PID {pid}: invalid start')
            keys.add(key)
            active[pid] = event
        elif pid in active:
            start = active.pop(pid)
            need(event.version == start.version and parent == start.value('ParentId') and
                 event.value('UniqueProcessKey') == start.value('UniqueProcessKey') and
                 event.fields.get('ImageFileName') == start.fields.get('ImageFileName'),
                 f'PID {pid}: inconsistent exit')
            finished[pid] = start, event
        else:
            need(pid != root_pid and pid not in finished and parent not in active,
                 f'PID {pid}: unmatched exit')
    need(root_pid in finished and not active, 'missing root or incomplete process lifetime')
    return finished


def process_inventory(tree, files, listed):
    """Count direct observations only. File requests need separate completion/path evidence."""
    need(listed <= tree.keys(), 'missing sentinel process')
    counts = {pid: Counter() for pid in tree}
    writes = {pid: [] for pid in tree}
    for event in files:
        if event.pid not in tree:
            continue
        start, end = tree[event.pid]
        if start.ordinal < event.ordinal < end.ordinal:
            counts[event.pid][event.op] += 1
            if event.op == 'Write':
                writes[event.pid].append(event.ordinal)
    instances = []
    for pid, (start, end) in sorted(tree.items(), key=lambda item: item[1][0].ordinal):
        parent = start.value('ParentId')
        instances.append(dict(pid=pid, parent=parent, key=hex(start.value('UniqueProcessKey')),
                              image=start.fields['ImageFileName'], listed=pid in listed,
                              start=start.ordinal, end=end.ordinal, exit_status=end.value('ExitStatus'),
                              outlived_parent=parent in tree and end.ordinal > tree[parent][1].ordinal,
                              direct_file_events=dict(counts[pid]), write_request_ordinals=writes[pid]))
    return dict(instances=instances, observed_internal_edges=len(tree)-1,
                unlisted_pids=sorted(tree.keys()-listed), receipt_covers_observed_tree=tree.keys() == listed,
                write_confinement='not-verified')


def group(pid, tmp, marker, rows):
    mine = [r for r in rows if r.pid == pid]
    file_created = one((r for r in rows if r.op == 'FileCreate' and r.path('FileName', tmp)),
                       f'PID {pid} temp FileCreate')
    need(file_created.version == '2' and file_created.value('FileObject') != 0,
         f'PID {pid}: invalid FileCreate object')
    key = file_created.value('FileObject')
    io = [r for r in mine if 'FileKey' in r.fields and r.value('FileKey') == key]
    result = {'FileCreate': file_created.ordinal}
    previous = 0
    for op, source, path_op, destination, completed in (
        ('Write', tmp, None, None, 36), ('Rename', tmp, 'RenamePath', marker, 0),
        ('Read', marker, None, None, 36), ('Delete', marker, 'DletePath', marker, 0),
    ):
        label = f'PID {pid} {op}'
        ev = one((r for r in io if r.op == op and (op not in ('Write', 'Read') or r.value('Offset') == 0)), label)
        need(ev.version == '3' and ev.value('TTID') == ev.tid and ev.tid > 0 and
             ev.value('FileObject') != 0 and ev.value('IrpPtr') != 0, f'{label}: invalid operation identity')
        lane = [r for r in mine if r.tid == ev.tid]
        object_id, irp = (ev.value(k) for k in ('FileObject', 'IrpPtr'))
        # Use the last same-object lifetime boundary, not any earlier matching open.
        boundaries = [r for r in lane if r.ordinal < ev.ordinal and r.op in ('Create', 'Close', 'Cleanup')
                      and 'FileObject' in r.fields and r.value('FileObject') == object_id]
        need(bool(boundaries), f'{label}: missing object open')
        opened = boundaries[-1]
        need(opened.op == 'Create' and opened.version == '3' and opened.value('TTID') == ev.tid and
             opened.path('OpenPath', source) and previous < opened.ordinal < ev.ordinal,
             f'{label}: wrong open path or object lifetime')
        result[op + 'Open'] = opened.ordinal
        if op == 'Write':
            need(opened.ordinal < file_created.ordinal < ev.ordinal, f'{label}: FileCreate outside first open')
        if op in ('Write', 'Read'):
            need(ev.value('IoSize') == (36 if op == 'Write' else 8192), f'{label}: wrong request byte count')
        last = ev
        if path_op:
            last = one((r for r in io if r.op == path_op), label + ' path')
            need(last.version == '3' and last.path('FileName', destination) and last.ordinal > ev.ordinal and
                 last.tid == ev.tid and last.value('TTID') == ev.tid and
                 last.value('FileObject') == object_id and last.value('IrpPtr') == irp,
                 f'{label}: wrong destination or operation identity')
            result[path_op] = last.ordinal
        linked = [r for r in lane if r.ordinal > ev.ordinal and 'IrpPtr' in r.fields and r.value('IrpPtr') == irp]
        if path_op:
            need(bool(linked) and linked[0] is last, f'{label}: request reused before path event')
            linked = linked[1:]
        need(bool(linked) and linked[0].op == 'OperationEnd' and linked[0].version == '3' and
             linked[0].value('NtStatus') == 0 and linked[0].value('ExtraInfo') == completed,
             f'{label}: first matching request event is not the required successful completion')
        previous = result[op + 'End'] = linked[0].ordinal
        result[op] = ev.ordinal
    return result


def verify(xml, receipt, canary, stats):
    rows, (before, after), base = receipts(receipt, canary)
    count, header, processes, files = projection(xml, rows[0][0], [p for r in rows for p in r[2:]])
    need(count == stats['events'] and stats['lost'] == 0 and stats['buffers'] == receipt['buffersWritten'],
         'tracerpt summary disagrees with projected count, STOP buffers or zero loss')
    for key, expected in dict(LogFileMode=FILE_MODE, PointerSize=8, EventsLost=0, BuffersLost=0,
                              BuffersWritten=receipt['buffersWritten']).items():
        need(header.value(key) == expected, f'ETL header: inconsistent {key}')
    need(header.ordinal == 1 and header.version == '2' and header.pid == rows[0][1] and
         header.fields.get('SessionNameString') == receipt['run'] and
         header.path('LogFileNameString', ntpath.join(base, 'source.etl')) and
         0 < header.value('StartTime') <= before <= after <= header.value('EndTime'),
         'ETL header: original session identity or time bounds do not match')
    tree = process_tree(processes, rows[0][0], rows[0][1])
    inventory = process_inventory(tree, files, {row[0] for row in rows})
    bounds, groups = [], []
    for pid, ppid, tmp, marker in rows:
        start, end = tree[pid]
        need(end.value('ExitStatus') == 0 and start.value('ParentId') == ppid and
             start.fields.get('ImageFileName', '').casefold() == 'node.exe',
             f'PID {pid}: invalid process identity, ancestry or exit')
        if bounds:
            need(bounds[-1][0] < start.ordinal < end.ordinal < bounds[-1][1],
                 f'PID {pid}: child lifetime is outside parent lifetime')
        bounds.append((start.ordinal, end.ordinal))
        groups.append(group(pid, tmp, marker, [r for r in files if start.ordinal < r.ordinal < end.ordinal]))
    return {'scope': 'synthetic_canary_only', 'session': receipt['run'], 'source_sha256': receipt['sha256'],
            'projected_events': count, 'buffers_written': stats['buffers'], 'events_lost': 0,
            'log_buffers_lost': 0, 'realtime_buffers_lost': 'not_applicable',
            'mapping': 'same_before_and_after_during_capture', 'process_boundaries': bounds,
            'internal_parent_edges': len(rows)-1, 'marker_event_ordinals': groups,
            'observed_tree': inventory}


def json_object(path):
    data = path.read_bytes()
    value = json.loads(data)
    need(isinstance(value, dict), f'{path.name}: expected JSON object')
    return value


def sha256(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--etl', type=Path, required=True)
    parser.add_argument('--receipt', type=Path, required=True)
    parser.add_argument('--canary', type=Path, required=True)
    args = parser.parse_args()
    try:
        src = args.etl.resolve(strict=True)
        need(os.name == 'nt' and src.drive.upper() == 'D:', 'ETL and temporary projection must be on D:')
        receipt, canary = (json_object(path) for path in (args.receipt, args.canary))
        receipts(receipt, canary)
        expected = receipt['sha256'].lower()
        need(0 < src.stat().st_size == receipt['bytes'] <= 128 * 1024 * 1024 and
             sha256(src) == expected, 'original ETL bytes do not match receipt')
        tracerpt = Path(os.environ['WINDIR']) / 'System32' / 'tracerpt.exe'
        with tempfile.TemporaryDirectory(prefix='verify-e1-', dir=src.parent) as tmp:
            xml, summary = Path(tmp) / 'trace.xml', Path(tmp) / 'summary.txt'
            env = os.environ | {key: tmp for key in ('TEMP', 'TMP', 'TMPDIR')}
            result = subprocess.run([str(tracerpt), str(src), '-o', str(xml), '-of', 'XML', '-lr',
                                     '-summary', str(summary), '-y'], env=env, cwd=tmp,
                                    capture_output=True, timeout=120, creationflags=subprocess.CREATE_NO_WINDOW)
            need(result.returncode == 0, f'tracerpt exit {result.returncode}')
            lines = summary.read_bytes()
            text = lines.decode('utf-16') if lines.startswith((b'\xff\xfe', b'\xfe\xff')) else lines.decode('ascii', errors='ignore')
            stats = {}
            for key, label in [('events', r'Total Events\s+Processed'), ('lost', r'Total Events\s+Lost'),
                               ('buffers', r'Total Buffers Processed')]:
                mat = re.search(r'^' + label + r'[ \t]+(\d+)[ \t]*$', text.replace('\r\n', '\n'), re.M)
                need(mat is not None, f'tracerpt summary missing {key}')
                stats[key] = int(mat[1])
            evidence = verify(xml, receipt, canary, stats)
            need(sha256(src) == expected, 'original ETL bytes changed during verification')
        print(json.dumps(evidence, indent=2))
        if not evidence['observed_tree']['receipt_covers_observed_tree']:
            parser.exit(2, 'Sentinel checks passed but receipt omits observed descendants. See observed_tree.\n')
    except (ValueError, TypeError, KeyError, AttributeError, ET.ParseError, OSError, subprocess.TimeoutExpired) as exc:
        parser.exit(1, f'E1 canary evidence insufficient: {exc}\n')


if __name__ == '__main__':
    main()
