import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
import elibz2_source as lib

DEVICE, SYMBOL, FOOTPRINT = 'a'*16, 'b'*16, 'c'*16


def metadata():
    return dict(devices={DEVICE:dict(uuid=DEVICE, attributes={'Symbol':SYMBOL, 'Footprint':FOOTPRINT,
                                                           'Value':'10kΩ', '3D Model':'d'*32})},
                symbols={SYMBOL:dict(uuid=SYMBOL)}, footprints={FOOTPRINT:dict(uuid=FOOTPRINT)})


def source():
    return ''.join(json.dumps(dict(type='DOCHEAD', ticket=1))+'||'+json.dumps(
        dict(uuid=uuid, docType=kind, client='client'))+'|\n' for kind, uuid in
        [('SYMBOL',SYMBOL),('SYMBOL',SYMBOL),('FOOTPRINT',FOOTPRINT)]).encode()


def archive(meta=None, body=None, extra=()):
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('library.elibu', source() if body is None else body)
        z.writestr('device2.json', json.dumps(metadata() if meta is None else meta, ensure_ascii=False))
        for path, value in extra:
            z.writestr(path,value)
    return stream.getvalue()


class LibraryArchiveTests(unittest.TestCase):
    def test_inventory_retains_history_and_defaults_without_migration_claim(self):
        raw=archive()
        report, original=lib.inspect_bytes(raw)
        self.assertEqual(original,source())
        self.assertEqual(report['summary']['header_occurrences'],3)
        self.assertEqual(report['source']['documents'][1]['header_occurrences'],2)
        self.assertEqual(report['summary']['unresolved_known_edges'],0)
        self.assertEqual(report['additional_dependencies'][0]['state'],'not-resolved')
        self.assertEqual(report['library_metadata']['devices'][DEVICE]['attributes']['Value'],'10kΩ')
        for key in ('archive_identity_verified','migration_ready','engineering_verified'):
            self.assertIs(report[key],False)
        self.assertEqual(report['source']['history_resolution'],'not-run')

    def test_missing_or_wrong_dependency_does_not_become_success(self):
        for change, state in [('metadata','missing-metadata'),('header','missing-source-header'),
                              ('empty','empty-reference'),('absent','missing-reference'),('invalid','invalid-reference')]:
            with self.subTest(change=change):
                m=metadata(); body=source()
                if change=='metadata': m['symbols']={}
                elif change=='header': body=b'\n'.join(source().splitlines()[2:])+b'\n'
                elif change=='empty': m['devices'][DEVICE]['attributes']['Symbol']=''
                elif change=='absent': del m['devices'][DEVICE]['attributes']['Symbol']
                else: m['devices'][DEVICE]['attributes']['Symbol']={}
                report,_=lib.inspect_bytes(archive(m,body))
                self.assertEqual(report['dependency_edges'][0]['state'],state)
                self.assertEqual(report['summary']['unresolved_known_edges'],1)

    def test_path_case_alias_traversal_and_file_directory_collision_rejected(self):
        for extra in [[('../escape',b'x')],[('DEVICE2.JSON',b'{}')],[('a',b'x'),('a/b',b'y')],
                      [('other.elibu',source())]]:
            with self.subTest(extra=extra),self.assertRaises(ValueError):
                lib.inspect_bytes(archive(extra=extra))
        # ZipInfo normalizes backslashes on Windows when constructing a fixture;
        # mutate both stored names to test the actual archive boundary instead.
        raw=archive(extra=[('x/file',b'x')]).replace(b'x/file',b'x\\file')
        with self.assertRaises(ValueError):lib.inspect_bytes(raw)

    def test_metadata_uuid_mismatch_duplicate_keys_and_nonfinite_rejected(self):
        m=metadata();m['symbols'][SYMBOL]['uuid']=FOOTPRINT
        with self.assertRaisesRegex(ValueError,'UUID mismatch'):lib.inspect_bytes(archive(m))
        for raw in [b'{"a":1,"a":2}',b'{"a":NaN}',b'{"a":1e999}',b'{"a":9007199254740993}']:
            with self.subTest(raw=raw), self.assertRaises(ValueError):lib.strict_metadata_json(raw)

    def test_bad_source_and_oversize_fail_without_history_replay(self):
        report,_=lib.inspect_bytes(archive(body=source().rstrip(b'\n|')))
        self.assertEqual(report['summary']['header_occurrences'],3)
        for body in [b'',b'not a source',source()+b'{"type":"DOCHEAD"}||{}|\n',
                     source()+b'{"type":"ATTR","type":"PIN"}||{}|\n']:
            with self.subTest(body=body[:30]),self.assertRaises(ValueError):
                lib.inspect_bytes(archive(body=body))
        with self.assertRaises(ValueError):lib.inspect_bytes(b'PK\x03\x04'+b'x'*lib.MAX_ARCHIVE)

    def test_new_output_only_and_original_unchanged(self):
        with tempfile.TemporaryDirectory() as root:
            base=Path(root);path=base/'input.elibz2';raw=archive();path.write_bytes(raw)
            output=base/'observed'
            result=lib.inspect_file(path,output)
            self.assertIs(result['migration_ready'],False)
            self.assertEqual(path.read_bytes(),raw)
            original=(output/'inventory.json').read_bytes()
            with self.assertRaises(FileExistsError):lib.inspect_file(path,output)
            self.assertEqual((output/'inventory.json').read_bytes(),original)
            self.assertEqual((output/'source.elibu').read_bytes(),source())


if __name__=='__main__':unittest.main()
