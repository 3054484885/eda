"""Compare two pinned desktop captures of the RA6E2 H2 and H3 headers offline."""
import argparse
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path

from epro2_source import strict_metadata_json
from ra6e2_qfn48 import BOARD, PROBE, sealed_bytes, source_reader

PAGE = "ecb4666f49c29286117ddb1d373ccae57e73bc3872a2a91a4a5236a2de0cce05"
UNIT = "6b15e7ff314832c96d0ee1c77ebe1a5de680a2078cc1fd8d59324f21dff77a07"
NUMBERS = {str(n) for n in range(1, 21)}


def require(ok):
    if not ok:
        raise ValueError("inconsistent header observation")


def numbered(rows):
    result = {r["number"]: r for r in rows}
    require(len(rows) == 20 and result.keys() == NUMBERS)
    return result


def coordinate(value):
    require(type(value) in (int, float))
    result = Decimal(str(value))
    require(result.is_finite())
    return result


def check_pose(component, pose, links):
    angle = component["angle"]
    require(type(angle) is int and angle in (0, 180) and links.keys() == NUMBERS
            and component["layerId"] == pose["layer"] == 1 and pose["angle"] == angle)
    x, y = (coordinate(component[k]) for k in ("x", "y"))
    require((x, y) == (coordinate(pose["x"]), coordinate(pose["y"])))
    error = 0
    for n, row in numbered(pose["pads"]).items():
        link = links[n]
        require(row["id"] == link["pad_id"] and row["net"] == link["net"] != ""
                and row["layer"] == 12 and row["angle"] == angle
                and link["local_x"] == 100 * int(n) - 1050)
        expected = x + (-1 if angle else 1) * link["local_x"]
        error = max(error, abs(coordinate(row["x"]) - expected), abs(coordinate(row["y"]) - y))
    require(error <= Decimal("0.05"))
    return float(error)


def attr(read, line, parent, name):
    _, row = read(line, "ATTR")
    require((row["parentId"], row["key"]) == (parent, name))
    return row["value"]


def source_links(sch, pcb, ref, s, c, fp, angle):
    sid, symbol = sch(s, "COMPONENT")
    cid, component = pcb(c, "COMPONENT")
    uid = attr(sch, s + 9, sid, "Unique ID")
    device = attr(sch, s + 4, sid, "Device")
    part = sch(320, "PART")[0]
    require(symbol["partId"] == part and symbol["isMirror"] is False
            and symbol["rotation"] == component["angle"] == angle
            and component["attrs"]["Unique ID"] == uid
            and attr(sch, s + 1, sid, "Add into BOM") == component["attrs"]["Add into BOM"] == "no"
            and attr(sch, s + 3, sid, "Designator") == attr(pcb, c + 21, cid, "Designator") == ref
            and attr(pcb, c + 22, cid, "Device") == device)
    footprint = attr(pcb, fp, cid, "Footprint")
    sym = attr(sch, s + 2, sid, "Symbol")
    require(footprint == pcb(1237, "DOCHEAD")[1]["uuid"] and sym == sch(318, "DOCHEAD")[1]["uuid"])
    links = {}
    for i in range(1, 21):
        # The saved symbol has a placeholder after pin 9.
        n, p, t, f, d = str(i), 326 + 5 * (i - 1) + (i > 9), 1386 - i, 1407 - i, c + 21 - i
        pid, pin = sch(p, "PIN")
        tid, pad = pcb(t, "PAD")
        _, fill = pcb(f, "FILL")
        declaration, net = pcb(d, "PAD_NET")
        require(pin["partId"] == part and attr(sch, p + 1, pid, "Pin Name") == n
                and attr(sch, p + 2, pid, "Pin Number") == pad["num"] == n
                and strict_metadata_json(declaration.encode()) == ["PAD_NET", cid, n, tid]
                and type(net["padNet"]) is str and net["padNet"].strip())
        require(pad["layerId"] == 12 and pad["padAngle"] == pad["centerY"] == 0
                and pad["plated"] is True and pad["hole"] == dict(holeType="ROUND", width=47.244, height=47.244)
                and pad["defaultPad"]["padType"] == ("RECT" if i == 1 else "ELLIPSE")
                and fill["layerId"] == 50 and fill["path"] == [["CIRCLE", pad["centerX"], 0, 19.6845]])
        links[n] = dict(pin_line=p, pad_line=t, fill_line=f, pad_net_line=d, pin_id=sid + "-" + pid,
                        pad_id=cid + tid, net=net["padNet"], local_x=pad["centerX"])
    return dict(ref=ref, uid=uid, device=device, footprint=footprint, symbol=sym, part=part,
                sid=sid, cid=cid, schematic_line=s, component_line=c, footprint_line=fp,
                links=links, anchor={k: component[k] for k in ("x", "y", "angle", "layerId")})


def match(rows, source, primitive, key="primitive_id"):
    row, = [r for r in rows if r["designator"] == source["ref"] or r[key] == primitive
            or r.get("unique_id") == source["uid"]]
    require(row[key] == primitive and row["designator"] == source["ref"]
            and (key == "id" or row["unique_id"] == source["uid"]))
    return row


def check_header(source, payload, enets, placement):
    pair, links = payload["pair"], source["links"]
    sch = match(pair["bindings"]["schematic"], source, source["sid"])
    pcb = match(pair["bindings"]["pcb"], source, source["cid"])
    require(sch["device"]["uuid"] == pcb["device"]["uuid"]["uuid"] == source["device"]
            and sch["symbol"]["uuid"] == source["symbol"]
            and sch["footprint"]["uuid"] == pcb["footprint"]["uuid"] == source["footprint"])
    for side, data in enets.items():
        item = data["components"][source["uid"]]
        props, pins = item["props"], item["pinInfoMap"]
        require(props["Unique ID"] == source["uid"] and props["Designator"] == source["ref"]
                and props["Device"] == source["device"] and props["Footprint"] == source["footprint"]
                and props["Supplier Part"] == "C50981" and props["Add into BOM"] == "no"
                and pins.keys() == NUMBERS)
        for n, link in links.items():
            pin = pins[n]
            require(pin["number"] == n and pin["net"] == link["net"])
            if side == "schematic":
                require(props["Symbol"] == source["symbol"] and pin["name"] == pin["props"]["Pin Number"] == n)
    pads = numbered(match(payload["pads"]["components"], source, source["cid"], "id")["pads"])
    for n, link in links.items():
        require(pads[n]["id"] == link["pad_id"] and pads[n]["net"] == link["net"])
    result = dict(libraries={side: {k: binding[k]["library_uuid"] for k in ("device", "footprint")}
                             for side, binding in (("schematic", sch), ("pcb", pcb))})
    if placement:
        pose = pcb["placement"]
        result.update(max_error_mil=check_pose(source["anchor"], pose, links), positions=numbered(pose["pads"]))
    else:
        instance = match(pair["schematic"]["instance_pins"], source, source["sid"])
        require(instance["subpart_name"] == source["part"])
        pins = numbered(instance["pins"])
        for n, link in links.items():
            require(pins[n]["primitive_id"] == link["pin_id"] and pins[n]["name"] == n
                    and pins[n]["no_connected"] is False)
        result.update(instance_pins=len(pins))
    return result


def capture(root, digest):
    reader = root / "pcb-reader"
    project = reader / "input/project"
    page = sealed_bytes(project / "sch/Schematic1/P1.esch2", PAGE, limit=2 * 1024 * 1024)
    board = sealed_bytes(project / "pcb/PCB2.epcb2", BOARD)
    probe = strict_metadata_json(sealed_bytes(reader / "probe-result.json", digest))
    return page, board, probe["host_observation"]["editor"]["handshake"]["payload"]


def replay(placement, units):
    # Both source pairs are byte-identical by digest. Keep observations per project.
    poses = capture(placement, PROBE)[2]
    page, board, pins = capture(units, UNIT)
    sch, pcb = source_reader(page), source_reader(board)
    require(pcb(1356, "CANVAS")[1]["unit"] == pcb(2541, "CANVAS")[1]["unit"] == "mil")
    for line, layer, kind in ((1249, 12, "MULTI"), (1286, 49, "COMPONENT_MARKING"), (1287, 50, "PIN_SOLDERING")):
        lid, row = pcb(line, "LAYER")
        require(strict_metadata_json(lid.encode()) == ["LAYER", layer] and row["layerType"] == kind)
    _, marker = pcb(1407, "FILL")
    require(marker["layerId"] == 49 and marker["path"] == [["CIRCLE", -1004, -54, 2.362]])
    sources = {ref: source_links(sch, pcb, ref, *args) for ref, *args in
               (("H2", 3164, 2814, 3030, 180), ("H3", 3175, 2837, 3031, 0))}
    require(sources["H2"]["device"] == sources["H3"]["device"])
    runs = {}
    for role, payload, digest in (("placement", poses, PROBE), ("unit", pins, UNIT)):
        pair, pads = payload["pair"], payload["pads"]
        schematic = pair["schematic"]
        project = pads["project_uuid"]
        require(project and project == schematic["project_uuid"]
                and pads["board_uuid"] == pcb(2538, "DOCHEAD")[1]["uuid"]
                and schematic["page_uuid"] == sch(2648, "DOCHEAD")[1]["uuid"])
        raw = dict(schematic=schematic["raw_enet"].encode(), pcb=pair["pcb_raw"].encode())
        enets = {k: strict_metadata_json(v) for k, v in raw.items()}
        require(all(e["version"] == "2.0.0" and e["projectId"] == project for e in enets.values()))
        runs[role] = dict(probe_sha256=digest, project_uuid=project, board_identity=schematic["board_identity"],
                          enet_sha256={k: sha256(v).hexdigest() for k, v in raw.items()},
                          headers={r: check_header(v, payload, enets, role == "placement") for r, v in sources.items()})
    require(runs["placement"]["project_uuid"] != runs["unit"]["project_uuid"])
    return dict(schema_version=1, kind="ra6e2-header-order", status="blocked", engineering_verified=False,
                pin_pad_authority="unknown", common_revision="unknown", design_wide_coverage="unverified",
                schematic_instance_footprint="unknown", page_sha256=PAGE, board_sha256=BOARD,
                source=sources, observations=runs, unit="mil", hole_width=47.244, pitch=100,
                pin_soldering_circle_arg4=19.6845, marking_line=1407, marking_path=marker["path"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("placement", type=Path)
    parser.add_argument("units", type=Path)
    args = parser.parse_args()
    try:
        report = replay(args.placement, args.units)
    except (ValueError, KeyError, TypeError, OSError, IndexError, AttributeError, OverflowError):
        print('{"status":"blocked","error":"unsupported-or-invalid-input"}')
        return 2
    print(json.dumps(report, sort_keys=True, allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
