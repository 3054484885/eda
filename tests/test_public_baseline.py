"""Failure evidence must survive optimized Python and unsafe output paths."""
import os
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]


class PublicBaselineTests(unittest.TestCase):
    def test_optimized_python_still_rejects_failed_verification(self):
        code = "import verify_public_baseline as v; v.require(False, 'restore failed')"
        env = dict(os.environ, PYTHONPATH=str(ROOT / 'scripts'))
        result = subprocess.run([sys.executable, '-O', '-c', code], cwd=ROOT, env=env,
                                capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('restore failed', result.stderr)

    def test_output_outside_checkout_runtime_is_rejected_before_creation(self):
        output = ROOT / 'artifacts' / 'must-not-be-created-by-baseline-test'
        self.assertFalse(output.exists())
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/verify_public_baseline.py'),
                                 '--run-dir', str(output)], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('inside this checkout .runtime', result.stderr)
        self.assertFalse(output.exists())

    def test_existing_output_is_never_overwritten(self):
        output = ROOT / '.runtime'
        output.mkdir(exist_ok=True)
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/verify_public_baseline.py'),
                                 '--run-dir', str(output)], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('must not exist', result.stderr)
