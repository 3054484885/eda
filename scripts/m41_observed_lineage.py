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
    process_raw = read(root / "process-observation.json")
    process = parse(process_raw)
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
    pre_raw = read(root / "preflight-inventory.json")
    pre = parse(pre_raw)
    require(pre["inventory_receipt_sha256"] == launch["inventory_receipt_sha256"], f"{operation}: input receipt mismatch")
    bound = inventory(pre["original"])
    require(all(inventory(rows) == bound for rows in (pre["copy"], post["original_inventory"], post["copy_inventory"], snapshot(root / "input/project")))
            and bound[window["manifest_name"].casefold()]["sha256"] == window["manifest_sha256"], f"{operation}: input inventory differs")
    return launch, process, post, window, session, events[len(PREFIX):-len(SUFFIX)], bound, digest(log), digest(process_raw), digest(pre_raw)


def check_live_supervisor(root, launch, process, session, log_hash, process_hash, inventory_hash,
                          event_count, *, archive_hash=None, frozen_root=None):
    raw = read(root / "live-supervisor-observation.json")
    seen = parse(raw)
    label = "live supervisor receipt"
    require(type(seen["schema_version"]) is int and seen["schema_version"] == 1
            and seen["kind"] == "retained-process-ui-observation"
            and all(seen[k] == launch[k] for k in ("operation", "run_id", "pid", "module_sha256"))
            and type(seen["pid"]) is int and seen["process_created_utc"] == process["process_created_utc"]
            and seen["host_session_id"] == session and seen["live_log_sha256"] == log_hash
            and seen["process_observation_sha256"] == process_hash and seen["inventory_sha256"] == inventory_hash
            and type(seen["host_event_count"]) is int and seen["host_event_count"] == event_count
            and all(seen[k] is False for k in ("source_revision_verified", "engineering_verified", "migration_authorized")),
            f"{label}: wrong run, captured bytes, event count, or authority")
    events = seen["ui_events"]
    if archive_hash is None:
        require(events == [], f"{label}: unexpected readback UI events")
        return digest(raw)
    require(isinstance(events, list) and tuple(e["step"] for e in events) == (
        "chooser-confirmed", "create-form-confirmed", "native-success-observed"),
        f"{label}: native import UI sequence missing")
    chooser, form, success = events
    ids = [event["observation_id"] for event in events]
    times = [utc(event["utc"]) for event in events]
    require(all(nonempty(value) for value in ids) and len(set(ids)) == 3
            and all(event["run_id"] == launch["run_id"] and type(event["pid"]) is int
                    and event["pid"] == launch["pid"] and event["process_created_utc"] == process["process_created_utc"]
                    and type(event["window_handle"]) is int and event["window_handle"] > 0
                    and event["window_handle"] == chooser["window_handle"] for event in events)
            and utc(launch["started_utc"]) <= times[0] <= times[1] <= times[2] <= utc(process["observed_utc"]),
            f"{label}: native import UI identity or chronology differs")
    require(Path(chooser["path"]) == root / "input/native-source.epro2" and chooser["sha256"] == archive_hash
            and chooser["target_absent"] is True and form["target_absent"] is True
            and Path(form["directory"]) == frozen_root.parent and form["project"] == frozen_root.name
            and form["format"] == "eprj3" and success["manifest_exists"] is True and nonempty(success["text"])
            and Path(success["manifest_path"]) == frozen_root / (frozen_root.name + ".eprj3"),
            f"{label}: chooser archive or created project differs")
    return digest(raw)


def check_active(active, project, doc, kind):
    tab = f"{doc}@{project}"
    require(nonempty(project) and nonempty(doc) and active == {"uuid": doc, "project": project, "type": kind, "tab": tab}, "wrong active document")
    return tab


PAD_CAPTURE_NAME = "pcb-pads-observation.json"
PAD_CAPTURE_LIMIT = 1024 * 1024
PAD_SCOPE = {(ref, pin) for ref in ("R1", "LED1") for pin in ("1", "2")}


def finite_number(value):
    return (type(value) in (int, float) and abs(value) <= 1.7976931348623157e308
            and math.isfinite(value))


def raw_pad_label(value, maximum, *, identity=False):
    if value is None:
        return not identity
    return (isinstance(value, str) and len(value.encode("utf-16-le", "surrogatepass")) <= 2 * maximum
            and re.search(r"[\x00-\x1f\x7f]", value) is None
            and (not identity or (bool(value) and value.strip() == value)))


def raw_pad_rows(response, active):
    require(isinstance(response, dict) and set(response) == {
        "project_uuid", "pcb_uuid", "tab_id", "components", "engineering_verified"
    } and response["project_uuid"] == active["project_uuid"]
        and response["pcb_uuid"] == active["document_uuid"] and response["tab_id"] == active["tab_id"]
        and response["engineering_verified"] is False, "wrong raw PCB pad response scope or authority")
    components = response["components"]
    require(isinstance(components, list) and len(components) == 2, "wrong raw PCB component scope")
    refs, primitive_ids, rows = set(), set(), {}
    for component in components:
        require(isinstance(component, dict) and set(component) == {
            "designator", "component_primitive_id", "pads"
        }, "invalid raw PCB component")
        ref, component_id, pads = (component[k] for k in ("designator", "component_primitive_id", "pads"))
        require(ref in ("R1", "LED1") and ref not in refs and raw_pad_label(component_id, 512, identity=True)
                and component_id not in primitive_ids and isinstance(pads, list) and 1 <= len(pads) <= 256,
                "invalid or duplicate raw PCB component")
        refs.add(ref)
        primitive_ids.add(component_id)
        for pad in pads:
            require(isinstance(pad, dict) and set(pad) == {"primitive_id", "pad_number", "net", "x", "y", "layer"}
                    and raw_pad_label(pad["primitive_id"], 512, identity=True)
                    and pad["primitive_id"] not in primitive_ids and raw_pad_label(pad["pad_number"], 128)
                    and raw_pad_label(pad["net"], 512) and type(pad["layer"]) is int and pad["layer"] in (1, 2, 12)
                    and all(finite_number(pad[k]) for k in ("x", "y")), "invalid or duplicate raw PCB pad")
            primitive_ids.add(pad["primitive_id"])
            if ref == "LED1":
                require(pad["pad_number"] not in (None, "999999"), "raw LED1 pad control inconclusive")
            key = ref, pad["pad_number"]
            if key in PAD_SCOPE:
                require(key not in rows, "ambiguous selected raw PCB pad")
                rows[key] = {"ref": ref, "pin": key[1], **pad}
    require(set(rows) == PAD_SCOPE, "selected raw PCB pad missing")
    return rows


def replay_pad_capture(root, observed, pcb_seal, summary_rows):
    declaration = observed["capture"]
    require(isinstance(declaration, dict) and set(declaration) == {"name", "byte_length", "sha256"}
            and declaration["name"] == PAD_CAPTURE_NAME and type(declaration["byte_length"]) is int
            and 0 < declaration["byte_length"] <= PAD_CAPTURE_LIMIT and sha(declaration["sha256"]),
            "invalid raw PCB pad capture declaration")
    path = checked_path(root / "downloads" / PAD_CAPTURE_NAME)
    require(path.is_file(), "expected regular raw PCB pad capture file")
    with path.open("rb") as file:
        raw = file.read(declaration["byte_length"] + 1)
    require(len(raw) == declaration["byte_length"] and digest(raw) == declaration["sha256"],
            "raw PCB pad capture integrity mismatch")
    capture = parse(raw.decode("utf-8"))
    active = pcb_seal["active_after"]
    require(isinstance(capture, dict) and set(capture) == {
        "schema_version", "kind", "run_id", "host_session_id", "pcb_enet_export_id", "active_before",
        "active_after", "before_invocation_id", "after_invocation_id", "responses"
    } and type(capture["schema_version"]) is int and capture["schema_version"] == 1
        and capture["kind"] == "active-pcb-pad-observation"
        and all(capture[k] == observed[k] for k in ("run_id", "host_session_id"))
        and capture["pcb_enet_export_id"] == pcb_seal["event"]["export_id"]
        and capture["active_before"] == capture["active_after"] == active
        and all(type(capture[key]["document_type"]) is int for key in ("active_before", "active_after"))
        and capture["before_invocation_id"] == pcb_seal["after_invocation_id"], "raw PCB pad capture binding mismatch")
    pads = observed["pads"]
    responses = capture["responses"]
    require(isinstance(responses, list) and len(responses) == 2, "expected two raw PCB pad responses")
    parsed = []
    for response, key in zip(responses, ("first_invocation_id", "second_invocation_id")):
        require(isinstance(response, dict) and set(response) == {"invocation_id", "response_json"}
                and response["invocation_id"] == pads[key] and isinstance(response["response_json"], str)
                and 0 < len(response["response_json"].encode("utf-8")) <= 160_000, "invalid raw PCB pad invocation or response")
        parsed.append(parse(response["response_json"]))
    first, second = (raw_pad_rows(response, active) for response in parsed)
    require(parsed[0] == parsed[1], "raw PCB pad responses differ")
    require(first == second == summary_rows and pads.get("led1_999999") == "not-reported-in-inventory",
            "raw PCB pad summary mismatch")
    return capture["after_invocation_id"]


def verify(import_root, cold_root, *, require_raw_pads=False, expected_archive_sha256=None, require_live_supervisor=False):
    import_root, cold_root = checked_path(import_root), checked_path(cold_root)
    a, ap, apost, aw, a_session, ae, _, a_log, ap_hash, _ = stage(import_root, "native-import-save", IMPORT)
    b, bp, _, bw, b_session, be, cold_inventory, b_log, bp_hash, b_pre_hash = stage(cold_root, "readback", COLD)
    require(a["run_id"] != b["run_id"] and a_session != b_session
            and utc(apost["observed_utc"]) < utc(bp["process_created_utc"])
            and all(a[k] == b[k] for k in BUILD_KEYS), "expected later independent run on the same build")
    archive = read(import_root / "input/native-source.epro2")
    archive_hash = digest(archive)
    if expected_archive_sha256 is not None:
        require(sha(expected_archive_sha256) and archive_hash == expected_archive_sha256,
                "staged archive does not match pinned archive SHA-256")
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
    supervisor_receipts = {}
    if require_live_supervisor:
        supervisor_receipts = {
            "import": check_live_supervisor(import_root, a, ap, a_session, a_log, ap_hash, digest(receipt_raw),
                                            len(PREFIX + IMPORT + SUFFIX), archive_hash=archive_hash, frozen_root=frozen_root),
            "cold": check_live_supervisor(cold_root, b, bp, b_session, b_log, bp_hash, b_pre_hash,
                                          len(PREFIX + COLD + SUFFIX)),
        }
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
    pcb_seal, observed = be[3:5]
    pads = observed["pads"]
    require(pads["tab_id"] == pcb_seal["active_after"]["tab_id"] and isinstance(pads["rows"], list) and pads["rows"] and
            be[5]["engineering_verified"] is False and be[5]["source_revision_verified"] is False, "wrong pad scope or inflated authority")
    pad_rows, primitive_ids = {}, set()
    for row in pads["rows"]:
        require(all(nonempty(row[k]) for k in ("ref", "pin", "primitive_id")) and row["pad_number"] == row["pin"]
                and isinstance(row["net"], str) and type(row["layer"]) is int
                and all(finite_number(row[k]) for k in ("x", "y")), "invalid pad summary row")
        pad_rows[row["ref"], row["pin"]] = row
        primitive_ids.add(row["primitive_id"])
    require(len(pad_rows) == len(primitive_ids) == len(pads["rows"]) and len(set(file_ids)) == 2,
            "reused pad or export file identity")
    cold_ids.extend((pads["first_invocation_id"], pads["second_invocation_id"]))
    pad_evidence = "producer-reported-repeat-summary"
    if "capture" in observed:
        cold_ids.append(replay_pad_capture(cold_root, observed, pcb_seal, pad_rows))
        pad_evidence = "raw-pad-observation-replayed"
    else:
        require(not require_raw_pads, "raw PCB pad capture required")
    identifiers = save_ids + cold_ids + export_ids
    require(all(nonempty(i) for i in identifiers) and len(set(identifiers)) == len(identifiers), "reused or missing invocation or export ID")
    return {"schema_version": 1, "state": "observed-lineage-consistent", "source_revision_verified": False, "engineering_verified": False,
            "migration_authorized": False, "import_run": a["run_id"], "cold_run": b["run_id"],
            "import_log_sha256": a_log, "cold_log_sha256": b_log, "frozen_receipt_sha256": digest(receipt_raw),
            "frozen_files": len(frozen), "exports": files, "scoped_pad_rows": len(pads["rows"]),
            "pad_evidence": pad_evidence,
            "archive_sha256": archive_hash, "archive_pin_matched": expected_archive_sha256 is not None,
            "live_supervisor_receipts": supervisor_receipts}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("import_run", type=Path)
    parser.add_argument("cold_run", type=Path)
    parser.add_argument("--require-raw-pads", action="store_true", help="reject legacy summary-only pad observations")
    parser.add_argument("--expected-archive-sha256", help="check staged bytes against an independently selected digest")
    parser.add_argument("--require-live-supervisor", action="store_true", help="require and cross-check both retained supervisor receipts")
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.import_run, args.cold_run, require_raw_pads=args.require_raw_pads,
                                expected_archive_sha256=args.expected_archive_sha256,
                                require_live_supervisor=args.require_live_supervisor)))
    except (ValueError, OSError, RuntimeError, KeyError, TypeError, AttributeError) as error:
        parser.exit(1, f"Observation rejected: {error}\n")


if __name__ == "__main__":
    main()
