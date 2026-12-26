import hashlib
import io
import json
import unittest
import zipfile

from scripts.native_e5_archive import compare_archive


def row(kind, data, **shell):
    return (json.dumps({'type': kind, **shell}) + '||' + json.dumps(data) + '|\n').encode()


def doc(kind, uuid, **fields):
    return (row('DOCHEAD', {'docType': kind, 'uuid': uuid, 'client': 'test'}) +
            row('META', fields, ticket=1, id='META'))


class NativeArchiveTest(unittest.TestCase):
    def setUp(self):
        self.files = {}
        self.documents = []
        self.board = doc('BOARD', 'b', title='Main')
        self.add('SCH', 's', 'S.ecfg', 'S', board='b')

    def add(self, kind, uuid, path, title, **meta):
        raw = doc(kind, uuid, title=title, **meta)
        self.files[path] = raw
        self.documents.append(dict(doc_type=kind, uuid=uuid, name=title, path=path,
                                   sha256=hashlib.sha256(raw).hexdigest(), board=meta.get('board'),
                                   parent=meta.get('simSchematic'), manifest_doc_type=meta.get('docType')))

    def compare(self, body=None, *, title='Demo', default='', config=None, extra=b''):
        if body is None:
            body = self.board + b''.join(self.files.values())
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as z:
            z.writestr('project2.json', json.dumps({'title': title}))
            z.writestr('Demo.epru', body + extra + doc('CONFIG', 'CONFIG', defaultSheet=default if config is None else config))
        return compare_archive(archive.getvalue(), 'Demo', default, [{'uuid': 'b', 'name': 'Main'}],
                               self.documents, self.files)

    def test_identity_and_body_equality_are_distinct(self):
        report = self.compare()
        self.assertIsNone(report['default_sheet']['matched_kind'])
        self.assertIs(report['documents'][0]['ordered_body_payloads_equal'], True)
        changed = self.compare(extra=row('RULE', {'value': 2}, ticket=2, id='r'))
        self.assertIs(changed['documents'][0]['ordered_body_payloads_equal'], False)
        self.assertEqual(changed['documents'][0]['unmatched_archive_payloads'], {'RULE': 1})

    def test_reordered_content_and_axis_changes_have_distinct_diagnostics(self):
        for y in (7, -7):
            before = row('LINE', {'y': 7}, ticket=2, id='segment')
            after = row('LINE', {'y': y}, ticket=2, id='segment')
            self.files['S.ecfg'] = doc('SCH', 's', title='S', board='b') + before
            self.documents[0]['sha256'] = hashlib.sha256(self.files['S.ecfg']).hexdigest()
            h, m, _ = self.files['S.ecfg'].splitlines(keepends=True)
            result = self.compare(self.board + h + after + m)['documents'][0]
            self.assertFalse(result['ordered_body_payloads_equal'])
            self.assertEqual(result['unmatched_source_payloads'], {} if y == 7 else {'LINE': 1})
            self.assertEqual(result['axis_field_diagnostic']['sign_flip'], int(y < 0))

    def test_default_can_match_a_device_instead_of_a_page(self):
        report = self.compare(default='d', extra=doc('DEVICE', 'd', title='Drawing-Symbol_A4'))
        self.assertEqual(report['default_sheet']['matched_kind'], 'DEVICE')
        self.assertEqual(report['default_sheet']['meaning'], 'unknown')
        self.assertEqual(report['default_sheet']['title'], 'Drawing-Symbol_A4')
        with self.assertRaises(ValueError):
            self.compare(default='d', config='')

    def test_update_time_does_not_override_board_identity(self):
        update = row('META_MODIFY', {'updateTime': 10}, ticket=2, id='META_MODIFY')
        report = self.compare(self.board + update + self.files['S.ecfg'])
        self.assertEqual(report['boards'][0]['archive']['update_only_lines'], [3])

    def test_reject_source_only_rename_and_control_in_auxiliary_document(self):
        base = self.board + self.files['S.ecfg']
        lib = doc('SYMBOL', 'symbol', title='Library')
        delete = row('DELETE_DOC', {'uuid': 's'}, id='deleted', ticket=3)
        with self.assertRaisesRegex(ValueError, 'control'):
            self.compare(base + lib + delete)
        for extra in (lib + delete, row('META_MODIFY', {'title': 'X'}, ticket=3, id='META_MODIFY')):
            raw = doc('SCH', 's', title='S', board='b') + extra
            self.files['S.ecfg'] = raw
            self.documents[0]['sha256'] = hashlib.sha256(raw).hexdigest()
            with self.assertRaisesRegex(ValueError, 'control|mutation'):
                self.compare(base)

    def test_reject_project_title_and_source_digest_mismatches(self):
        with self.assertRaises(ValueError):
            self.compare(title='Other')
        self.documents[0]['sha256'] = '0' * 64
        with self.assertRaises(ValueError):
            self.compare()

    def test_reject_incomplete_ambiguous_and_conflicting_archive_identities(self):
        s = self.files['S.ecfg']
        for label, body in {
            'missing board': s,
            'wrong board UUID': doc('BOARD', 'c', title='Main') + s,
            'wrong board name': doc('BOARD', 'b', title='Other') + s,
            'missing schematic': self.board,
            'wrong board parent': self.board + doc('SCH', 's', title='S', board='c'),
            'wrong schematic title': self.board + doc('SCH', 's', title='Other', board='b'),
            'duplicate schematic': self.board + s + s,
            'duplicate META': self.board + s + row('META', {'title': 'S', 'board': 'b'}, id='META', ticket=1),
            'control': self.board + s + row('EDIT_HEAD', {}, id='edit', ticket=1),
            'null ticket': self.board + s.replace(b'"ticket": 1', b'"ticket": null'),
            'extra schematic': self.board + s + doc('SCH', 't', title='T', board='b'),
            'unknown type': self.board + s + doc('UNKNOWN', 't', title='T'),
            'renaming history': self.board + s + row('META_MODIFY', {'title': 'Other'}, ticket=2, id='META_MODIFY'),
        }.items():
            with self.subTest(label=label), self.assertRaises(ValueError):
                self.compare(body)

    def test_simulation_parent_and_kind_must_match_even_outside_host_tree(self):
        self.add('SIMULATION_SCH', 'g', 'Group.ecfg', 'Group')
        self.add('SIMULATION', 'p', 'Sim.esch2', 'Sim', simSchematic='g', docType=8)
        self.assertEqual(len(self.compare()['documents']), 3)
        prefix = self.board + self.files['S.ecfg'] + self.files['Group.ecfg']
        for parent, kind in [('wrong', 8), ('g', 9)]:
            with self.subTest(parent=parent, kind=kind), self.assertRaises(ValueError):
                self.compare(prefix + doc('SIMULATION', 'p', title='Sim', simSchematic=parent, docType=kind))
