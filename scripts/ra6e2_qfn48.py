"""Offline M4.1 comparison for pinned Renesas datasheets and the RA6E2 CAD library."""
import argparse
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import re

from bounded_io import limited_bytes
from epro2_source import strict_metadata_json

MPN = "R7FA6E2BB3CNE#BA0"
PACKAGE = "PWQN0048KC-A"
LINK_SHA = "628e103d4b4157692f8778f24b193775ed42c8d6081a0fa7b7eddb6a22442527"
# Each profile identifies the document independently of the ENET or its URL.
PROFILES = {
    "5a3b92199b10d4efa32bb81aad78495a702bb99f59a62cd6bf3a96fb70f2829d":
        ("R01DS0410EJ0150 Rev.1.50", "R7FA6E2BB3CNE", 15),
    "a414acf2b010c6f8572fe89cc05b97c319ad099c1ca6e99771aa3fac4fb32422":
        ("R01DS0413EJ0120 Rev.1.20", "R7FA4E2B93CNE", 13),
}


def lines(page):
    for block in page.get_text("dict")["blocks"]:
        for i, line in enumerate(block.get("lines", [])):
            yield dict(page=page.number + 1, block=block["number"], line=i,
                       quote="".join(s["text"] for s in line["spans"]),
                       bbox=line["bbox"], direction=line["dir"])


def pair_pins(rows):
    """Follow the four edges in top view. PDF coordinates increase downwards."""
    numbers = [r for r in rows if r["quote"].isdigit()]
    names = [r for r in rows if re.fullmatch(r"[A-Z][A-Z0-9_/]*", r["quote"])]
    if len(numbers) != 48 or len(names) != 48:
        raise ValueError("incomplete figure")
    pins = {}
    for number in sorted(numbers, key=lambda r: int(r["quote"])):
        key = number["quote"]
        if key != str(len(pins) + 1):
            raise ValueError("ambiguous numbering")
        edge, offset = divmod(len(pins), 12)
        axis = edge % 2
        direction = (1, 0) if axis else (0, -1)
        # Number centres, step along edge, and outward text boundary (points).
        start, step, fixed, boundary = (
            (247.6, 7.09, 253.1, 262.5), (239.8, -7.09, 341.3, 350),
            (325.6, -7.09, 149.8, 141.1), (161.8, 7.09, 232.3, 222.2)
        )[edge]

        def centre(row, dim):
            box = row["bbox"]
            return (box[dim] + box[dim + 2]) / 2

        coord = centre(number, axis)
        if (number["direction"] != direction or abs(coord - start - step * offset) >= 1.5
                or abs(centre(number, 1 - axis) - fixed) >= 1.5):
            raise ValueError("off-grid number")
        matches = [r for r in names if r["direction"] == direction
                   and abs(centre(r, axis) - coord) < 1.5
                   and abs(r["bbox"][1 - axis + 2 * (edge >= 2)] - boundary) < 3]
        if len(matches) != 1:
            raise ValueError("ambiguous label")
        names.remove(matches[0])
        pins[key] = {"number": number, "name": matches[0]}
    return pins


def inspect_pdf(raw, *, with_drawing=False):
    digest = sha256(raw).hexdigest()
    revision, base, page = PROFILES[digest]
    if with_drawing and base != MPN.split("#")[0]:
        raise ValueError("wrong family")
    import pymupdf

    with pymupdf.open(stream=raw, filetype="pdf") as doc:
        product = [r for r in lines(doc[6]) if r["quote"] in (base, PACKAGE)]
        figure = list(lines(doc[page - 1]))
        if (len(product) != 2 or {r["quote"] for r in product} != {base, PACKAGE}
                or product[0]["block"] != product[1]["block"]
                or not {revision, "Figure 1.5", "Pin assignment for QFN 48-pin"}
                <= {r["quote"] for r in figure}):
            raise ValueError("unsupported layout")
        pins = pair_pins([r for r in figure if 100 < r["bbox"][1] < 300])
        exposed = [r for r in figure if r["quote"].startswith("Exposed die pad")
                   and r["bbox"][1] < 315]
        if page == 15 and len(exposed) != 2:
            raise ValueError("missing exposed pad evidence")
        extra = {"drawing": package_drawing(list(lines(doc[83])))} if with_drawing else {}
    return dict(sha256=digest, revision=revision, product_row=product, base=base, **extra,
                figure="1.5", page=page, pins=pins, exposed_pad=exposed,
                exposed_pad_number=None, parser=pymupdf.VersionBind)


def compare(document, raw, uid):
    return _compare(document, strict_metadata_json(raw), uid, sha256(raw).hexdigest())


def _compare(document, data, uid, digest):
    item = data["components"][uid]
    props, pins = item["props"], item["pinInfoMap"]
    identities = [c["props"] for c in data["components"].values()]
    if (sum(p.get("Unique ID") == uid for p in identities) != 1
            or not isinstance(pins, dict) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", uid)
            or data["version"] != "2.0.0" or props["Unique ID"] != uid
            or props["Manufacturer Part"] != MPN
            or ("LCSC Part Name" in props and props["LCSC Part Name"] != MPN)
            or props["FootprintName"] != "QFN-48_L7.0-W7.0-P0.50-TL-EP5.3"
            or set(pins) != {str(i) for i in range(1, 50)}):
        raise ValueError("unsupported ENET")
    for key, pin in pins.items():
        if (pin["number"] != key or pin["props"]["Pin Number"] != key
                or not isinstance(pin["name"], str) or not pin["name"].strip()):
            raise ValueError("invalid pin")
    if pins["49"]["name"] != "EP":
        raise ValueError("unexpected project pad")
    mismatches = [k for k, row in document["pins"].items()
                  if row["name"]["quote"] != pins[k]["name"]]
    conflict = document["base"] != MPN.split("#")[0]
    if not isinstance(props["Datasheet"], str) or not props["Datasheet"].strip():
        raise ValueError("missing link")
    link_hash = sha256(props["Datasheet"].encode()).hexdigest()
    return dict(schema_version=1, kind="ra6e2-qfn48-comparison", status="blocked",
                document=document, enet_sha256=digest, uid=uid,
                mpn=MPN, enet_url_sha256=link_hash, known_link=link_hash == LINK_SHA,
                base_mpn="conflict" if conflict else "matches",
                name_mismatch_numbers=mismatches, compared=48, project_ep="49",
                ordering_suffix="unknown", pin_pad_authority="unknown",
                common_revision="unknown")


def check_pad_order(rows):
    """Fixed top-layer pose, Y up. Radial offset and rounding window are sample data."""
    points = {}
    if not isinstance(rows, list) or len(rows) != 49:
        raise ValueError("expected 49 pads")
    for row in rows:
        if (not isinstance(row, dict) or type(row.get("layer")) is not int or row["layer"] != 1
                or not isinstance(row.get("number"), str)
                or any(type(row.get(k)) not in (int, float) or not abs(row[k]) <= 10**7
                       for k in ("x", "y"))):
            raise ValueError("invalid pad")
        points[row["number"]] = tuple(Decimal(str(row[k])) for k in ("x", "y"))
    if set(points) != {str(i) for i in range(1, 50)}:
        raise ValueError("ambiguous numbering")
    x, y = points["49"]
    radial = tangent = Decimal(0)
    for i in range(48):
        a, b = points[str(i + 1)]
        u, v = a - x, b - y
        # Undo each quarter turn, starting on the left edge at pad 1.
        for _ in range(i // 12):
            u, v = v, -u
        radial = max(radial, abs(u + 133))
        tangent = max(tangent, abs(v - (11 - 2 * (i % 12)) * Decimal("0.25") / Decimal("0.0254")))
    if max(radial, tangent) > Decimal("0.05"):
        raise ValueError("unexpected pad position")
    return dict(max_radial_mil=str(radial), max_tangential_mil=str(tangent))


def check_pad_placement(origin, source_anchor, host_anchor, links):
    """Compare the already bound top-layer zero-degree sample in board coordinates."""
    def axis(value):
        if type(value) not in (int, float) or not abs(value) <= 10**7:
            raise ValueError("invalid placement coordinate")
        return Decimal(str(value))

    maxima = {}
    for key, origin_value, source, host in zip(("x", "y"), origin, source_anchor, host_anchor, strict=True):
        anchor = axis(source)
        template_origin = axis(origin_value)
        delta = abs(axis(host) - anchor)
        pad_delta = max(abs(axis(link["host"][key]) - (anchor + axis(link["template"][key]) - template_origin))
                        for link in links.values())
        if max(delta, pad_delta) > Decimal("0.05"):
            raise ValueError("placement differs from the source anchor")
        maxima[key] = {"anchor_delta_mil": str(delta), "max_pad_delta_mil": str(pad_delta)}
    return maxima


def package_drawing(rows):
    evidence = []
    for block, labels in ((18, ["EXPOSED", " DIE PAD"]), (43, ["e", "0.50 BSC"]),
                          (46, ["D2", "5.25", "5.30", "5.35"]),
                          (47, ["E2", "5.25", "5.30", "5.35"]),
                          (55, ["P-HWQFN048-7x7-0.50", PACKAGE, "0.13 g"]),
                          (56, ["Figure A2.2", "QFN 48-pin"])):
        group = [r for r in rows if r["block"] == block]
        if [r["quote"] for r in group] != labels:
            raise ValueError("unexpected drawing")
        evidence.extend(group)
    # PDF Y grows down. Lower view reverses the vertical order of the upper view.
    for blocks, cy, sign in ((range(28, 33), 258, 1), (range(19, 26), 552, -1)):
        corners = [r for r in rows if r["block"] in blocks and r["quote"].isdigit()]
        if len(corners) != 8:
            raise ValueError("incomplete corners")
        for row in corners:
            x, y, right, bottom = row["bbox"]
            u, v = (x + right) / 2 - 226, sign * ((y + bottom) / 2 - cy)
            edge, offset = divmod(int(row["quote"]) - 1, 12)
            if edge not in range(4) or offset not in (0, 11):
                raise ValueError("unexpected corner")
            for _ in range(edge):
                u, v = -v, u
            if abs(u - (57 if offset else -57)) > 4 or abs(v - 76) > 4:
                raise ValueError("unexpected view")
        if len({r["quote"] for r in corners}) != 8:
            raise ValueError("duplicate corner")
        evidence.extend(corners)
    return evidence


PROBE = "2cf6c02b927f8a9e4600be4c3792145878f2d792a18b7b53a430c45e97cf012d"
BOARD = "b397d46b568a09f6f320fa3c85cfc04f8d581157b8225bfb5b79c50cb2985ba3"


def sealed_bytes(path, digest, *, limit=1024 * 1024):
    data = limited_bytes(path, limit)
    if sha256(data).hexdigest() != digest:
        raise ValueError("unrecognized capture")
    return data


def source_reader(data):
    source = data.splitlines()

    def atom(line, kind):
        header, body = map(strict_metadata_json, source[line - 1].removesuffix(b"|").split(b"||", 1))
        if header["type"] != kind:
            raise ValueError("unexpected source line")
        return header.get("id"), body

    return atom


def compare_cad(report, schematic_pins, cad):
    """Correlate manufacturer pad order to the fixed PCB2 template in top view."""
    numbers = [str(number) for number in range(1, 50)]
    expected = set(numbers)
    symbols = cad["symbol_pins"]
    variants = cad["variants"]
    if (set(symbols) != expected or set(schematic_pins) != expected or set(report["pads"]) != expected
            or set(variants) != {"L", "M", "N"} or symbols["49"]["name"] != "EPAD"
            or schematic_pins["49"]["name"] != "EP"):
        raise ValueError("unexpected CAD pin census")

    template = {n: report["pads"][n]["template"] for n in numbers}
    exposed_shape = report["pads"]["49"]["shape_mil"]
    if exposed_shape["padType"] != "RECT":
        raise ValueError("unexpected project exposed pad shape")
    geometry = {}
    for variant, contents in variants.items():
        pads = contents["pads"]
        if set(pads) != expected:
            raise ValueError("unexpected CAD pad census")
        exposed = pads["49"]
        size_delta = max(abs(Decimal(exposed[axis]) / 10000 - Decimal(str(exposed_shape[axis])))
                         for axis in ("width", "height"))
        if (exposed["layer"], exposed["shape_code"], exposed["hole"]) != (1, 2, 0) or size_delta > Decimal("0.05"):
            raise ValueError("unexpected CAD exposed pad geometry")
        radial = tangential = Decimal(0)
        for index, number in enumerate(numbers[:-1]):
            radial_axis = ("x", "y")[index // 12 % 2]
            for axis in ("x", "y"):
                vendor_value = Decimal(pads[number][axis] - pads["49"][axis]) / 10000
                source_value = Decimal(str(template[number][axis])) - Decimal(str(template["49"][axis]))
                difference = abs(vendor_value - source_value)
                if axis == radial_axis:
                    radial = max(radial, difference)
                else:
                    tangential = max(tangential, difference)
        # These bounds check correspondence and orientation of this pinned sample.
        # Radial differences between land patterns are allowed and reported.
        if radial > Decimal("5") or tangential > Decimal("0.05"):
            raise ValueError("unexpected CAD pad orientation or position")
        geometry[variant] = {"max_radial_mil": str(radial), "max_tangential_mil": str(tangential),
                             "max_exposed_pad_size_delta_mil": str(size_delta)}

    return {
        **cad,
        "compared_pins": len(numbers),
        "name_mismatch_numbers": [n for n in numbers if symbols[n]["name"] != schematic_pins[n]["name"]],
        "variant_geometry": geometry,
        "exposed_pad": {"number": "49", "manufacturer_name": "EPAD", "project_name": "EP"},
        "instance_pin_pad_authority": "unknown",
        "common_revision": "unknown",
    }


def replay(pdf, root, *, cad=None):
    """Independent replay from the two frozen originals, without coordinator output."""
    document = inspect_pdf(pdf, with_drawing=True)
    drawing = document.pop("drawing")
    reader = root / "pcb-reader"
    probe = strict_metadata_json(sealed_bytes(reader / "probe-result.json", PROBE))
    payload = probe["host_observation"]["editor"]["handshake"]["payload"]
    pair = payload["pair"]
    atom = source_reader(sealed_bytes(reader / "input/project/pcb/PCB2.epcb2", BOARD))

    cid, component = atom(2939, "COMPONENT")
    uid = component["attrs"]["Unique ID"]
    footprint = atom(1972, "DOCHEAD")[1]["uuid"]
    for line, key, value in ((2989, "Footprint", footprint), (2990, "Designator", "U1")):
        attr = atom(line, "ATTR")[1]
        if (attr["parentId"], attr["key"], attr["value"]) != (cid, key, value):
            raise ValueError("unbound attribute")
    host, = [a for a in pair["bindings"]["pcb"] if a["designator"] == "U1"]
    pose = host["placement"]
    if (host["primitive_id"] != cid or host["unique_id"] != uid or host["footprint"]["uuid"] != footprint
            or atom(2538, "DOCHEAD")[1]["uuid"] != payload["pads"]["board_uuid"]
            or (component["layerId"], component["angle"], pose["layer"], pose["angle"]) != (1, 0, 1, 0)):
        raise ValueError("wrong board or pose")
    sch, pcb = pair["schematic"]["raw_enet"].encode(), pair["pcb_raw"].encode()
    schematic = strict_metadata_json(sch)
    report = _compare(document, schematic, uid, sha256(sch).hexdigest())
    pinsets = []
    for data in (schematic, strict_metadata_json(pcb)):
        item = data["components"][uid]
        props = item["props"]
        if (data["version"] != "2.0.0" or data["projectId"] != payload["pads"]["project_uuid"]
                or data["projectId"] != pair["schematic"]["project_uuid"]
                or (props["Unique ID"], props["Designator"], props["Footprint"], props["Manufacturer Part"])
                != (uid, "U1", footprint, MPN) or len(item["pinInfoMap"]) != 49):
            raise ValueError("inconsistent project")
        pinsets.append(item["pinInfoMap"])
    host_order = check_pad_order(pose["pads"])
    templates, links = [], {}
    for pad in pose["pads"]:
        n = pad["number"]
        t, d = 2113 + int(n), 2939 + int(n)
        tid, template = atom(t, "PAD")
        declaration, net = atom(d, "PAD_NET")
        if (strict_metadata_json(declaration.encode()) != ["PAD_NET", cid, n, tid]
                or template["num"] != n or pad["id"] != cid + tid
                or not pad["net"] or pad["net"] != net["padNet"]
                or any((pins[n]["number"], pins[n]["net"]) != (n, pad["net"]) for pins in pinsets)):
            raise ValueError("broken pad link")
        templates.append(dict(number=n, x=template["centerX"], y=template["centerY"], layer=template["layerId"]))
        links[n] = dict(template_line=t, declaration_line=d, host=pad, template=templates[-1])
        if n == "49":
            links[n]["shape_mil"] = template["defaultPad"]
    canvas = atom(1994, "CANVAS")[1]
    origin = [canvas["originX"], canvas["originY"]]
    source_anchor = [component["x"], component["y"]]
    host_anchor = [pose["x"], pose["y"]]
    placement = check_pad_placement(origin, source_anchor, host_anchor, links)
    report.update(kind="ra6e2-qfn48-sealed-order", engineering_verified=False, drawing=drawing,
                  probe_sha256=PROBE, board_sha256=BOARD, pcb_enet_sha256=sha256(pcb).hexdigest(),
                  host_order=host_order, template_order=check_pad_order(templates), pads=links,
                  source_anchor=source_anchor, host_anchor=host_anchor,
                  placement=dict(canvas_line=1994, template_origin=origin, compared=len(links), **placement),
                  board_identity=pair["schematic"]["board_identity"], geometry_equivalence="unverified")
    if cad is not None:
        report["manufacturer_cad"] = compare_cad(report, pinsets[0], cad)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("enet", type=Path, nargs="?")
    parser.add_argument("uid", nargs="?")
    parser.add_argument("--sealed-run", type=Path)
    parser.add_argument("--cad", type=Path, help="pinned Renesas X0162054 ZIP on D:, with --sealed-run")
    args = parser.parse_args()
    try:
        sealed = args.sealed_run is not None
        if (args.enet is None) != sealed or (args.uid is None) != sealed or (args.cad is not None and not sealed):
            raise ValueError("inconsistent arguments")
        pdf = limited_bytes(args.pdf, 3 * 1024 * 1024)
        if sealed:
            if args.cad is None:
                report = replay(pdf, args.sealed_run)
            else:
                from epro2_source import d_path
                from ra6e2_qfn48_cad import inspect_cad
                if args.cad.is_symlink():
                    raise ValueError("unsupported CAD path")
                try:
                    cad = inspect_cad(limited_bytes(d_path(args.cad), 4 * 1024 * 1024))
                except ModuleNotFoundError as exc:
                    if exc.name != "olefile":
                        raise
                    print('{"status":"blocked","error":"cad-olefile-required"}')
                    return 2
                report = replay(pdf, args.sealed_run, cad=cad)
        else:
            report = compare(inspect_pdf(pdf), limited_bytes(args.enet, 8 * 1024 * 1024), args.uid)
    except (OSError, ImportError, RuntimeError, ValueError, OverflowError, KeyError, TypeError, AttributeError):
        print('{"status":"blocked","error":"unsupported-or-invalid-input"}')
        return 2
    print(json.dumps(report, sort_keys=True, allow_nan=False))
    return int(report["base_mpn"] == "conflict" or bool(report["name_mismatch_numbers"]))


if __name__ == "__main__":
    raise SystemExit(main())
