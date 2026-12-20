"""Replay the M4.1 visible-host records. Local consistency only; not source authority."""
from __future__ import annotations

import argparse
from datetime import datetime
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import stat


def require(condition, message):
    if not condition:
        raise ValueError(message)


def pairs(items):
    result = {}
    for key, value in items:
        require(key not in result, f"duplicate JSON member: {key}")
        result[key] = value
    return result


def reject_constant(value):
    raise ValueError(f"invalid JSON constant: {value}")


def parse(raw):
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=reject_constant)


def digest(raw):
    return sha256(raw).hexdigest()


def sha(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def utc(value):
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(result.tzinfo is not None and result.utcoffset().total_seconds() == 0, "expected UTC timestamp")
    return result


def checked_path(path):
    path = path.absolute()
    require(path == path.resolve(strict=True), f"redirected evidence path: {path.name}")
    for entry in (path, *path.parents):
        info = entry.lstat()
        require(not stat.S_ISLNK(info.st_mode) and not (
            getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ), f"reparse point in evidence: {entry.name}")
    return path


def read(path):
    file = checked_path(path)
    require(file.is_file(), f"expected regular file: {file.name}")
    return file.read_bytes()


def snapshot(root):
    rows = []
    for child in checked_path(root).iterdir():
        if checked_path(child).is_dir():
            rows.extend({**row, "path": f"{child.name}/{row['path']}"} for row in snapshot(child))
        else:
            raw = read(child)
            rows.append({"path": child.name, "bytes": len(raw), "sha256": digest(raw)})
    return rows


def inventory(rows):
    result = {}
    for row in rows:
        require(set(row) == {"path", "bytes", "sha256"} and nonempty(row["path"])
                and type(row["bytes"]) is int and row["bytes"] >= 0 and sha(row["sha256"]), "invalid inventory row")
        name = row["path"]
        require(name.casefold() not in result, "duplicate inventory path")
        result[name.casefold()] = row
    return result


BUILD_KEYS = ("executable_sha256", "engine_sha256", "bootstrap_sha256", "runtime_manifest_sha256", "guard_sha256", "module_sha256")
PREFIX = ("mode-query-started", "mode-query-returned", "doctor-started", "doctor-returned", "editor-started", "window-visible", "command-context-ready")
SUFFIX = ("editor-returned", "dispose-started", "dispose-returned", "host-disposed")
IMPORT = ("native-import-intent", "native-import-manifest-observed", "native-save-selection", "native-save-result", "native-save-selection", "native-save-result")
COLD = ("active-tab", "export-sealed", "active-tab", "export-sealed", "pads-observed", "same-session-captures-returned")


def stage(root, operation, middle):
    launch = parse(read(root / "launch.json"))
    process = parse(read(root / "process-observation.json"))
    post = parse(read(root / "postflight-inventory.json"))
    log = read(root / "visible-readback.jsonl")
    events = [parse(line) for line in log.decode("utf-8-sig").splitlines()]
    require(tuple(e["step"] for e in events) == PREFIX + middle + SUFFIX, f"{operation}: unexpected event sequence")
    rid, pid, session = launch["run_id"], launch["pid"], events[0]["host_session_id"]
    require(launch["operation"] == operation and Path(launch["run_root"]) == root
            and nonempty(rid) and nonempty(session) and type(pid) is int and pid > 0
            and all(sha(launch[k]) for k in BUILD_KEYS), f"{operation}: invalid launch binding")
    require(all(e["run_id"] == rid and e["host_session_id"] == session for e in events), f"{operation}: mixed run or session")
    window = events[5]
    require(window["pid"] == pid and window["project_uuid"] == launch["project_uuid"]
            and all(type(window[k]) is int and window[k] > 0 for k in ("window_id", "renderer_id")), f"{operation}: wrong window binding")
    require(all(x["run_id"] == rid and x["pid"] == pid and type(x["exit_code"]) is int and x["exit_code"] == 0
                for x in (process, post)) and process["exited"] is True and process["residual_pids"] == []
            and process["census_error"] is None and process["evidence_origin"] == "retained-process-handle"
            and post["process_absent"] is True and post["exit_evidence_origin"] == process["evidence_origin"]
            and post["original_unchanged"] is True and post["copy_unchanged"] is True
            and post["original_difference"] == [] and post["copy_difference"] == [], f"{operation}: clean exit and unchanged inputs not established")
    require(utc(process["process_created_utc"]) <= utc(launch["started_utc"]) <= utc(process["observed_utc"]) <= utc(post["observed_utc"]), f"{operation}: process timestamps out of order")
    pre = parse(read(root / "preflight-inventory.json"))
    require(pre["inventory_receipt_sha256"] == launch["inventory_receipt_sha256"], f"{operation}: input receipt mismatch")
    bound = inventory(pre["original"])
    require(all(inventory(rows) == bound for rows in (pre["copy"], post["original_inventory"], post["copy_inventory"], snapshot(root / "input/project")))
            and bound[window["manifest_name"].casefold()]["sha256"] == window["manifest_sha256"], f"{operation}: input inventory differs")
    return launch, process, post, window, session, events[len(PREFIX):-len(SUFFIX)], bound, digest(log)


def check_active(active, project, doc, kind):
    tab = f"{doc}@{project}"
    require(nonempty(project) and nonempty(doc) and active == {"uuid": doc, "project": project, "type": kind, "tab": tab}, "wrong active document")
    return tab


def verify(import_root, cold_root):
    import_root, cold_root = checked_path(import_root), checked_path(cold_root)
    a, ap, apost, aw, a_session, ae, _, a_log = stage(import_root, "native-import-save", IMPORT)
    b, bp, _, bw, b_session, be, cold_inventory, b_log = stage(cold_root, "readback", COLD)
    require(a["run_id"] != b["run_id"] and a_session != b_session
            and utc(apost["observed_utc"]) < utc(bp["process_created_utc"])
            and all(a[k] == b[k] for k in BUILD_KEYS), "expected later independent run on the same build")
    archive = read(import_root / "input/native-source.epro2")
    archive_hash = digest(archive)
    intent, manifest = ae[:2]
    name = a["import_project_name"]
    require(isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_-]+", name) is not None, "invalid project name")
    project = intent["imported_project_uuid"]
    require(sha(project) and project != aw["project_uuid"] and project == manifest["imported_project_uuid"]
            and intent["project_name"] == name and len(archive) == a["import_archive_bytes"] == intent["archive_bytes"]
            and archive_hash == a["import_archive_sha256"] == intent["archive_sha256"] == manifest["archive_sha256"]
            and sha(manifest["manifest_sha256"]), "archive or imported manifest observation mismatch")
    receipt_path = import_root / "native-import-inventory.json"
    receipt_raw = read(receipt_path)
    receipt = parse(receipt_raw)
    frozen_root = import_root / "documents/LCEDA-Pro/projects" / name
    manifest_name = name + ".eprj3"
    require(receipt["run_id"] == a["run_id"] and receipt["archive_sha256"] == archive_hash
            and receipt["revision_kind"] == "native-ui-import-after-observed-exit" and receipt["revision"] == name
            and digest(receipt_raw) == b["inventory_receipt_sha256"] and Path(b["source_inventory_path"]) == receipt_path
            and Path(b["source_root"]) == frozen_root and b["source_manifest_relative"] == bw["manifest_name"] == manifest_name,
            "cold readback does not pin this frozen receipt")
    frozen = inventory(receipt["files"])
    require(frozen == cold_inventory == inventory(snapshot(frozen_root)) and manifest_name.casefold() in frozen
            and all(any(row["path"].startswith(prefix) and row["path"].endswith(ext) and row["bytes"] > 0 for row in frozen.values())
                    for prefix, ext in (("sch/", ".esch2"), ("pcb/", ".epcb2"))), "incomplete or substituted frozen project")
    save_ids, cold_ids, export_ids, file_ids, files = [], [], [], [], {}
    for i, (side, kind) in enumerate((("schematic", 1), ("pcb", 3))):
        doc = bw[f"{side}_document_uuid"]
        selection, saved = ae[2+2*i:4+2*i]
        tab = check_active(selection["response"], project, doc, kind)
        for event in (selection, saved):
            require(event["side"] == side and event["project_uuid"] == project and all(event[k] == aw[k] for k in ("window_id", "renderer_id")), "save selection differs in side or renderer")
            save_ids.append(event["invocation_id"])
        response = saved["response"]
        require(response["schema_version"] == 1 and response["kind"] == f"active-{side}-save"
                and response["project_uuid"] == project and response[f"{side}_uuid"] == doc
                and response["before"] == response["after"] == {"state": "matched", "tab_id": tab}
                and response["sdk_result"] == "true" and response["saved"] is True, "typed save did not succeed on the selected tab")
        active, sealed = be[2*i:2*i+2]
        cold_tab = check_active(active["active"], b["project_uuid"], doc, kind)
        identity = dict(project_uuid=b["project_uuid"], document_uuid=doc, document_type=kind, tab_id=cold_tab)
        event = sealed["event"]
        filename = f"{side}.enet"
        raw = read(cold_root / "downloads" / filename)
        require(active["side"] == sealed["side"] == side and sealed["active_before"] == sealed["active_after"] == identity
                and active["invocation_id"] == sealed["before_invocation_id"] and event["name"] == filename
                and event["run_id"] == b["run_id"] and event["host_session_id"] == b_session and event["document_uuid"] == doc
                and nonempty(event["file_identity"]) and len(raw) > 0 and len(raw) == event["byte_length"] and digest(raw) == event["sha256"], "export seal mismatch")
        cold_ids.extend((active["invocation_id"], sealed["after_invocation_id"]))
        export_ids.append(event["export_id"])
        file_ids.append(event["file_identity"])
        files[side] = {"bytes": len(raw), "sha256": event["sha256"]}
    require(bw["schematic_document_uuid"] != bw["pcb_document_uuid"], "documents must be distinct")
    pads = be[4]["pads"]
    require(pads["tab_id"] == cold_tab and isinstance(pads["rows"], list) and pads["rows"] and
            be[5]["engineering_verified"] is False and be[5]["source_revision_verified"] is False, "wrong pad scope or inflated authority")
    pad_keys, primitive_ids = set(), set()
    for row in pads["rows"]:
        require(all(nonempty(row[k]) for k in ("ref", "pin", "primitive_id")) and row["pad_number"] == row["pin"]
                and isinstance(row["net"], str) and type(row["layer"]) is int
                and all(type(row[k]) in (int, float) and math.isfinite(row[k]) for k in ("x", "y")), "invalid pad summary row")
        pad_keys.add((row["ref"], row["pin"]))
        primitive_ids.add(row["primitive_id"])
    require(len(pad_keys) == len(primitive_ids) == len(pads["rows"]) and len(set(file_ids)) == 2,
            "reused pad or export file identity")
    cold_ids.extend((pads["first_invocation_id"], pads["second_invocation_id"]))
    identifiers = save_ids + cold_ids + export_ids
    require(all(nonempty(i) for i in identifiers) and len(set(identifiers)) == len(identifiers), "reused or missing invocation or export ID")
    return {"schema_version": 1, "state": "observed-lineage-consistent", "source_revision_verified": False, "engineering_verified": False,
            "migration_authorized": False, "import_run": a["run_id"], "cold_run": b["run_id"],
            "import_log_sha256": a_log, "cold_log_sha256": b_log, "frozen_receipt_sha256": digest(receipt_raw),
            "frozen_files": len(frozen), "exports": files, "scoped_pad_rows": len(pads["rows"]),
            "pad_evidence": "producer-reported-repeat-summary"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("import_run", type=Path)
    parser.add_argument("cold_run", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.import_run, args.cold_run)))
    except (ValueError, OSError, RuntimeError, KeyError, TypeError, AttributeError) as error:
        parser.exit(1, f"Observation rejected: {error}\n")


if __name__ == "__main__":
    main()
