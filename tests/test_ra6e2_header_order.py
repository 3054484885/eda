"""Synthetic 1x20 header counterexamples, without a private capture."""
from contextlib import redirect_stdout
from io import BytesIO, StringIO
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import ra6e2_header_order as audit


def header(angle=0):
    component = dict(x=950, y=0, angle=angle, layerId=1)
    links, pads = {}, []
    for i in range(20):
        n = str(i + 1)
        net = "GND" if i < 2 else f"N{n}"
        links[n] = dict(pad_id=f"P{n}", net=net, local_x=100*i - 950)
        pads.append(dict(id=f"P{n}", number=n, net=net, angle=angle, layer=12,
                         x=100 * (19-i if angle else i), y=0))
    return component, dict(x=950, y=0, angle=angle, layer=1, pads=pads), links


class HeaderOrderTests(unittest.TestCase):
    def test_opposite_directions_unordered_and_at_tolerance(self):
        for angle in (0, 180):
            component, pose, links = header(angle)
            pose["pads"][4]["y"] = -0.05
            pose["pads"].reverse()
            self.assertAlmostEqual(audit.check_pose(component, pose, links), 0.05)

    def test_same_net_swap(self):
        for field in ("id", "x", "number"):
            component, pose, links = header(180)
            a, b = pose["pads"][:2]
            a[field], b[field] = b[field], a[field]
            with self.subTest(field=field), self.assertRaises(ValueError):
                audit.check_pose(component, pose, links)

    def test_wrong_pad_fields(self):
        for change in (dict(number=1), dict(number="01"), dict(number="2"),
                       dict(net=""), dict(net="3V3"), dict(layer=1), dict(angle=180),
                       dict(x=0.0501), dict(y=-0.0501), dict(x=float("nan")), dict(y=float("inf"))):
            component, pose, links = header()
            pose["pads"][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                audit.check_pose(component, pose, links)

    def test_missing_or_repeated_pad_and_inconsistent_pose(self):
        component, pose, links = header()
        pads = pose["pads"]
        for change in (dict(pads=pads[:-1]), dict(pads=pads+pads[:1]),
                       dict(angle=180), dict(layer=2), dict(x=951)):
            with self.subTest(key=next(iter(change))), self.assertRaises(ValueError):
                audit.check_pose(component, dict(pose, **change), links)

    def test_missing_captures_block_without_path_disclosure(self):
        missing = str(Path(__file__) / "private-capture")
        with patch.object(sys, "argv", ["audit", missing, missing]), redirect_stdout(StringIO()) as out:
            self.assertEqual(audit.main(), 2)
        self.assertEqual(json.loads(out.getvalue())["status"], "blocked")
        self.assertNotIn("private-capture", out.getvalue())

    def test_wrong_capture_and_ambiguous_component(self):
        with patch.object(Path, "open", return_value=BytesIO(b"wrong")):
            with self.assertRaisesRegex(ValueError, "unrecognized capture"):
                audit.capture(Path("private"), audit.UNIT)
        source = dict(ref="H2", uid="a")
        row = dict(primitive_id="c", unique_id="a", designator="H2")
        self.assertEqual(audit.match([row], source, "c"), row)
        for key in row:
            with self.subTest(field=key), self.assertRaises(ValueError):
                audit.match([row, {**row, key: "other"}], source, "c")
