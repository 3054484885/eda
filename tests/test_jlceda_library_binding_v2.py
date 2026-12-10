"""Run the deletion-retaining native library consumer's failure fixtures."""
import os
from pathlib import Path
import subprocess
import unittest

class NativeLibraryV2Tests(unittest.TestCase):
    def test_typescript_failure_and_provenance_fixtures(self):
        root=Path(__file__).resolve().parents[1]
        self.assertTrue(os.environ.get('TEMP','').lower().startswith('d:'))
        result=subprocess.run(['node','--test','test/native-library-binding-v2.test.mjs'],
            cwd=root/'adapters/jlceda',capture_output=True,text=True,encoding='utf-8',timeout=60)
        self.assertEqual(result.returncode,0,result.stdout+result.stderr)

if __name__=='__main__': unittest.main()
