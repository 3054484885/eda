"""Read-only offline replay for the fixed RA6E2 Board1 Schematic2/P1 + PCB3 observation."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re

if __package__:
    from . import m41_observed_lineage as q
else:
    import m41_observed_lineage as q


OPERATION = "ra6e2-second-pair-enet"
ACQUISITION_SHA = "c700431060ee41967a680f24c7bcde6912cf1292e12ea127261e97f1151a2bbb"
REVISION = "6afb7258e8e46bd636240e8113a48a883f9488f8"
BOARD = "bba5797d971f7fd8"
COLLECTION = "a3f02ae8238916b9"
SCHEMATIC = "7981a0a73859af77"
PCB = "0826ab7fe62d4b7d"
MANIFEST = "RA6E2.eprj3"
SIDE_DOCS = {"schematic": (SCHEMATIC, 1, "sch/Schematic2/P1.esch2"), "pcb": (PCB, 3, "pcb/PCB3.epcb2")}
MIDDLE = ("active-tab", "export-sealed", "active-tab", "export-sealed", "same-session-captures-returned")
GATES = ("source_revision_verified", "engineering_verified", "migration_authorized")
SECTIONS = ("components", "designRule", "differentialPair", "netClass", "equalLengthNetGroup")
ENET_LIMIT = 4 * 1024 * 1024
EVENT_KEYS = {'step', 'run_id', 'host_session_id'}
SEAL_KEYS = {'name', 'export_id', 'run_id', 'host_session_id', 'document_uuid', 'file_identity', 'byte_length', 'sha256'}


def enet_counts(raw, project):
    q.require(0 < len(raw) <= ENET_LIMIT, "ENET byte limit exceeded")
    data = q.parse(raw.decode("utf-8-sig", errors="strict"))
    q.require(isinstance(data, dict) and data.get("version") == "2.0.0" and data.get("projectId") == project
              and all(isinstance(data.get(key), dict) for key in SECTIONS), "ENET profile or project mismatch")
    nets, pins, empty = set(), 0, 0
    for component_id, part in data["components"].items():
        q.require(bool(component_id) and isinstance(part, dict) and isinstance(part.get("props"), dict)
                  and all(isinstance(value, str) for value in part["props"].values())
                  and part["props"].get("Unique ID", component_id) == component_id
                  and isinstance(part.get("pinInfoMap"), dict), "Invalid ENET component")
        for pin_id, pin in part["pinInfoMap"].items():
            q.require(bool(pin_id) and isinstance(pin, dict) and pin.get("number") == pin_id
                      and isinstance(pin.get("name"), str) and isinstance(pin.get("net"), str), "Invalid ENET endpoint")
            if "props" in pin:
                q.require(isinstance(pin["props"], dict) and pin["props"].get("Pin Number", pin_id) == pin_id,
                          "Invalid ENET endpoint properties")
            pins += 1
            if pin["net"]:
                nets.add(pin["net"])
            else:
                empty += 1
    q.require(pins > 0, "ENET endpoint coverage is empty")
    return {"components": len(data["components"]), "endpoints": pins, "nets": len(nets), "empty_net_endpoints": empty}


def verify(root, acquisition_path):
    root, acquisition_path = q.checked_path(root), q.checked_path(acquisition_path)
    if os.name == "nt":
        q.require(root.drive.casefold() == acquisition_path.drive.casefold() == "d:", "RA6E2 evidence must be on D:")
    raw_acquisition = q.read(acquisition_path)
    q.require(q.digest(raw_acquisition) == ACQUISITION_SHA, "Wrong pinned acquisition receipt digest")
    acquisition = q.parse(raw_acquisition)
    q.require(acquisition["revision"] == REVISION and acquisition["repository"] == "easyeda/easyeda-viewer", "Wrong acquisition identity")
    pinned = q.inventory([{key: row[key] for key in ("path", "bytes", "sha256")} for row in acquisition["files"]])
    q.require(len(pinned) == 21, "Acquisition inventory must contain all 21 files")
    l, p, _, w, session, middle, observed, logsha, procsha, presha = q.stage(root, OPERATION, MIDDLE)
    supervisor_sha = q.check_live_supervisor(root, l, p, session, logsha, procsha, presha,
                                            len(q.PREFIX) + len(MIDDLE) + len(q.SUFFIX))
    source, isolated = q.checked_path(Path(l["source_root"])), root / "input" / "project"
    q.require(l["inventory_receipt_sha256"] == ACQUISITION_SHA and Path(l["source_inventory_path"]) == acquisition_path
              and source != isolated and root not in source.parents and source not in root.parents
              and q.inventory(q.snapshot(source)) == observed == pinned, "Source or isolated inventory differs from pinned acquisition")
    project = l["project_uuid"]
    q.require(q.sha(project) and q.digest(str(isolated).encode("utf-8")) == project
              and l["source_manifest_relative"] == w["manifest_name"] == MANIFEST
              and w["schematic_document_uuid"] == SCHEMATIC and w["pcb_document_uuid"] == PCB, "Wrong window or project scope")
    manifest = q.parse(q.read(isolated / MANIFEST))
    profile = manifest["profile"]
    board, collection = profile["boards"][BOARD], profile["schematics"][COLLECTION]
    page, pcb = profile["sheets"][SCHEMATIC], profile["pcbs"][PCB]
    q.require(manifest["format"] == "folder" and board["uuid"] == BOARD and board["title"] == "Board1"
              and collection["uuid"] == COLLECTION and collection["name"] == "Schematic2" and collection["board"] == BOARD
              and page["uuid"] == SCHEMATIC and page["title"] == "P1" and page["schematic_uuid"] == COLLECTION
              and pcb["uuid"] == PCB and pcb["title"] == "PCB3" and pcb["board"] == BOARD, "Wrong manifest board/document binding")
    downloads = q.checked_path(root / "downloads")
    q.require({path.name for path in downloads.iterdir()} == {"schematic.enet", "pcb.enet"}, "Expected only the two sealed ENET files")
    ids, file_ids, files = [], [], {}
    for index, (side, (doc, kind, relative)) in enumerate(SIDE_DOCS.items()):
        active, seal = middle[2 * index:2 * index + 2]
        tab = q.check_active(active["active"], project, doc, kind)
        expected = dict(project_uuid=project, document_uuid=doc, document_type=kind, tab_id=tab)
        item, name = seal["event"], f"{side}.enet"
        path = downloads / name
        st = q.checked_path(path).stat()
        q.require(0 < st.st_size <= ENET_LIMIT, "Sealed ENET file size out of bounds")
        raw = q.read(path)
        q.require(active["side"] == seal["side"] == side and type(active["active"]["type"]) is int
                  and seal["active_before"] == seal["active_after"] == expected
                  and all(type(seal[key]["document_type"]) is int for key in ("active_before", "active_after"))
                  and active["invocation_id"] == seal["before_invocation_id"]
                  and set(active) == EVENT_KEYS | {'side', 'active', 'invocation_id'}
                  and set(seal) == EVENT_KEYS | {'side', 'event', 'active_before', 'active_after', 'before_invocation_id', 'after_invocation_id'}
                  and set(item) == SEAL_KEYS
                  and item["name"] == name and item["run_id"] == l["run_id"] and item["host_session_id"] == session
                  and item["document_uuid"] == doc and type(item["byte_length"]) is int
                  and item["byte_length"] == len(raw) == st.st_size and item["sha256"] == q.digest(raw)
                  and isinstance(item["file_identity"], str) and re.fullmatch(r"[0-9]+:[1-9][0-9]*", item["file_identity"])
                  and relative.casefold() in pinned, f"{side}: active document or export seal mismatch")
        ids.extend((active["invocation_id"], item["export_id"], seal["after_invocation_id"]))
        file_ids.append((item["file_identity"], (st.st_dev, st.st_ino)))
        files[side] = {"document_uuid": doc, "bytes": len(raw), "sha256": item["sha256"], **enet_counts(raw, project)}
    q.require(all(isinstance(i, str) and re.fullmatch(r"[0-9a-z-]{1,128}", i) for i in ids)
              and len(set(ids)) == 6 and all(len({row[idx] for row in file_ids}) == 2 for idx in (0, 1))
              and all(middle[-1][key] is False for key in GATES[:2]), "Reused invocation/file identity or inflated authority")
    return {"schema_version": 1, "state": "observed-second-pair-enet-consistent", "run_id": l["run_id"],
            "host_session_id": session, "source_receipt_sha256": ACQUISITION_SHA, "source_revision": REVISION,
            "frozen_files": len(pinned), "observed_event_count": len(q.PREFIX) + len(MIDDLE) + len(q.SUFFIX),
            "live_log_sha256": logsha, "supervisor_receipt_sha256": supervisor_sha, "board_uuid": BOARD,
            "schematic_collection_uuid": COLLECTION, "exports": files, "pad_observation": "not-run",
            "drc": "not-run", **dict.fromkeys(GATES, False)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_directory", type=Path)
    parser.add_argument("acquisition_receipt", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.run_directory, args.acquisition_receipt)))
    except (ValueError, OSError, KeyError, TypeError, AttributeError, RuntimeError) as error:
        parser.exit(1, f"RA6E2 second-pair observation rejected: {error}\n")


if __name__ == "__main__":
    main()
