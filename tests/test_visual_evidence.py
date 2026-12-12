import base64
import copy
import hashlib
import json
import struct
import unittest
from unittest.mock import patch

import pymupdf

from scripts import llm_provider as provider
from scripts import visual_evidence as visual
from tests.test_llm_provider import FakeResponse, request, response


def pdf_bytes(*, rotation=0, large=False):
    with pymupdf.open() as pdf:
        page = pdf.new_page(width=10000 if large else 300, height=10000 if large else 200)
        page.insert_text((30, 50), "VOUT = 3.3 V")
        page.draw_line((30, 80), (180, 80))
        page.set_rotation(rotation)
        pdf.new_page(width=200, height=100)
        return pdf.tobytes()


class VisualEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.pdf = pdf_bytes()

    def test_source_pages_and_image_hashes_bind_actual_pixels(self):
        rendered = visual.render_pdf_evidence(self.pdf, [2, 1])
        self.assertEqual(rendered["source_sha256"], hashlib.sha256(self.pdf).hexdigest())
        self.assertEqual([page["physical_page"] for page in rendered["pages"]], [2, 1])
        for page in rendered["pages"]:
            raw = base64.b64decode(page["image_url"].split(",", 1)[1])
            self.assertEqual(hashlib.sha256(raw).hexdigest(), page["image_sha256"])
            pixmap = pymupdf.Pixmap(raw)
            self.assertEqual((pixmap.width, pixmap.height), (page["width"], page["height"]))

    def test_rotation_is_recorded_but_pixels_use_unrotated_coordinates(self):
        page = visual.render_pdf_evidence(pdf_bytes(rotation=90), [1], dpi=72)["pages"][0]
        self.assertEqual(page["source_rotation"], 90)
        self.assertEqual(page["bbox"], [0, 0, 300, 200])
        self.assertEqual((page["width"], page["height"]), (300, 200))

    def test_invalid_page_and_render_budgets_fail_without_partial_results(self):
        for pages in ([], [1, 1], [0], [True], [3], list(range(1, 10))):
            with self.subTest(pages=pages), self.assertRaises(visual.VisualEvidenceError):
                visual.render_pdf_evidence(self.pdf, pages)
        for dpi in (71, 201, True, 120.5):
            with self.subTest(dpi=dpi), self.assertRaises(visual.VisualEvidenceError):
                visual.render_pdf_evidence(self.pdf, [1], dpi=dpi)
        with patch.object(pymupdf.Page, "get_pixmap") as render:
            with self.assertRaisesRegex(visual.VisualEvidenceError, "pixel limit"):
                visual.render_pdf_evidence(pdf_bytes(large=True), [1])
            render.assert_not_called()

    def test_invalid_and_encrypted_pdfs_are_not_empty_successes(self):
        for raw in (b"", b"not a pdf", "not bytes"):
            with self.assertRaises(visual.VisualEvidenceError):
                visual.render_pdf_evidence(raw, [1])
        with pymupdf.open(stream=self.pdf, filetype="pdf") as pdf:
            encrypted = pdf.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256,
                                   owner_pw="owner", user_pw="reader")
        with self.assertRaisesRegex(visual.VisualEvidenceError, "encrypted"):
            visual.render_pdf_evidence(encrypted, [1])

    @patch("scripts.llm_provider.urllib.request.build_opener")
    def test_rendered_page_reaches_provider_with_manifest_and_fixed_system_rule(self, opener):
        messages, manifest = visual.build_visual_messages(self.pdf, [1], task="extract reference circuit")
        opener.return_value.open.return_value = FakeResponse(response({"value": 3}))
        result = provider.complete_json(request(messages=messages))
        body = json.loads(opener.return_value.open.call_args.args[0].data)
        self.assertEqual(result.content, {"value": 3})
        self.assertEqual(body["messages"][0]["content"], provider.SYSTEM_EVIDENCE_RULE)
        parts = body["messages"][2]["content"]
        self.assertEqual(parts[1]["text"], "P0001")
        self.assertTrue(parts[2]["image_url"]["url"].startswith("data:image/png;base64,"))
        self.assertEqual(json.loads(parts[0]["text"])["visual_evidence_untrusted"], manifest)
        self.assertNotIn("base64", json.dumps(manifest))

    @patch("scripts.llm_provider.urllib.request.build_opener")
    def test_external_urls_paths_invalid_pngs_and_unknown_parts_fail_before_network(self, opener):
        messages, _ = visual.build_visual_messages(self.pdf, [1], task="extract")
        for value in ("https://example.org/picture.png", "file:///D:/secret.png",
                      "data:image/png;base64,@@@", "data:image/png;base64,YWJj"):
            bad = copy.deepcopy(messages)
            bad[0]["content"][2]["image_url"]["url"] = value
            with self.subTest(value=value), self.assertRaises(provider.ProviderConfigurationError):
                provider.complete_json(request(messages=bad))
        bad = copy.deepcopy(messages)
        bad[0]["content"][2]["image_url"]["extra"] = "unapproved"
        with self.assertRaises(provider.ProviderConfigurationError):
            provider.complete_json(request(messages=bad))
        for invalid_detail in ([], {}, None, 1):
            bad = copy.deepcopy(messages)
            bad[0]["content"][2]["image_url"]["detail"] = invalid_detail
            with self.assertRaises(provider.ProviderConfigurationError):
                provider.complete_json(request(messages=bad))
        for invalid_role in ([], {}):
            with self.assertRaises(provider.ProviderConfigurationError):
                provider.complete_json(request(messages=[{"role": invalid_role, "content": "x"}]))
        opener.assert_not_called()

    @patch("scripts.llm_provider.urllib.request.build_opener")
    def test_oversized_image_header_is_rejected_before_decoder(self, opener):
        header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + struct.pack(">II", 10000, 10000) + b"\x00" * 9
        parts = [{"type": "image_url", "image_url": {
            "url": "data:image/png;base64," + base64.b64encode(header).decode(), "detail": "high"}}]
        with patch.object(pymupdf, "Pixmap") as decoder:
            with self.assertRaisesRegex(provider.ProviderConfigurationError, "pixel limit"):
                provider.complete_json(request(messages=[{"role": "user", "content": parts}]))
            decoder.assert_not_called()
        opener.assert_not_called()

    def test_truncated_png_with_valid_header_is_rejected(self):
        header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + struct.pack(">II", 10, 10) + b"\x00" * 9
        with self.assertRaisesRegex(provider.ProviderConfigurationError, "cannot be decoded"):
            provider._validate_png_url("data:image/png;base64," + base64.b64encode(header).decode())

    @patch("scripts.llm_provider.urllib.request.build_opener")
    def test_image_count_total_body_and_assistant_image_rejected_before_network(self, opener):
        messages, _ = visual.build_visual_messages(self.pdf, [1], task="extract")
        image = messages[0]["content"][2]
        invalid = [
            [{"role": "user", "content": [image] * 9}],
            [{"role": "assistant", "content": [image]}],
            [{"role": "user", "content": [{"type": "audio", "data": "a"}]}],
        ]
        for bad in invalid:
            with self.assertRaises(provider.ProviderConfigurationError):
                provider.complete_json(request(messages=bad))
        with patch.object(provider, "MAX_REQUEST_BYTES", 100):
            with self.assertRaisesRegex(provider.ProviderConfigurationError, "request exceeds"):
                provider.complete_json(request(messages=messages))
        opener.assert_not_called()


if __name__ == "__main__":
    unittest.main()
