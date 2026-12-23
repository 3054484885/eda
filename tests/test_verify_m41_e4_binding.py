from datetime import datetime, timezone
import unittest

from scripts.verify_m41_e4_binding import validate


NOW = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)


def receipt():
    value = {
        "schema_version": 1,
        "run_id": "run-1", "snapshot_id": "snap-1", "project_uuid": "project-1", "root_sha256": "a" * 64,
        "session_id": "session-1", "renderer_id": "renderer-1", "invocation_id": "invoke-1", "engine_sha256": "b" * 64,
        "page_uuid": "page-1", "board_uuid": "board-1",
        "revision_witness": {
            "verification_state": "verified", "authority": "project-revision", "verified_by": "declared-verifier",
            "evidence_id": "revision-1", "locator": "project/revision", "observed_value": "rev-1",
            "run_id": "run-1", "snapshot_id": "snap-1", "project_uuid": "project-1", "root_sha256": "a" * 64,
        },
        "binding_token": {
            "token_id": "token-1", "run_id": "run-1", "snapshot_id": "snap-1", "project_uuid": "project-1", "root_sha256": "a" * 64,
            "session_id": "session-1", "renderer_id": "renderer-1", "invocation_id": "invoke-1", "engine_sha256": "b" * 64,
            "page_uuid": "page-1", "board_uuid": "board-1",
            "issued_at": "2026-12-23T11:59:00Z", "expires_at": "2026-12-23T12:01:00Z",
        },
        "artifacts": [],
        "host_before": {}, "host_after": {},
        "lifecycle": {"save": "saved", "close": "closed", "reopen": "reopened", "independent_process": True, "readback_match": True},
    }
    for key in ("session_id", "renderer_id", "invocation_id", "engine_sha256"):
        value["host_before"][key] = value[key]
        value["host_after"][key] = value[key]
    for key in ("run_id", "snapshot_id", "project_uuid", "root_sha256"):
        value["host_before"][key] = value[key]
        value["host_after"][key] = value[key]
    value["host_before"]["changed"] = False
    value["host_after"]["changed"] = False
    for kind in ("manifest", "inventory", "schematic_page", "pcb_page", "enet"):
        item = {"kind": kind, "evidence_id": f"ev-{kind}", "sha256": "c" * 64, "locator": f"host://{kind}"}
        for key in ("run_id", "snapshot_id", "project_uuid", "root_sha256", "session_id", "renderer_id", "invocation_id", "engine_sha256"):
            item[key] = value[key]
        if kind in {"schematic_page", "pcb_page"}:
            item["page_uuid"] = value["page_uuid"]
            item["board_uuid"] = value["board_uuid"]
        value["artifacts"].append(item)
    return value


class E4BindingTests(unittest.TestCase):
    def test_consistent_receipt_is_not_host_or_engineering_verification(self):
        result = validate(receipt(), now=NOW)
        self.assertEqual(result["state"], "contract-consistent")
        self.assertFalse(result["host_authenticated"])
        self.assertFalse(result["engineering_verified"])

    def test_missing_token_blocks(self):
        value = receipt()
        del value["binding_token"]
        self.assertIn("missing-binding-token", validate(value, now=NOW)["blockers"])

    def test_expired_token_blocks(self):
        value = receipt()
        value["binding_token"]["expires_at"] = "2026-12-23T12:00:00Z"
        self.assertIn("token-expired", validate(value, now=NOW)["blockers"])

    def test_future_issued_token_blocks(self):
        value = receipt()
        value["binding_token"]["issued_at"] = "2026-12-23T12:00:01Z"
        self.assertIn("token-issued-in-future", validate(value, now=NOW)["blockers"])

    def test_cross_context_token_and_artifact_pairing_block(self):
        value = receipt()
        value["binding_token"]["snapshot_id"] = "snapshot-B"
        value["artifacts"][-1]["run_id"] = "run-B"
        blockers = validate(value, now=NOW)["blockers"]
        self.assertIn("token-context-mismatch:snapshot_id", blockers)
        self.assertIn("artifact-context-mismatch:enet:run_id", blockers)

    def test_wrong_host_session_renderer_invocation_or_engine_blocks(self):
        for field in ("session_id", "renderer_id", "invocation_id", "engine_sha256"):
            with self.subTest(field=field):
                value = receipt()
                value["artifacts"][0][field] = "wrong"
                self.assertTrue(any(f"artifact-host-mismatch:manifest:{field}" == b for b in validate(value, now=NOW)["blockers"]))

    def test_missing_artifact_and_cross_run_receipt_block(self):
        value = receipt()
        value["artifacts"] = [item for item in value["artifacts"] if item["kind"] != "pcb_page"]
        value["run_id"] = "run-B"
        blockers = validate(value, now=NOW)["blockers"]
        self.assertIn("missing-artifact:pcb_page", blockers)
        self.assertIn("token-context-mismatch:run_id", blockers)

    def test_concurrent_host_change_blocks(self):
        value = receipt()
        value["host_after"]["changed"] = True
        self.assertIn("host-changed-during-binding", validate(value, now=NOW)["blockers"])

    def test_save_close_reopen_and_independent_readback_failures_block(self):
        for key, bad in (("save", "failed"), ("close", "failed"), ("reopen", "failed"), ("readback_match", False)):
            with self.subTest(key=key):
                value = receipt()
                value["lifecycle"][key] = bad
                self.assertEqual(validate(value, now=NOW)["state"], "blocked")

    def test_page_board_mismatch_blocks(self):
        value = receipt()
        value["artifacts"][2]["page_uuid"] = "page-B"
        self.assertIn("artifact-page-board-mismatch:schematic_page", validate(value, now=NOW)["blockers"])

    def test_malformed_digests_and_naive_clock_block(self):
        value = receipt()
        value["engine_sha256"] = "not-a-digest"
        value["artifacts"][0]["sha256"] = "not-a-digest"
        blockers = validate(value, now=NOW)["blockers"]
        self.assertIn("invalid-engine-sha256", blockers)
        self.assertIn("artifact-evidence-incomplete:manifest", blockers)
        naive = validate(receipt(), now=datetime(2026, 12, 23, 12, 0))
        self.assertIn("verifier-clock-must-be-timezone-aware", naive["blockers"])

    def test_cross_project_revision_witness_blocks(self):
        value = receipt()
        value["revision_witness"]["root_sha256"] = "d" * 64
        self.assertIn("revision-witness-context-mismatch:root_sha256", validate(value, now=NOW)["blockers"])


if __name__ == "__main__":
    unittest.main()
