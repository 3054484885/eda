"""Synthetic geometry and counterexamples. No licensed PDF or private ENET needed."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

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


class PadOrderTests(unittest.TestCase):
    def test_opposite_views_and_incomplete_drawing(self):
        rows = [dict(block=block, quote=quote) for block, labels in (
            (18, ["EXPOSED", " DIE PAD"]), (43, ["e", "0.50 BSC"]),
            (46, ["D2", "5.25", "5.30", "5.35"]), (47, ["E2", "5.25", "5.30", "5.35"]),
            (55, ["P-HWQFN048-7x7-0.50", audit.PACKAGE, "0.13 g"]), (56, ["Figure A2.2", "QFN 48-pin"])
        ) for quote in labels]
        for n, x, y in [(1, 169, 334), (12, 283, 334), (13, 302, 315), (24, 302, 201),
                        (25, 283, 182), (36, 169, 182), (37, 150, 201), (48, 150, 315)]:
            for block, v in [(28, y), (19, 810 - y)]:
                rows.append(dict(block=block, quote=str(n), bbox=(x-1, v-1, x+1, v+1)))
        self.assertEqual(len(audit.package_drawing(rows)), 33)
        for invalid in (rows[:-1], rows[1:], rows[:-1] + [dict(rows[-1], bbox=rows[-2]["bbox"])]):
            with self.assertRaises(ValueError):
                audit.package_drawing(invalid)

    @staticmethod
    def pads(pitch=19.685):
        rows = []
        for i in range(12):
            along = round((5.5 - i) * pitch, 1)
            for number, x, y in ((1+i, -133, along), (13+i, -along, -133),
                                 (25+i, 133, -along), (37+i, along, 133)):
                rows.append(dict(number=str(number), x=x, y=y, layer=1))
        rows.append(dict(number="49", x=0, y=0, layer=1))
        return rows

    def test_arbitrary_order_and_global_translation(self):
        rows = self.pads()
        audit.check_pad_order(rows[::-1])
        audit.check_pad_order([dict(p, x=p["x"] + 3260.4, y=p["y"] - 780.3) for p in rows])

    def test_order_preserving_translation_against_source_placement(self):
        local = self.pads()
        world = [dict(p, x=p["x"] + 100, y=p["y"] - 200) for p in local]
        links = {p["number"]: {"template": p, "host": q} for p, q in zip(local, world, strict=True)}
        result = audit.check_pad_placement([0, 0], [100, -200], [100, -200.00000000000003], links)
        self.assertEqual(audit.Decimal(result["y"]["anchor_delta_mil"]), audit.Decimal("3e-14"))
        for row in world:
            row["x"] += 100
        audit.check_pad_order(world)
        with self.assertRaisesRegex(ValueError, "source anchor"):
            audit.check_pad_placement([0, 0], [100, -200], [100, -200], links)

    def test_placement_uses_template_origin_and_limits_anchor_drift(self):
        links = {"49": {"template": {"x": 4, "y": 6}, "host": {"x": 200.05, "y": 300}}}
        result = audit.check_pad_placement([4, 6], [200, 300], [200, 300], links)
        self.assertEqual(result["x"]["max_pad_delta_mil"], "0.05")
        for origin, host_anchor in (([0, 0], [200, 300]), ([4, 6], [200, 300.05001]), ([4, 6], [True, 300])):
            with self.subTest(origin=origin, host_anchor=host_anchor), self.assertRaises(ValueError):
                audit.check_pad_placement(origin, [200, 300], host_anchor, links)

    def test_swapped_vss_numbers(self):
        rows = self.pads()
        for p in rows:
            p["number"] = {"6": "31", "31": "6"}.get(p["number"], p["number"])
        with self.assertRaises(ValueError):
            audit.check_pad_order(rows)

    def test_mirror_wrong_pitch_and_missing_pad(self):
        rows = self.pads()
        for case, invalid in (("mirror", [dict(p, x=-p["x"]) for p in rows]),
                              ("pitch", self.pads(pitch=15)), ("missing", rows[1:])):
            with self.subTest(case=case), self.assertRaises(ValueError):
                audit.check_pad_order(invalid)

    def test_invalid_pad_fields(self):
        for number, field, value in (
            ("1", "number", "2"), ("1", "number", "01"), ("1", "number", 1),
            ("1", "layer", 2), ("1", "layer", True),
            ("1", "x", -110), ("49", "y", 10), ("49", "x", False),
            ("1", "x", float("nan")), ("49", "y", float("inf")),
        ):
            with self.subTest(number=number, field=field, value=value), self.assertRaises(ValueError):
                rows = self.pads()
                next(p for p in rows if p["number"] == number)[field] = value
                audit.check_pad_order(rows)

    @patch("builtins.print")
    @patch.object(audit, "limited_bytes", return_value=b"pdf")
    @patch.object(audit, "replay", side_effect=FileNotFoundError)
    def test_sealed_run_missing_or_mixed_with_legacy_inputs(self, replay, read, output):
        for extra in (["dummy.enet", "uid"], ["dummy.enet"], []):
            with self.subTest(extra=extra), patch.object(
                    sys, "argv", ["audit", "dummy.pdf", *extra, "--sealed-run", "missing"]):
                self.assertEqual(audit.main(), 2)
                if extra:
                    read.assert_not_called()
                    replay.assert_not_called()
        replay.assert_called_once_with(b"pdf", Path("missing"))
        self.assertEqual(output.call_count, 3)

    def test_reject_changed_or_crossed_capture_and_wrong_family(self):
        with patch.object(audit, "limited_bytes", return_value=b"untrusted"):
            for digest in (audit.PROBE, audit.BOARD):
                with self.assertRaises(ValueError):
                    audit.sealed_bytes(Path("capture"), digest)
        with patch.dict(audit.PROFILES, {audit.sha256(b"wrong").hexdigest(): ("rev", "RA4", 13)}):
            with self.assertRaisesRegex(ValueError, "wrong family"):
                audit.replay(b"wrong", Path("missing"))

    def test_rounding_window_boundary(self):
        rows = self.pads()
        rows[0]["x"] = -133.05
        audit.check_pad_order(rows)
        rows[0]["x"] = -133.05001
        with self.assertRaises(ValueError):
            audit.check_pad_order(rows)
