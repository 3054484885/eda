import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location(
    "verify_papers", Path(__file__).resolve().parents[1] / "scripts/verify_papers.py"
)
verify_papers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify_papers)


class PaperVerificationTests(unittest.TestCase):
    def test_keeps_human_review_when_identity_is_rechecked(self):
        previous = {
            "candidate_number": 33,
            "doi": "10.1038/example",
            "status": "identity-verified",
            "full_text_reviewed": True,
            "review_notes": "Publisher full text checked.",
        }
        current = {
            "candidate_number": 33,
            "doi": "10.1038/example",
            "status": "identity-verified",
            "full_text_reviewed": False,
        }

        merged = verify_papers.preserve_review(previous, current)

        self.assertTrue(merged["full_text_reviewed"])
        self.assertEqual(merged["review_notes"], "Publisher full text checked.")

    def test_transient_error_does_not_erase_verified_identity(self):
        previous = {
            "candidate_number": 59,
            "doi": "10.1371/example",
            "status": "identity-verified",
            "observed_title": "Verified title",
            "full_text_reviewed": False,
        }
        current = {
            "candidate_number": 59,
            "doi": "10.1371/example",
            "status": "unverified",
            "error": "HTTPError: 429",
        }

        merged = verify_papers.preserve_review(previous, current)

        self.assertEqual(merged["status"], "identity-verified")
        self.assertEqual(merged["observed_title"], "Verified title")
        self.assertEqual(merged["last_check_error"], "HTTPError: 429")


if __name__ == "__main__":
    unittest.main()
