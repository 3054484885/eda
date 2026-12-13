import base64
import io
import json
from pathlib import Path
import sys
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from library_import_archives import extract_pair


class LibraryImportArchiveTests(unittest.TestCase):
    def archive(self, files):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED) as output:
            for name, content in files.items():
                output.writestr(name, content)
        return base64.b64encode(stream.getvalue()).decode('ascii')

    def pair(self):
        header = '{"type":"DOCHEAD","ticket":1}||{"docType":"SYMBOL","uuid":"' + '1' * 16 + '"}|\n'
        return {
            'source_base64': self.archive({'part.elibu': header, 'device2.json': json.dumps({'devices': {}, 'symbols': {}, 'footprints': {}})}),
            'target_base64': self.archive({'part.epru': header, 'project2.json': '{"title":"Target"}'})}

    def test_extracts_original_bytes_without_files_or_engineering_claim(self):
        result = extract_pair(self.pair())
        self.assertIn('DOCHEAD', result['source']['source_text'])
        self.assertEqual(result['target']['inventory']['host_verification'], 'not-run')
        self.assertFalse(result['source']['inventory']['migration_ready'])

    def test_rejects_encoding_limits_unrelated_formats_and_unsafe_members(self):
        for change in (
                lambda v: v.update(source_base64=v['source_base64'] + '='),
                lambda v: v.update(target_base64=v['source_base64']),
                lambda v: v.update(target_base64='a' * 700001),
                lambda v: v.update(code='execute'),
                lambda v: v.update(target_base64=self.archive({'../bad': 'data', 'p.epru': 'source', 'project2.json': '{"title":"Target"}'}))):
            with self.subTest(change=change):
                value = self.pair()
                change(value)
                with self.assertRaises(ValueError):
                    extract_pair(value)


if __name__ == '__main__':
    unittest.main()
