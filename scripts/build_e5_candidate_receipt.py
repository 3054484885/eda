from __future__ import annotations
import argparse, hashlib, json
from datetime import datetime
from pathlib import Path

def load(path: Path):
    with path.open(encoding="utf-8") as f: return json.load(f)

def instant(value):
    if not isinstance(value, str): return None
    try: return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError: return None

def main() -> int:
    ap=argparse.ArgumentParser()
    ap.add_argument("--writer", type=Path)
    ap.add_argument("--reader", type=Path)
    ap.add_argument("--seal", type=Path)
    ap.add_argument("--output", type=Path)
    ap.add_argument("--verify", type=Path)
    a=ap.parse_args()
    if a.verify:
        value=load(a.verify); supplied=value.pop("receipt_sha256", None)
        expected=hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(",",":" )).encode()).hexdigest()
        print(json.dumps({"valid": supplied == expected, "path": str(a.verify)}))
        return 0 if supplied == expected else 2
    if not all((a.writer, a.reader, a.seal, a.output)): ap.error("writer, reader, seal and output are required unless --verify is used")
    w=load(a.writer); r=load(a.reader); s=load(a.seal)
    blockers=[]
    wp=load(a.writer.parent/"launch.json"); rp=load(a.reader.parent/"launch.json")
    wl=load(a.writer.parent/"lifecycle-observation.json"); rl=load(a.reader.parent/"lifecycle-observation.json")
    if wp.get("pid") == rp.get("pid"): blockers.append("process-identities-not-distinct")
    for label, value in (("writer", wp.get("pid")), ("reader", rp.get("pid"))):
        if not isinstance(value, int) or value <= 0: blockers.append(label + "-pid-invalid")
    for label, value in (("writer", wp.get("supervisor_run_id")), ("reader", rp.get("supervisor_run_id"))):
        if not isinstance(value, str) or not value or len(value) > 128 or any(ch not in "0123456789abcdef-" for ch in value.lower()): blockers.append(label + "-run-id-invalid")
    for label, value in (("writer", wp.get("exe")), ("reader", rp.get("exe"))):
        if not isinstance(value, str) or not value.lower().startswith("d:\\"): blockers.append(label + "-executable-path-invalid")
    if not (wl.get("exited") is True and wl.get("exit_code") == 0 and not wl.get("possible_residual_pids")): blockers.append("writer-exit-unconfirmed")
    if not (rl.get("exited") is True and rl.get("exit_code") == 0 and not rl.get("possible_residual_pids")): blockers.append("reader-exit-unconfirmed")
    if w.get("status") != "e5-save-close-host-candidate": blockers.append("writer-state")
    if r.get("status") != "e5-tab-baseline-candidate": blockers.append("reader-state")
    if r.get("project_bytes_unchanged") is not True: blockers.append("reader-copy-mutated")
    if not isinstance(s.get("snapshot_id"), str) or not isinstance(s.get("root_sha256"), str): blockers.append("snapshot-identity")
    if s.get("source_run_id") != wp.get("supervisor_run_id"): blockers.append("snapshot-writer-lineage-mismatch")
    if s.get("kind") != "e5-complete-project-snapshot" or s.get("state") != "byte-snapshot-sealed-candidate" or s.get("inventory_sha256") != s.get("root_sha256"): blockers.append("snapshot-contract")
    if wp.get("inventory_sha256") != s.get("root_sha256"): blockers.append("writer-snapshot-inventory-mismatch")
    if rp.get("inventory_sha256") != s.get("root_sha256"): blockers.append("reader-snapshot-inventory-mismatch")
    writer_exit=instant(wl.get("observed_utc")); sealed=instant(s.get("created_at")); reader_start=instant(rp.get("started_utc"))
    if not all((writer_exit, sealed, reader_start)): blockers.append("lifecycle-timestamps-missing")
    elif not (writer_exit <= sealed <= reader_start): blockers.append("lifecycle-order-invalid")
    receipt={"schema_version":1,"kind":"m41-e5-candidate-lifecycle-receipt","state":"candidate" if not blockers else "blocked","engineering_verified":False,"writer_run_id":wp.get("supervisor_run_id"),"reader_run_id":rp.get("supervisor_run_id"),"writer_pid":wp.get("pid"),"reader_pid":rp.get("pid"),"snapshot_id":s.get("snapshot_id"),"root_sha256":s.get("root_sha256"),"writer_exit_observed_at":wl.get("observed_utc"),"snapshot_sealed_at":s.get("created_at"),"reader_started_at":rp.get("started_utc"),"writer_before_tab_evidence_id":w.get("before_evidence_id"),"writer_after_tab_evidence_id":w.get("after_evidence_id"),"reader_status":r.get("status"),"blockers":blockers}
    raw=json.dumps(receipt,ensure_ascii=False,sort_keys=True,separators=(",",":" )).encode()
    receipt["receipt_sha256"]=hashlib.sha256(raw).hexdigest()
    a.output.parent.mkdir(parents=True,exist_ok=True)
    if a.output.exists(): raise FileExistsError("candidate receipt output already exists")
    a.output.write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+"\n",encoding="utf-8",newline="\n")
    print(json.dumps({"state":receipt["state"],"blockers":blockers,"output":str(a.output)}))
    return 0 if not blockers else 2
if __name__ == "__main__": raise SystemExit(main())
