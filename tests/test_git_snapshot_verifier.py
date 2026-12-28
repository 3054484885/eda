from __future__ import annotations

from contextlib import redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, HTTPServer
import subprocess
import sys
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from verify_git_snapshot import (
    CHUNK_SIZE,
    VerificationError,
    _git_environment,
    _normalize_subdirectory,
    _register_path,
    _validate_path,
    main,
    verify_git_snapshot,
)


def git(repo: Path, *args: str, input_bytes: bytes | None = None) -> bytes:
    result = subprocess.run(["git", "-C", str(repo), *args], input=input_bytes,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False,
                            env=_git_environment())
    if result.returncode:
        raise AssertionError(f"git fixture command failed: {args!r}: {result.stderr.decode(errors='replace')}")
    return result.stdout


class GitSnapshotVerifierTests(unittest.TestCase):
    def setUp(self):
        temp_root = ROOT / ".runtime" / "tmp"
        temp_root.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix="git-snapshot-test-", dir=temp_root)
        self.work = Path(self.temp.name)
        self.repo = self.work / "repo"
        self.snapshot = self.work / "snapshot"
        self.repo.mkdir()
        self.snapshot.mkdir()
        git(self.repo, "init", "--quiet")
        git(self.repo, "config", "user.name", "Fixture")
        git(self.repo, "config", "user.email", "fixture@example.invalid")
        git(self.repo, "config", "commit.gpgsign", "false")
        (self.repo / "outside.txt").write_bytes(b"outside tree\n")
        project = self.repo / "samples" / "board-eprj3"
        (project / "sources").mkdir(parents=True)
        (project / "project.eprj3").write_bytes(b'{"id":"fixture"}\n')
        (project / "sources" / "design.json").write_bytes(b'{"sheet":1}\n')
        (project / "assets.bin").write_bytes(bytes(range(256)))
        git(self.repo, "add", "outside.txt", "samples")
        git(self.repo, "commit", "--quiet", "-m", "fixture")
        self.commit = git(self.repo, "rev-parse", "HEAD").decode("ascii").strip()
        for source in project.rglob("*"):
            if source.is_file():
                target = self.snapshot / source.relative_to(project)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(source.read_bytes())
        self.project = project

    def tearDown(self):
        self.temp.cleanup()

    def verify(self, commit: str | None = None, subdirectory: str | None = "samples/board-eprj3"):
        return verify_git_snapshot(self.repo, commit or self.commit, self.snapshot, subdirectory)

    def observe_blob_processes(self):
        real_popen = subprocess.Popen
        processes = []

        def run_and_record(command, *args, **kwargs):
            process = real_popen(command, *args, **kwargs)
            if "cat-file" in command and "-t" not in command:
                processes.append(process)
            return process

        self.enterContext(patch("verify_git_snapshot.subprocess.Popen", side_effect=run_and_record))
        return processes

    def assert_blob_process_closed(self, process):
        self.assertIsNotNone(process.poll(), "Git blob process should have terminated")
        for stream in (process.stdin, process.stdout, process.stderr):
            if stream is not None:
                self.assertTrue(stream.closed, "Git blob process pipe should be closed")

    def test_exact_subtree_snapshot_verifies_candidate_revision_only(self):
        result = self.verify()
        self.assertEqual(result["verification_status"], "verified")
        self.assertTrue(result["claims"]["candidate_git_revision_verified"])
        self.assertEqual(result["claims"]["oshwhub_source_identity"], "unknown")
        self.assertEqual(result["claims"]["enet_same_revision"], "unknown")
        self.assertFalse(result["claims"]["authorization_to_write_or_advance"])
        self.assertEqual(result["comparison"]["git_file_count"], 3)
        self.assertEqual(result["comparison"]["compared_file_count"], 3)
        self.assertEqual(result["comparison"]["missing_from_snapshot"], [])
        self.assertEqual(result["comparison"]["extra_in_snapshot"], [])
        self.assertEqual(result["comparison"]["mismatched_files"], [])

    def test_report_is_deterministic_and_contains_complete_inventory_digests(self):
        first = self.verify()
        second = self.verify()
        self.assertEqual(first, second)
        self.assertEqual(len(first["comparison"]["git_inventory_sha256"]), 64)
        self.assertEqual(first["comparison"]["git_inventory_sha256"],
                         first["comparison"]["snapshot_inventory_sha256"])

    def test_batch_preserves_binary_empty_and_duplicate_blobs_in_one_process(self):
        binary = bytes(range(256)) * (CHUNK_SIZE // 256 + 1) + b"\r\n"
        files = {
            "assets.bin": binary,
            "duplicate.bin": binary,
            "empty.bin": b"",
            "project.eprj3": (self.project / "project.eprj3").read_bytes(),
            "sources/design.json": (self.project / "sources" / "design.json").read_bytes(),
        }
        for path, data in files.items():
            (self.project / path).write_bytes(data)
            (self.snapshot / path).write_bytes(data)
        git(self.repo, "add", "samples")
        git(self.repo, "commit", "--quiet", "-m", "batch fixture")
        commit = git(self.repo, "rev-parse", "HEAD").decode("ascii").strip()
        self.assertEqual(git(self.repo, "rev-parse", f"{commit}:samples/board-eprj3/assets.bin"),
                         git(self.repo, "rev-parse", f"{commit}:samples/board-eprj3/duplicate.bin"))

        processes = self.observe_blob_processes()
        result = self.verify(commit=commit)

        rows = [{"path": path, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                for path, data in sorted(files.items())]
        inventory = json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        expected_digest = hashlib.sha256(inventory).hexdigest()
        comparison = result["comparison"]
        self.assertEqual(result["verification_status"], "verified")
        self.assertEqual(comparison["compared_file_count"], len(files))
        self.assertEqual(comparison["git_inventory_sha256"], expected_digest)
        self.assertEqual(comparison["snapshot_inventory_sha256"], expected_digest)
        self.assertEqual(len(processes), 1)
        self.assert_blob_process_closed(processes[0])

    def test_missing_loose_blob_blocks_cli_and_closes_batch_process(self):
        blob_oid = git(self.repo, "rev-parse", f"{self.commit}:samples/board-eprj3/sources/design.json")
        oid = blob_oid.decode("ascii").strip()
        object_path = self.repo / ".git" / "objects" / oid[:2] / oid[2:]
        moved_object = object_path.replace(self.work / "saved-blob")

        processes = self.observe_blob_processes()
        output = io.StringIO()
        with redirect_stdout(output):
            exit_code = main(["--repository", str(self.repo), "--commit", self.commit,
                              "--snapshot", str(self.snapshot), "--subdirectory", "samples/board-eprj3"])

        report = json.loads(output.getvalue())
        self.assertEqual(exit_code, 2)
        self.assertEqual(report["verification_status"], "blocked")
        self.assertIn("missing or unreadable", report["error"])
        self.assertFalse(report["claims"]["candidate_git_revision_verified"])
        self.assertFalse(report["claims"]["authorization_to_write_or_advance"])
        self.assertFalse(object_path.exists())
        self.assertEqual(list((self.repo / ".git").rglob("*.lock")), [])
        self.assertEqual(len(processes), 1)
        self.assert_blob_process_closed(processes[0])

        moved_object.replace(object_path)
        self.assertEqual(self.verify()["verification_status"], "verified")

    def test_stalled_blob_output_times_out_and_closes_pipes(self):
        real_popen = subprocess.Popen
        processes = []

        def stall_batch(command, *args, **kwargs):
            if "cat-file" not in command or "--batch" not in command:
                return real_popen(command, *args, **kwargs)
            # Leave metadata commands real. The substitute's bounded lifetime also
            # lets the test finish if the verifier fails to enforce its timeout.
            self.enterContext(patch("verify_git_snapshot.GIT_TIMEOUT_SECONDS", 0.5))
            child = [sys.executable, "-B", "-I", "-c", "from threading import Event; Event().wait(4)"]
            process = real_popen(child, *args, **kwargs)
            processes.append(process)
            return process

        with patch("verify_git_snapshot.subprocess.Popen", side_effect=stall_batch):
            with self.assertRaisesRegex(VerificationError, "blob reading timed out"):
                self.verify()

        self.assertEqual(len(processes), 1)
        self.assert_blob_process_closed(processes[0])

    def test_extra_missing_and_modified_snapshot_files_fail_closed(self):
        (self.snapshot / "extra.txt").write_bytes(b"extra")
        extra = self.verify()
        self.assertEqual(extra["verification_status"], "mismatch")
        self.assertEqual(extra["comparison"]["extra_in_snapshot"], ["extra.txt"])
        (self.snapshot / "extra.txt").unlink()
        (self.snapshot / "sources" / "design.json").unlink()
        missing = self.verify()
        self.assertEqual(missing["comparison"]["missing_from_snapshot"], ["sources/design.json"])
        (self.snapshot / "sources" / "design.json").write_bytes(b"changed")
        changed = self.verify()
        self.assertEqual(changed["comparison"]["mismatched_files"], ["sources/design.json"])
        self.assertFalse(changed["claims"]["candidate_git_revision_verified"])

    def test_wrong_subdirectory_and_wrong_commit_are_blocked(self):
        with self.assertRaisesRegex(VerificationError, "subdirectory"):
            self.verify(subdirectory="samples/not-the-project")
        with self.assertRaisesRegex(VerificationError, "commit|object ID"):
            self.verify(commit="0" * len(self.commit))

    def test_git_environment_blocks_repository_object_and_config_redirection(self):
        env = _git_environment({
            "PATH": os.environ.get("PATH", ""),
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": "core.quotepath",
            "GIT_CONFIG_VALUE_0": "true",
            "GIT_CONFIG_PARAMETERS": "'core.fsmonitor=true'",
            "GIT_DIR": "D:/attacker/.git",
            "GIT_WORK_TREE": "D:/attacker",
            "GIT_COMMON_DIR": "D:/attacker/.git",
            "GIT_OBJECT_DIRECTORY": "D:/attacker/objects",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES": "D:/attacker/alternate-objects",
            "GIT_INDEX_FILE": "D:/attacker/index",
            "GIT_EXEC_PATH": "D:/attacker/git-exec",
        })
        self.assertEqual(env["GIT_NO_LAZY_FETCH"], "1")
        self.assertEqual(env["GIT_NO_REPLACE_OBJECTS"], "1")
        self.assertEqual(env["GIT_OPTIONAL_LOCKS"], "0")
        self.assertEqual(env["GIT_TERMINAL_PROMPT"], "0")
        self.assertEqual(env["GIT_CONFIG_NOSYSTEM"], "1")
        self.assertEqual(env["GIT_CONFIG_GLOBAL"], os.devnull)
        self.assertFalse(any(key.startswith("GIT_") and key not in {
            "GIT_NO_LAZY_FETCH", "GIT_NO_REPLACE_OBJECTS", "GIT_OPTIONAL_LOCKS",
            "GIT_TERMINAL_PROMPT", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL",
        } for key in env))

    def test_verifier_ignores_hostile_git_dir_and_alternate_object_environment(self):
        blob_oid = git(self.repo, "rev-parse", f"{self.commit}:samples/board-eprj3/project.eprj3").decode("ascii").strip()
        local_object = self.repo / ".git" / "objects" / blob_oid[:2] / blob_oid[2:]
        self.assertTrue(local_object.is_file(), "fixture should use a loose Git blob object")

        alternate_objects = self.work / "alternate-objects"
        alternate_object = alternate_objects / blob_oid[:2] / blob_oid[2:]
        alternate_object.parent.mkdir(parents=True)
        local_object.replace(alternate_object)

        hostile_repo = self.work / "hostile-repo"
        hostile_repo.mkdir()
        git(hostile_repo, "init", "--quiet")
        git(hostile_repo, "config", "user.name", "Fixture")
        git(hostile_repo, "config", "user.email", "fixture@example.invalid")
        (hostile_repo / "unrelated.txt").write_bytes(b"not the requested candidate\n")
        git(hostile_repo, "add", "unrelated.txt")
        git(hostile_repo, "commit", "--quiet", "-m", "hostile repository")

        poisoned_environment = {
            "GIT_DIR": str(hostile_repo / ".git"),
            "GIT_ALTERNATE_OBJECT_DIRECTORIES": str(alternate_objects),
        }
        with patch.dict(os.environ, poisoned_environment):
            with self.assertRaisesRegex(VerificationError, "missing or unreadable"):
                self.verify()

    def test_replace_refs_cannot_change_the_tree_bound_to_the_requested_commit(self):
        original = self.commit
        expected_tree = git(self.repo, "rev-parse", f"{original}^{{tree}}").decode("ascii").strip()
        design = self.project / "sources" / "design.json"
        design.write_bytes(b'{"sheet":2}\n')
        git(self.repo, "add", "samples/board-eprj3/sources/design.json")
        git(self.repo, "commit", "--quiet", "-m", "replacement content")
        replacement = git(self.repo, "rev-parse", "HEAD").decode("ascii").strip()
        git(self.repo, "replace", original, replacement)

        report = self.verify(commit=original)

        self.assertEqual(report["verification_status"], "verified")
        self.assertEqual(report["source"]["commit"], original)
        self.assertEqual(report["source"]["root_tree"], expected_tree)

    def test_partial_clone_missing_blob_is_blocked_without_remote_request_or_object_write(self):
        remote = self.work / "remote.git"
        clone_env = _git_environment()
        result = subprocess.run(["git", "clone", "--bare", str(self.repo), str(remote)],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False, env=clone_env)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        git(remote, "config", "uploadpack.allowFilter", "true")

        partial = self.work / "partial"
        result = subprocess.run(["git", "-c", "protocol.file.allow=always", "clone", "--filter=blob:none",
                                 "--no-checkout", remote.as_uri(), str(partial)],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False, env=clone_env)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        tree = git(self.repo, "ls-tree", "-r", "--full-tree", self.commit, "samples/board-eprj3")
        blob_oid = tree.splitlines()[0].split()[2].decode("ascii")
        missing = subprocess.run(["git", "-C", str(partial), "cat-file", "-e", blob_oid],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False,
                                 env={**clone_env, "GIT_NO_LAZY_FETCH": "1"})
        self.assertNotEqual(missing.returncode, 0, "fixture blob must be absent before verification")

        class RequestRecorder(BaseHTTPRequestHandler):
            def do_GET(self):
                self.server.requests_seen.append(("GET", self.path))
                self.send_response(403)
                self.end_headers()

            def do_POST(self):
                self.server.requests_seen.append(("POST", self.path))
                self.send_response(403)
                self.end_headers()

            def log_message(self, format, *args):
                return

        server = HTTPServer(("127.0.0.1", 0), RequestRecorder)
        server.requests_seen = []
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            git(partial, "remote", "set-url", "origin", f"http://127.0.0.1:{server.server_port}/promisor.git")
            partial_commit = git(partial, "rev-parse", "HEAD").decode("ascii").strip()
            with self.assertRaisesRegex(VerificationError, "missing or unreadable"):
                verify_git_snapshot(partial, partial_commit, self.snapshot, "samples/board-eprj3")
            self.assertEqual(server.requests_seen, [], "verification must not contact the configured promisor remote")
            still_missing = subprocess.run(["git", "-C", str(partial), "cat-file", "-e", blob_oid],
                                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False,
                                           env={**clone_env, "GIT_NO_LAZY_FETCH": "1"})
            self.assertNotEqual(still_missing.returncode, 0, "verification must not write the missing blob")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

    def test_symlink_git_entry_is_rejected_even_if_snapshot_has_a_regular_file(self):
        blob = git(self.repo, "hash-object", "-w", "--stdin", input_bytes=b"target.txt").decode("ascii").strip()
        git(self.repo, "update-index", "--add", "--cacheinfo", f"120000,{blob},samples/board-eprj3/link")
        git(self.repo, "commit", "--quiet", "-m", "symlink mode")
        with self.assertRaisesRegex(VerificationError, "unsupported Git entry kind"):
            self.verify(commit=git(self.repo, "rev-parse", "HEAD").decode("ascii").strip())

    def test_submodule_gitlink_is_rejected(self):
        gitlink = self.commit
        git(self.repo, "update-index", "--add", "--cacheinfo", f"160000,{gitlink},samples/board-eprj3/vendor")
        git(self.repo, "commit", "--quiet", "-m", "gitlink mode")
        with self.assertRaisesRegex(VerificationError, "unsupported Git entry kind"):
            self.verify(commit=git(self.repo, "rev-parse", "HEAD").decode("ascii").strip())

    def test_unsafe_paths_and_case_unicode_collisions_are_rejected(self):
        for path in ("../escape", "/absolute", "a\\b", "C:/drive", "NUL.txt", "trailing. "):
            with self.subTest(path=path), self.assertRaises(VerificationError):
                _validate_path(path)
        with self.assertRaisesRegex(VerificationError, "ambiguous"):
            _normalize_subdirectory("safe/../escape")
        seen = {}
        collisions = []
        _register_path("café.txt", "café.txt", seen, collisions)
        _register_path("cafe\u0301.txt", "cafe\u0301.txt", seen, collisions)
        self.assertEqual(collisions, [{"first": "café.txt", "second": "cafe\u0301.txt"}])

    def test_snapshot_link_or_reparse_entry_is_rejected(self):
        link = self.snapshot / "linked"
        try:
            link.symlink_to(self.snapshot / "project.eprj3")
        except (OSError, NotImplementedError):
            self.skipTest("creating a symlink is unavailable for this test account")
        with self.assertRaisesRegex(VerificationError, "link or reparse"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
