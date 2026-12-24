import json, subprocess, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_e5_candidate_receipt.py"

class E5CandidateReceiptTests(unittest.TestCase):
    def test_self_verification_rejects_tampering(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            p=Path(td)/"receipt.json"; p.write_text(json.dumps({"state":"candidate","receipt_sha256":"bad"}))
            result=subprocess.run([sys.executable,str(SCRIPT),"--verify",str(p)],capture_output=True,text=True)
            self.assertEqual(result.returncode,2); self.assertIn("\"valid\": false",result.stdout)
    def test_rejects_duplicate_pid(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            root=Path(td); writer=root/"writer"; reader=root/"reader"
            for d in (writer, reader): d.mkdir()
            launch={"supervisor_run_id":"run-1","pid":42,"inventory_sha256":"a"*64,"started_utc":"2026-01-01T00:00:00Z"}
            (writer/"launch.json").write_text(json.dumps(launch)); (reader/"launch.json").write_text(json.dumps(launch))
            life={"exited":True,"exit_code":0,"possible_residual_pids":[],"observed_utc":"2026-01-01T00:01:00Z"}
            for d in (writer,reader): (d/"lifecycle-observation.json").write_text(json.dumps(life))
            (writer/"supervisor-result.json").write_text(json.dumps({"status":"e5-save-close-host-candidate"}))
            (reader/"supervisor-result.json").write_text(json.dumps({"status":"e5-tab-baseline-candidate","project_bytes_unchanged":True}))
            seal=root/"seal.json"; seal.write_text(json.dumps({"kind":"e5-complete-project-snapshot","state":"byte-snapshot-sealed-candidate","snapshot_id":"s","source_run_id":"run-1","root_sha256":"a"*64,"inventory_sha256":"a"*64,"created_at":"2026-01-01T00:02:00Z"}))
            out=root/"out.json"; p=subprocess.run([sys.executable,str(SCRIPT),"--writer",str(writer/"supervisor-result.json"),"--reader",str(reader/"supervisor-result.json"),"--seal",str(seal),"--output",str(out)],capture_output=True,text=True)
            self.assertEqual(p.returncode,2); self.assertIn("process-identities-not-distinct",p.stdout)

    def test_rejects_snapshot_from_other_writer(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            root=Path(td); writer=root/"writer"; reader=root/"reader"
            for d in (writer, reader): d.mkdir()
            for d,pid,run in ((writer,42,"run-w"),(reader,43,"run-r")):
                (d/"launch.json").write_text(json.dumps({"supervisor_run_id":run,"pid":pid,"inventory_sha256":"a"*64,"started_utc":"2026-01-01T00:00:00Z"}))
                (d/"lifecycle-observation.json").write_text(json.dumps({"exited":True,"exit_code":0,"possible_residual_pids":[],"observed_utc":"2026-01-01T00:01:00Z"}))
            (writer/"supervisor-result.json").write_text(json.dumps({"status":"e5-save-close-host-candidate"}))
            (reader/"supervisor-result.json").write_text(json.dumps({"status":"e5-tab-baseline-candidate","project_bytes_unchanged":True}))
            seal=root/"seal.json"; seal.write_text(json.dumps({"kind":"e5-complete-project-snapshot","state":"byte-snapshot-sealed-candidate","snapshot_id":"s","source_run_id":"other","root_sha256":"a"*64,"inventory_sha256":"a"*64,"created_at":"2026-01-01T00:02:00Z"}))
            out=root/"out.json"; p=subprocess.run([sys.executable,str(SCRIPT),"--writer",str(writer/"supervisor-result.json"),"--reader",str(reader/"supervisor-result.json"),"--seal",str(seal),"--output",str(out)],capture_output=True,text=True)
            self.assertEqual(p.returncode,2); self.assertIn("snapshot-writer-lineage-mismatch",p.stdout)

    def test_rejects_reader_inventory_mismatch(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".runtime") as td:
            root=Path(td); writer=root/"writer"; reader=root/"reader"
            for d,pid,run,inv in ((writer,42,"run-w","a"*64),(reader,43,"run-r","b"*64)):
                d.mkdir(); (d/"launch.json").write_text(json.dumps({"supervisor_run_id":run,"pid":pid,"inventory_sha256":inv,"started_utc":"2026-01-01T00:00:00Z"})); (d/"lifecycle-observation.json").write_text(json.dumps({"exited":True,"exit_code":0,"possible_residual_pids":[],"observed_utc":"2026-01-01T00:01:00Z"}))
            (writer/"supervisor-result.json").write_text(json.dumps({"status":"e5-save-close-host-candidate"})); (reader/"supervisor-result.json").write_text(json.dumps({"status":"e5-tab-baseline-candidate","project_bytes_unchanged":True}))
            seal=root/"seal.json"; seal.write_text(json.dumps({"kind":"e5-complete-project-snapshot","state":"byte-snapshot-sealed-candidate","snapshot_id":"s","source_run_id":"run-w","root_sha256":"a"*64,"inventory_sha256":"a"*64,"created_at":"2026-01-01T00:02:00Z"}))
            out=root/"out.json"; p=subprocess.run([sys.executable,str(SCRIPT),"--writer",str(writer/"supervisor-result.json"),"--reader",str(reader/"supervisor-result.json"),"--seal",str(seal),"--output",str(out)],capture_output=True,text=True)
            self.assertEqual(p.returncode,2); self.assertIn("reader-snapshot-inventory-mismatch",p.stdout)
