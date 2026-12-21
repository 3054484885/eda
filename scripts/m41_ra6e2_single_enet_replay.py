"""Replay a fixed single-side RA6E2 control without starting EDA."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re

if __package__:
    from . import m41_ra6e2_second_pair_replay as pair
else:
    import m41_ra6e2_second_pair_replay as pair

q = pair.q
PCB3 = "ra6e2-single-pcb3-enet"
PCB2 = "ra6e2-single-pcb2-enet"
SCHEMATIC1 = "ra6e2-single-schematic1-p1-enet"
CONTROLS = {
    PCB3: ("pcb", pair.PCB, 3, "pcb/PCB3.epcb2", pair.BOARD, "Board1", "PCB3"),
    PCB2: ("pcb", "ea7c232c881335e0", 3, "pcb/PCB2.epcb2", "0d6fdceced7bb345",
           "\u5730\u5947\u661fRA6E2", "PCB2"),
    SCHEMATIC1: ("schematic", "e6a2528e624140759706b28dea1a71e6", 1, "sch/Schematic1/P1.esch2",
                 "0d6fdceced7bb345", "\u5730\u5947\u661fRA6E2", "P1"),
}
PCB2_MANIFEST = "RA6E2-UI-Reopen.eprj3"
PCB2_REVISION = "d3e28d2767293e7309f7768d3ac3e7eaf61640752782f1fb8b6f73d2eee3f39a"
PCB2_RECEIPT = "dfbdd2a054876f73c38665b4a334b95dbb23a98572823a18002b268f7f31e97a"
SCHEMATIC1_COLLECTION = "cb80613e63c347e58ccbc447b4a65b2a"
MIDDLE = ("active-tab", "export-sealed", "single-capture-returned")


def verify(root, acquisition_path, operation):
    q.require(operation in CONTROLS, "Unknown RA6E2 single control")
    side, doc, kind, relative, board_uuid, board_title, document_title = CONTROLS[operation]
    root, acquisition_path = q.checked_path(root), q.checked_path(acquisition_path)
    if os.name == "nt":
        q.require(root.drive.casefold() == acquisition_path.drive.casefold() == "d:", "RA6E2 evidence must be on D:")
    native = operation == PCB2
    receipt_sha = PCB2_RECEIPT if native else pair.ACQUISITION_SHA
    revision = PCB2_REVISION if native else pair.REVISION
    manifest_name = PCB2_MANIFEST if native else pair.MANIFEST
    raw_acquisition = q.read(acquisition_path)
    q.require(q.digest(raw_acquisition) == receipt_sha, "Wrong pinned acquisition receipt digest")
    acquisition = q.parse(raw_acquisition)
    q.require(acquisition["revision"] == revision and (
        acquisition.get("revision_kind") == "local-native-import-snapshot-manifest-not-upstream"
        and q.sha(acquisition.get("native_archive_sha256")) if native else
        acquisition.get("repository") == "easyeda/easyeda-viewer"), "Wrong acquisition identity")
    pinned = q.inventory([{key: row[key] for key in ("path", "bytes", "sha256")} for row in acquisition["files"]])
    q.require(len(pinned) == (15 if native else 21), "Incomplete pinned acquisition inventory")
    if native:
        q.require(pinned[manifest_name.casefold()]["sha256"] == revision, "Native manifest revision mismatch")
    launch, process, _, window, session, events, inventory, log_hash, process_hash, pre_hash = q.stage(root, operation, MIDDLE)
    count = len(q.PREFIX) + len(MIDDLE) + len(q.SUFFIX)
    supervisor_hash = q.check_live_supervisor(root, launch, process, session, log_hash, process_hash, pre_hash, count)
    source, isolated = q.checked_path(Path(launch["source_root"])), root / "input" / "project"
    q.require(launch["inventory_receipt_sha256"] == receipt_sha and Path(launch["source_inventory_path"]) == acquisition_path
              and root not in source.parents and source != root and source not in root.parents
              and q.inventory(q.snapshot(source)) == inventory == pinned and relative.casefold() in pinned, "Source or isolated inventory differs from pinned acquisition")
    project = launch["project_uuid"]
    q.require(q.sha(project) and q.digest(str(isolated).encode()) == project
              and type(window["pid"]) is int and window["side"] == side and window["document_uuid"] == doc
              and window["board_uuid"] == board_uuid and launch["source_manifest_relative"] == window["manifest_name"] == manifest_name
              and {"schematic_document_uuid", "pcb_document_uuid"}.isdisjoint(window), "Wrong single-control window or project scope")

    manifest = q.parse(q.read(isolated / manifest_name))
    profile = manifest["profile"]
    board = profile["boards"][board_uuid]
    q.require(manifest["format"] == "folder" and board["uuid"] == board_uuid and board["title"] == board_title,
              "Wrong manifest board binding")
    if side == "schematic":
        collection, page = profile["schematics"][SCHEMATIC1_COLLECTION], profile["sheets"][doc]
        q.require(collection["uuid"] == SCHEMATIC1_COLLECTION and collection["board"] == board_uuid
                  and collection["name"] == "Schematic1" and page["uuid"] == doc and page["title"] == "P1"
                  and page["schematic_uuid"] == SCHEMATIC1_COLLECTION, "Wrong manifest schematic binding")
    else:
        pcb = profile["pcbs"][doc]
        q.require(pcb["uuid"] == doc and pcb["board"] == board_uuid and pcb["title"] == document_title,
                  "Wrong manifest PCB binding")

    select, seal, complete = events
    ids = pair.EVENT_KEYS
    q.require(set(select) == ids | {"side", "active", "invocation_id"}
              and set(seal) == ids | {"side", "event", "active_before", "active_after", "before_invocation_id", "after_invocation_id"}
              and set(complete) == ids | {"side", "document_uuid", *pair.GATES}
              and side == select["side"] == seal["side"] == complete["side"] and complete["document_uuid"] == doc
              and all(complete[gate] is False for gate in pair.GATES), "Unexpected single-control event scope or authority")
    active, item = select["active"], seal["event"]
    tab = active["tab"]
    q.require(isinstance(tab, str) and tab and len(tab.encode("utf-16-le")) <= 512 and tab.strip() == tab
              and re.search(r"[\x00-\x1f\x7f]", tab) is None and type(active["type"]) is int
              and active == dict(uuid=doc, project=project, type=kind, tab=tab), "Wrong active document")
    identity = dict(project_uuid=project, document_uuid=doc, document_type=kind, tab_id=tab)
    invocations = (select["invocation_id"], item["export_id"], seal["after_invocation_id"])
    q.require(seal["active_before"] == seal["active_after"] == identity
              and all(type(seal[key]["document_type"]) is int for key in ("active_before", "active_after"))
              and seal["before_invocation_id"] == invocations[0]
              and all(isinstance(i, str) and re.fullmatch(r"[0-9a-z][0-9a-z-]{0,127}", i) for i in invocations)
              and len(set(invocations)) == 3, "Export tab or invocation binding mismatch")

    name, directory = f"{side}.enet", q.checked_path(root / "downloads")
    q.require({path.name for path in directory.iterdir()} == {name}, "Expected only the selected sealed ENET file")
    path = q.checked_path(directory / name)
    size = path.stat().st_size
    q.require(0 < size <= pair.ENET_LIMIT, "Sealed ENET file size out of bounds")
    raw = q.read(path)
    q.require(set(item) == pair.SEAL_KEYS and item["name"] == name and item["document_uuid"] == doc
              and item["run_id"] == launch["run_id"] and item["host_session_id"] == session
              and type(item["byte_length"]) is int and item["byte_length"] == len(raw) == size and item["sha256"] == q.digest(raw)
              and isinstance(item["file_identity"], str) and re.fullmatch(r"[0-9]+:[1-9][0-9]*", item["file_identity"]),
              "Single ENET export seal mismatch")
    return {"schema_version": 1, "state": "observed-single-enet-consistent", "operation": operation, "side": side,
            "run_id": launch["run_id"], "host_session_id": session, "board_uuid": board_uuid, "document_uuid": doc,
            "source_receipt_sha256": receipt_sha, "source_revision": revision, "frozen_files": len(pinned),
            "observed_event_count": count, "live_log_sha256": log_hash, "supervisor_receipt_sha256": supervisor_hash,
            "export": {"name": name, "bytes": size, "sha256": item["sha256"], **pair.enet_counts(raw, project)},
            "pad_observation": "not-run", "drc": "not-run", **dict.fromkeys(pair.GATES, False)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=CONTROLS)
    parser.add_argument("run_directory", type=Path)
    parser.add_argument("acquisition_receipt", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.run_directory, args.acquisition_receipt, args.operation)))
    except (ValueError, OSError, KeyError, TypeError, AttributeError, RuntimeError) as error:
        parser.exit(1, f"RA6E2 single ENET observation rejected: {error}\n")


if __name__ == "__main__":
    main()
