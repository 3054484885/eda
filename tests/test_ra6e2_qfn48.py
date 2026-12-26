"""Synthetic geometry and counterexamples. No licensed PDF or private ENET needed."""
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import ra6e2_qfn48 as audit


def figure():
    rows = []
    for i in range(12):
        x, y = 247.6 + 7.09 * i, 161.8 + 7.09 * i
        for n, u, v, a, b, direction in (
            (1 + i, x, 253, x, 263, (0, -1)),
            (24 - i, 341, y, 351, y, (1, 0)),
            (36 - i, x, 150, x, 140, (0, -1)),
            (37 + i, 232, y, 221, y, (1, 0)),
        ):
            for text, p, q in [(str(n), u, v), ("VSS" if n in (6, 31) else f"P{n}", a, b)]:
                rows.append(dict(quote=text, direction=direction, bbox=(p-1, q-1, p+1, q+1)))
    return rows


class FigureTests(unittest.TestCase):
    def setUp(self):
        self.rows = figure()
        self.pins = audit.pair_pins(self.rows[::-1])
        self.doc = dict(base="R7FA6E2BB3CNE", pins=self.pins)
        self.project = {k: dict(number=k, name=v["name"]["quote"], props={"Pin Number": k})
                        for k, v in self.pins.items()}
        self.project["49"] = dict(number="49", name="EP", props={"Pin Number": "49"})
        self.props = {"Unique ID": "x", "Manufacturer Part": audit.MPN, "Datasheet": "local",
                      "FootprintName": "QFN-48_L7.0-W7.0-P0.50-TL-EP5.3"}

    def report(self):
        item = dict(props=self.props, pinInfoMap=self.project)
        raw = json.dumps(dict(version="2.0.0", components={"x": item})).encode()
        return audit.compare(self.doc, raw, "x")

    def test_reordered_text_duplicate_supply_names_and_no_ep_authority(self):
        for k, v in self.pins.items():
            self.assertEqual(v["name"]["quote"], "VSS" if k in ("6", "31") else "P"+k)
        result = self.report()
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["base_mpn"], "matches")
        for key in ("pin_pad_authority", "ordering_suffix", "common_revision"):
            self.assertEqual(result[key], "unknown")

    def test_identical_pin_names_cannot_rescue_wrong_family(self):
        self.doc["base"] = "R7FA4E2B93CNE"
        result = self.report()
        self.assertEqual(result["name_mismatch_numbers"], [])
        self.assertEqual(result["base_mpn"], "conflict")
        self.assertEqual(result["status"], "blocked")

    def test_duplicate_identity_or_contradictory_part(self):
        item = dict(props=self.props, pinInfoMap=self.project)
        raw = json.dumps(dict(version="2.0.0", components={"x": item, "y": item})).encode()
        with self.assertRaises(ValueError):
            audit.compare(self.doc, raw, "x")
        self.props["LCSC Part Name"] = "unrelated"
        with self.assertRaises(ValueError):
            self.report()

    def test_different_pin_name(self):
        self.project["1"]["name"] = "P2"
        self.assertEqual(self.report()["name_mismatch_numbers"], ["1"])

    def test_missing_duplicated_or_displaced(self):
        for rows in (self.rows[:-1], self.rows + self.rows[:1],
                     [self.rows[2]] + self.rows[1:], self.rows[:1] + [self.rows[3]] + self.rows[2:],
                     [dict(self.rows[0], bbox=(0, 0, 1, 1))] + self.rows[1:]):
            with self.assertRaises(ValueError):
                audit.pair_pins(rows)

    def test_wrong_suffix_package_or_uid(self):
        for key in ("Manufacturer Part", "FootprintName", "Unique ID"):
            original = self.props[key]
            self.props[key] += "X"
            with self.assertRaises(ValueError):
                self.report()
            self.props[key] = original

    def test_unknown_or_inconsistent_pin(self):
        for field, value in (("name", ""), ("number", "01"), ("props", {"Pin Number": "2"})):
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.project["1"] = dict(number="1", name="P1", props={"Pin Number": "1"})
                self.project["1"][field] = value
                self.report()
        del self.project["49"]
        with self.assertRaises(ValueError):
            self.report()

    def test_unpinned_bytes_and_duplicate_keys(self):
        with self.assertRaises(KeyError):
            audit.inspect_pdf(b"%PDF-1.7")
        with self.assertRaises(ValueError):
            audit.compare(self.doc, b'{"components":{}, "components":{}}', "x")
