"""Synthetic geometry and CAD counterexamples without vendor or private inputs."""
from copy import deepcopy
import json
from pathlib import Path
from struct import pack, pack_into
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import ra6e2_qfn48 as audit
import ra6e2_qfn48_cad as cad_source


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


class CadCliTests(unittest.TestCase):
    def test_existing_input_modes_preserve_output_and_exit_status(self):
        for arguments, expected_reader in (
            (["dummy.pdf", "dummy.enet", "uid"], "compare"),
            (["dummy.pdf", "--sealed-run", "run"], "replay"),
        ):
            for mismatches, exit_code in (([], 0), (["1"], 1)):
                with self.subTest(arguments=arguments, mismatches=mismatches):
                    report = dict(base_mpn="matches", name_mismatch_numbers=mismatches,
                                  status="blocked", pin_pad_authority="unknown")
                    with (
                        patch.object(sys, "argv", ["audit", *arguments]),
                        patch.object(audit, "limited_bytes", side_effect=[b"pdf", b"enet"]),
                        patch.object(audit, "inspect_pdf", return_value={"base": "legacy"}),
                        patch.object(audit, "compare", return_value=report) as compare,
                        patch.object(audit, "replay", return_value=report) as replay,
                        patch("builtins.print") as output,
                    ):
                        self.assertEqual(audit.main(), exit_code)

                    output.assert_called_once_with(json.dumps(report, sort_keys=True, allow_nan=False))
                    if expected_reader == "compare":
                        compare.assert_called_once_with({"base": "legacy"}, b"enet", "uid")
                        replay.assert_not_called()
                    else:
                        replay.assert_called_once_with(b"pdf", Path("run"))
                        compare.assert_not_called()

    def test_cad_requires_sealed_mode_before_reading_input(self):
        for arguments in (["dummy.pdf", "dummy.enet", "uid"],
                          ["dummy.pdf", "dummy.enet", "uid", "--sealed-run", "run"]):
            with (
                self.subTest(arguments=arguments),
                patch.object(sys, "argv", ["audit", *arguments, "--cad", "vendor.zip"]),
                patch.object(audit, "limited_bytes") as read,
                patch.object(audit, "replay") as replay,
                patch("builtins.print") as output,
            ):
                self.assertEqual(audit.main(), 2)
                read.assert_not_called()
                replay.assert_not_called()
                output.assert_called_once_with('{"status":"blocked","error":"unsupported-or-invalid-input"}')

    def test_cad_sealed_mode_reads_original_and_passes_parsed_cad_to_replay(self):
        archive = Path.cwd() / "vendor.zip"
        parsed_cad = {"document_id": "X0162054"}
        inspect = Mock(return_value=parsed_cad)
        report = dict(base_mpn="matches", name_mismatch_numbers=[], status="blocked",
                      manufacturer_cad=parsed_cad)
        arguments = ["audit", "dummy.pdf", "--sealed-run", "run", "--cad", str(archive)]
        with (
            patch.object(sys, "argv", arguments),
            patch.dict(sys.modules, {"ra6e2_qfn48_cad": SimpleNamespace(inspect_cad=inspect)}),
            patch.object(audit, "limited_bytes", side_effect=[b"pdf", b"cad"]) as read,
            patch.object(audit, "replay", return_value=report) as replay,
            patch("builtins.print") as output,
        ):
            self.assertEqual(audit.main(), 0)

        self.assertEqual(read.call_count, 2)
        read.assert_any_call(archive.resolve(), 4 * 1024 * 1024)
        inspect.assert_called_once_with(b"cad")
        replay.assert_called_once_with(b"pdf", Path("run"), cad=parsed_cad)
        output.assert_called_once_with(json.dumps(report, sort_keys=True, allow_nan=False))


class CadComparisonTests(unittest.TestCase):
    def setUp(self):
        local_pads = {p["number"]: p for p in PadOrderTests.pads()}
        self.report = dict(
            status="blocked", pin_pad_authority="unknown", common_revision="unknown",
            mpn=audit.MPN, project_ep="49",
            pads={n: {"template": p} for n, p in local_pads.items()},
        )
        self.report["pads"]["49"]["shape_mil"] = dict(padType="RECT", width=208.661, height=208.661)
        self.schematic = {n: {"name": "EP" if n == "49" else f"P{n}"} for n in local_pads}
        self.cad = {
            "symbol_pins": {n: dict(name="EPAD" if n == "49" else f"P{n}", offset=int(n) * 50)
                            for n in local_pads},
            "variants": {variant: {"pads": {
                n: dict(x=round(p["x"] * 10000), y=round(p["y"] * 10000) + 1, offset=int(n) * 200)
                for n, p in local_pads.items()
            }} for variant in ("L", "M", "N")},
        }
        for variant in self.cad["variants"].values():
            variant["pads"]["49"].update(layer=1, shape_code=2, hole=0, width=2086614, height=2086614)

    def compare(self):
        return audit.compare_cad(self.report, self.schematic, self.cad)

    def test_all_pins_compared_without_upgrading_legacy_report(self):
        original = deepcopy((self.report, self.schematic, self.cad))
        result = self.compare()
        self.assertEqual(result["compared_pins"], 49)
        self.assertEqual(result["name_mismatch_numbers"], ["49"])
        self.assertEqual(result["exposed_pad"],
                         {"number": "49", "manufacturer_name": "EPAD", "project_name": "EP"})
        self.assertEqual(result["instance_pin_pad_authority"], "unknown")
        self.assertEqual(result["common_revision"], "unknown")
        self.assertEqual(set(result["variant_geometry"]), {"L", "M", "N"})
        for variant in result["variant_geometry"].values():
            self.assertEqual(audit.Decimal(variant["max_exposed_pad_size_delta_mil"]), audit.Decimal("0.0004"))
        self.assertEqual((self.report, self.schematic, self.cad), original)

    def test_geometry_separates_radial_and_tangential_offsets_by_variant(self):
        self.cad["variants"]["L"]["pads"]["1"]["x"] -= 7000
        self.cad["variants"]["N"]["pads"]["13"]["y"] -= 20000
        self.cad["variants"]["N"]["pads"]["13"]["x"] += 250
        geometry = self.compare()["variant_geometry"]
        for variant, radial, tangential in (("L", "0.7", "0"), ("M", "0", "0"), ("N", "2", "0.025")):
            with self.subTest(variant=variant):
                self.assertEqual(audit.Decimal(geometry[variant]["max_radial_mil"]), audit.Decimal(radial))
                self.assertEqual(audit.Decimal(geometry[variant]["max_tangential_mil"]), audit.Decimal(tangential))

    def test_missing_ep_or_noncanonical_number_rejected_on_each_side(self):
        for target in ("source template", "schematic", "vendor symbol", "vendor footprint"):
            for noncanonical in (False, True):
                with self.subTest(target=target, noncanonical=noncanonical):
                    report, schematic, cad = deepcopy((self.report, self.schematic, self.cad))
                    pins = {
                        "source template": report["pads"],
                        "schematic": schematic,
                        "vendor symbol": cad["symbol_pins"],
                        "vendor footprint": cad["variants"]["M"]["pads"],
                    }[target]
                    missing = pins.pop("49")
                    if noncanonical:
                        pins["049"] = missing
                    with self.assertRaises(ValueError):
                        audit.compare_cad(report, schematic, cad)

    def test_mirrored_or_swapped_geometry_cannot_match_another_variant(self):
        for mismatch in ("mirror", "swap"):
            with self.subTest(mismatch=mismatch):
                cad = deepcopy(self.cad)
                pads = cad["variants"]["M"]["pads"]
                if mismatch == "mirror":
                    for pad in pads.values():
                        pad["x"] = -pad["x"]
                else:
                    pads["6"], pads["31"] = pads["31"], pads["6"]
                with self.assertRaises(ValueError):
                    audit.compare_cad(self.report, self.schematic, cad)

    def test_exposed_pad_wrong_size_hole_layer_or_shape_rejected(self):
        for field, value in (("width", 2000000), ("height", 2200000), ("hole", 1),
                             ("layer", 2), ("shape_code", 1)):
            with self.subTest(field=field):
                cad = deepcopy(self.cad)
                cad["variants"]["M"]["pads"]["49"][field] = value
                with self.assertRaises(ValueError):
                    audit.compare_cad(self.report, self.schematic, cad)

        self.report["pads"]["49"]["shape_mil"]["padType"] = "ELLIPSE"
        with self.assertRaises(ValueError):
            self.compare()


class CadParserTests(unittest.TestCase):
    @staticmethod
    def symbol_frame(number):
        designator = str(number).encode("ascii")
        body = b"\x02" + bytes(25) + b"\x01P" + bytes([len(designator)]) + designator + bytes(3)
        return pack("<I", (1 << 24) | len(body)) + body

    @staticmethod
    def pad_frame(number):
        designator = str(number).encode("ascii")
        geometry = bytearray(110)
        geometry[0], geometry[49] = 1, 2
        pack_into("<2i", geometry, 21, 2086614, 2086614)
        blocks = (bytes([len(designator)]) + designator, b"", b"", b"", geometry, b"")
        return b"\x02" + b"".join(pack("<I", len(block)) + block for block in blocks)

    def test_wrong_zip_bytes_rejected_before_loading_optional_olefile(self):
        with patch.dict(sys.modules, {"olefile": None}):
            with self.assertRaisesRegex(ValueError, "unrecognized Renesas"):
                cad_source.inspect_cad(bytes(cad_source.CAD_BYTES))

    def test_symbol_parser_refuses_duplicate_and_missing_number(self):
        first_48 = b"".join(self.symbol_frame(n) for n in range(1, 49))
        pins = cad_source._symbol_pins(first_48 + self.symbol_frame(49))
        self.assertEqual(set(pins), set(map(str, range(1, 50))))
        for last, error in ((b"", "incomplete pin numbers"), (self.symbol_frame(1), "duplicate number")):
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                cad_source._symbol_pins(first_48 + last)

    def test_land_pattern_parser_refuses_duplicate_and_missing_number(self):
        name = f"{cad_source.FOOTPRINT}_L"
        encoded_name = bytes([len(name)]) + name.encode("ascii")
        first_48 = pack("<I", len(encoded_name)) + encoded_name
        first_48 += b"".join(self.pad_frame(n) for n in range(1, 49))
        pads = cad_source._land_pattern(first_48 + self.pad_frame(49), pack("<I", 49), name)
        self.assertEqual(pads["49"]["width"], 2086614)
        for last, count, error in ((b"", 48, "incomplete pad numbers"),
                                   (self.pad_frame(1), 49, "duplicate number")):
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                cad_source._land_pattern(first_48 + last, pack("<I", count), name)
