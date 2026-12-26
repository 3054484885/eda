"""Offline M4.1 comparison for two pinned Renesas Figure 1.5 layouts only."""
import argparse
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


def inspect_pdf(raw):
    digest = sha256(raw).hexdigest()
    revision, base, page = PROFILES[digest]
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
    return dict(sha256=digest, revision=revision, product_row=product, base=base,
                figure="1.5", page=page, pins=pins, exposed_pad=exposed,
                exposed_pad_number=None, parser=pymupdf.VersionBind)


def compare(document, raw, uid):
    data = strict_metadata_json(raw)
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
                document=document, enet_sha256=sha256(raw).hexdigest(), uid=uid,
                mpn=MPN, enet_url_sha256=link_hash, known_link=link_hash == LINK_SHA,
                base_mpn="conflict" if conflict else "matches",
                name_mismatch_numbers=mismatches, compared=48, project_ep="49",
                ordering_suffix="unknown", pin_pad_authority="unknown",
                common_revision="unknown")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("enet", type=Path)
    parser.add_argument("uid")
    args = parser.parse_args()
    try:
        doc = inspect_pdf(limited_bytes(args.pdf, 3 * 1024 * 1024))
        report = compare(doc, limited_bytes(args.enet, 8 * 1024 * 1024), args.uid)
    except (OSError, ImportError, RuntimeError, ValueError, OverflowError, KeyError, TypeError, AttributeError):
        print('{"status":"blocked","error":"unsupported-or-invalid-input"}')
        return 2
    print(json.dumps(report, sort_keys=True, allow_nan=False))
    return int(report["base_mpn"] == "conflict" or bool(report["name_mismatch_numbers"]))


if __name__ == "__main__":
    raise SystemExit(main())
