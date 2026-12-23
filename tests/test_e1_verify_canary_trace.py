import copy
from io import BytesIO
import unittest

from scripts.e1_verify_canary_trace import (
    EV, FILE, FILE_MODE, HEADER, PROCESS, TR, Event, VerificationError,
    group, process_inventory, process_tree, projection, receipts,
)


class ProcessTreeTests(unittest.TestCase):
    @staticmethod
    def boundary(i, op, pid, parent, key):
        return Event(i, 999, 1, op, '4', dict(ProcessId=str(pid), ParentId=str(parent),
                                             UniqueProcessKey=str(key), ImageFileName='tool.exe',
                                             ExitStatus='0'))

    def test_unlisted_intermediate_and_grandchild_write_after_parent_exit(self):
        def row(guid, op, pid, **data):
            fields = ''.join(f'<Data Name="{k}">{v}</Data>' for k, v in data.items())
            return (f'<Event xmlns="{EV[1:-1]}"><System><Execution ProcessID="{pid}" ThreadID="1"/>'
                    f'<Version>4</Version></System><RenderingInfo><Opcode>{op}</Opcode></RenderingInfo>'
                    f'<ExtendedTracingInfo xmlns="{TR[1:-1]}"><EventGuid>{guid}</EventGuid>'
                    f'</ExtendedTracingInfo><EventData>{fields}</EventData></Event>')

        def proc(op, pid, parent):
            return row(PROCESS, op, 999, ProcessId=pid, ParentId=parent, UniqueProcessKey=pid+10,
                       ImageFileName='tool.exe', ExitStatus=0)

        xml = '<Events>' + ''.join([
            row(HEADER, 'Header', 9), proc('Start', 10, 9), proc('Start', 11, 10),
            proc('Start', 12, 11), proc('End', 11, 10), proc('End', 10, 9),
            row(FILE, 'Write', 12, FileName='other-volume'), proc('End', 12, 11),
            row(FILE, 'Write', 12), proc('Start', 13, 9), proc('End', 13, 9),
        ]) + '</Events>'
        _, _, events, files = projection(BytesIO(xml.encode()), 10, [])
        result = process_inventory(process_tree(events, 10, 9), files, {10})
        self.assertFalse(result['receipt_covers_observed_tree'])
        self.assertEqual(result['unlisted_pids'], [11, 12])
        self.assertTrue(result['instances'][2]['outlived_parent'])
        self.assertEqual(result['instances'][2]['write_request_ordinals'], [7])

    def test_reused_or_incomplete_instance_is_not_accepted(self):
        event = self.boundary
        root = event(1, 'Start', 10, 9, 101)
        child = event(2, 'Start', 11, 10, 102)
        end = event(3, 'End', 11, 10, 102)
        for events in ([child], [end], [child, event(3, 'End', 11, 10, 103)],
                       [child, event(3, 'Start', 11, 10, 103)],
                       [child, end, event(4, 'Start', 11, 99, 103)]):
            with self.subTest(events=events), self.assertRaises(VerificationError):
                process_tree([root, *events, event(5, 'End', 10, 9, 101)], 10, 9)


class CanaryTraceTests(unittest.TestCase):
    def setUp(self):
        self.run = 'EDA-E1-' + 'a' * 32
        self.root = f'D:\\{self.run}\\e1-canary-12345678-1234-1234-1234-123456789abc'
        self.mapping = r'\Device\HarddiskVolume5'
        self.receipt = dict(run=self.run, start=0, stop=0, canaryExit=0, mode=FILE_MODE | 0x00800000,
                            eventsLost=0, logBuffersLost=0, mappingBefore=self.mapping,
                            mappingAfter=self.mapping, mappingBeforeUtc='2026-12-23T10:49:49.0Z',
                            mappingAfterUtc='2026-12-23T10:49:49.9Z')
        child = None
        for depth in reversed(range(3)):
            child = dict(depth=depth, pid=100 + depth, ppid=99 + depth,
                         started=f'2026-12-23T10:49:49.{depth + 1}Z',
                         finished=f'2026-12-23T10:49:49.{8 - depth}Z',
                         child=child, **{'from': f'{self.root}\\{depth}.tmp', 'to': f'{self.root}\\{depth}.marker'})
        self.canary = dict(root=self.root, event=child)
        self.tmp = self.mapping + self.root[2:] + r'\0.tmp'
        self.marker = self.mapping + self.root[2:] + r'\0.marker'

    def test_receipt_requires_matching_mapping_active_through_canary(self):
        self.assertEqual(receipts(self.receipt, self.canary)[0][0], (100, 99, self.tmp, self.marker))
        for key, value, message in (
            ('mappingAfter', r'\Device\HarddiskVolume6', 'mapping absent or changed'),
            ('mappingAfterUtc', '2026-12-23T10:49:49.7Z', 'timestamps outside'),
            ('eventsLost', 1, 'invalid eventsLost'),
            ('eventsLost', False, 'invalid eventsLost'),
            ('stop', 4201, 'invalid stop'),
        ):
            with self.subTest(key=key, value=value), self.assertRaisesRegex(VerificationError, message):
                receipts(self.receipt | {key: value}, self.canary)

    def test_controller_cannot_substitute_a_host_or_unfinished_trace(self):
        current = self.receipt | dict(synthetic=True, workloadReturned=True, controllerPid=99)
        receipts(current, self.canary)
        for change in (dict(synthetic=False), dict(workloadReturned=False), dict(controllerPid=100)):
            with self.subTest(change=change), self.assertRaises(VerificationError):
                receipts(current | change, self.canary)
        with self.assertRaises(VerificationError):
            receipts(self.receipt | dict(synthetic=True), self.canary)

    def test_receipt_disallows_sibling_path_substitution(self):
        wrong = copy.deepcopy(self.canary)
        wrong['event']['from'] = wrong['event']['from'].replace(self.run, self.run + 'x')
        with self.assertRaisesRegex(VerificationError, 'inconsistent canary paths'):
            receipts(self.receipt, wrong)

    def group_rows(self):
        rows = []
        for op, src, path_op, dest, size, done in (
            ('Write', self.tmp, None, None, 36, 36),
            ('Rename', self.tmp, 'RenamePath', self.marker, None, 0),
            ('Read', self.marker, None, None, 8192, 36),
            ('Delete', self.marker, 'DletePath', self.marker, None, 0),
        ):
            obj = str(len(rows) + 1)
            rows.append(('Create', {'FileObject': obj, 'TTID': '200', 'OpenPath': src}))
            if op == 'Write':
                rows.append(('FileCreate', dict(FileObject='90', FileName=src)))
            key = dict(FileObject=obj, FileKey='90', IrpPtr='8', TTID='200')
            rows.append((op, key if size is None else key | dict(Offset='0', IoSize=str(size))))
            if path_op:
                rows.append((path_op, key | dict(FileName=dest)))
            rows.append(('OperationEnd', dict(IrpPtr='8', NtStatus='0', ExtraInfo=str(done))))
        return [Event(i * 3, 100, 200, op, '2' if op == 'FileCreate' else '3', data)
                for i, (op, data) in enumerate(rows, 1)]

    def test_request_reuse_uses_first_completion_and_rejects_intervening_request(self):
        rows = self.group_rows()
        result = group(100, self.tmp, self.marker, rows)
        self.assertLess(result['WriteEnd'], result['ReadEnd'])
        write = next(r for r in rows if r.op == 'Write')
        position = rows.index(write) + 1
        rows.insert(position, Event(write.ordinal + 1, 100, 200, 'QueryInfo', '3', {'IrpPtr': '8'}))
        with self.assertRaisesRegex(VerificationError, 'first matching request event'):
            group(100, self.tmp, self.marker, rows)

    def test_closed_object_cannot_bind_to_old_open(self):
        rows = self.group_rows()
        read = next(r for r in rows if r.op == 'Read')
        rows.insert(rows.index(read), Event(read.ordinal - 1, 100, 200, 'Close', '3',
                                           {'FileObject': read.fields['FileObject']}))
        with self.assertRaisesRegex(VerificationError, 'wrong open path or object lifetime'):
            group(100, self.tmp, self.marker, rows)

    def test_rename_requires_both_paths_and_matching_operation_identity(self):
        for key, substitute in [('FileName', self.marker.replace('Volume5', 'Volume7')), ('FileObject', '999')]:
            rows = self.group_rows()
            next(r for r in rows if r.op == 'RenamePath').fields[key] = substitute
            with self.subTest(key=key), self.assertRaisesRegex(VerificationError, 'wrong destination or operation identity'):
                group(100, self.tmp, self.marker, rows)


if __name__ == '__main__':
    unittest.main()
