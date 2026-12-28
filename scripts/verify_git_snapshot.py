"""Verify a complete local snapshot against one immutable Git commit tree.

This establishes byte identity with a candidate public Git revision only. It does
not authenticate an upstream community listing or bind an EDA/ENET observation.
The verifier is read-only and never fetches, checks out, or writes Git objects.
"""
from __future__ import annotations

import argparse
from collections.abc import Mapping
from contextlib import contextmanager, nullcontext, suppress
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from threading import Event, Thread
from time import monotonic
import unicodedata

SCHEMA_VERSION = 1
CHUNK_SIZE = 1024 * 1024
GIT_TIMEOUT_SECONDS = 120
GIT_OBJECT_ID_RE = re.compile(r"^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$")
_CANONICAL_GIT_OID_RE = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_BATCH_BLOB_HEADER_RE = re.compile(rb"([0-9a-f]{40}|[0-9a-f]{64}) blob (0|[1-9][0-9]{0,19})\n")
_BATCH_HEADER_LIMIT = len(b"f" * 64 + b" blob " + b"9" * 20 + b"\n")
_RESERVED_WINDOWS_NAMES = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


class VerificationError(ValueError):
    """Input or source tree cannot be safely and completely verified."""


def _run_git(repo: Path, args: list[str], *, check: bool = True) -> bytes:
    command = ["git", "-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "-C", str(repo), *args]
    env = _git_environment()
    try:
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                check=False, timeout=GIT_TIMEOUT_SECONDS, env=env)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise VerificationError(f"git command unavailable or timed out: {type(exc).__name__}") from exc
    if check and result.returncode != 0:
        # Avoid embedding arbitrary repository-controlled diagnostics in the report.
        raise VerificationError(f"git command failed with exit code {result.returncode}")
    if not check and result.returncode != 0:
        return b""
    return result.stdout


def _git_environment(base_environment: Mapping[str, str] | None = None) -> dict[str, str]:
    """Return a constrained Git environment for offline, object-exact reads."""
    env = dict(os.environ if base_environment is None else base_environment)
    # Git honors repository/object redirection variables before interpreting -C.
    # Remove every inherited GIT_* variable, then set only the controls below.
    for key in tuple(env):
        if key.startswith("GIT_"):
            env.pop(key, None)
    env.update({
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_NO_LAZY_FETCH": "1",
        "GIT_NO_REPLACE_OBJECTS": "1",
    })
    env["GIT_CONFIG_GLOBAL"] = os.devnull
    return env


def _on_project_drive(path: Path) -> bool:
    if os.name != "nt":
        return True
    return path.drive.upper() == "D:"


def _resolve_input_path(value: str | os.PathLike[str], label: str, *, must_exist: bool = True) -> Path:
    path = Path(value).expanduser()
    try:
        resolved = path.resolve(strict=must_exist)
    except OSError as exc:
        raise VerificationError(f"{label} cannot be resolved") from exc
    if not _on_project_drive(resolved):
        raise VerificationError(f"{label} must be on D: under the project workspace policy")
    return resolved


def _normalize_subdirectory(value: str | None) -> str:
    if value is None or value == "" or value == ".":
        return ""
    if "\\" in value or value.startswith("/") or re.match(r"^[A-Za-z]:", value):
        raise VerificationError("project subdirectory must be a relative Git path")
    parts = value.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise VerificationError("project subdirectory contains an ambiguous path component")
    _validate_path(value)
    return value


def _validate_path(value: str) -> None:
    if not value or value.startswith("/") or "\\" in value or "\x00" in value:
        raise VerificationError("path is empty, absolute, or uses an ambiguous separator")
    for part in value.split("/"):
        if part in ("", ".", "..") or part.endswith((".", " ")) or ":" in part:
            raise VerificationError("path contains a traversal or Windows-ambiguous component")
        stem = part.split(".", 1)[0].upper()
        if stem in _RESERVED_WINDOWS_NAMES:
            raise VerificationError("path contains a reserved Windows device name")


def _collision_key(path: str) -> str:
    return unicodedata.normalize("NFC", path).casefold()


def _register_path(path: str, display: str, seen: dict[str, str], collisions: list[dict[str, str]]) -> None:
    _validate_path(path)
    key = _collision_key(path)
    previous = seen.get(key)
    if previous is not None:
        collisions.append({"first": previous, "second": path})
    else:
        seen[key] = path


def _validate_git_oid(oid: str, expected_length: int) -> str:
    if len(oid) != expected_length or not _CANONICAL_GIT_OID_RE.fullmatch(oid):
        raise VerificationError("Git returned a malformed object ID")
    return oid


def _git_oid(repo: Path, revision: str) -> tuple[str, str, str]:
    if not GIT_OBJECT_ID_RE.fullmatch(revision):
        raise VerificationError("revision must be a full 40- or 64-character Git commit object ID")
    object_format = _run_git(repo, ["rev-parse", "--show-object-format"]).decode("ascii", "strict").strip()
    expected_length = {"sha1": 40, "sha256": 64}.get(object_format)
    if expected_length is None or len(revision) != expected_length:
        raise VerificationError("commit object ID length does not match repository object format")
    commit = _run_git(repo, ["rev-parse", "--verify", "--end-of-options", f"{revision}^{{commit}}"], check=False)
    if not commit:
        raise VerificationError("requested commit is unavailable or not a commit object")
    resolved_commit = _validate_git_oid(commit.decode("ascii", "strict").removesuffix("\n"), expected_length)
    if resolved_commit != revision.lower():
        raise VerificationError("requested commit did not resolve to the exact supplied object ID")
    root_tree = _run_git(repo, ["rev-parse", "--verify", "--end-of-options", f"{resolved_commit}^{{tree}}"])
    root_oid = _validate_git_oid(root_tree.decode("ascii", "strict").removesuffix("\n"), expected_length)
    return resolved_commit, root_oid, object_format


def _scoped_tree(repo: Path, commit: str, subdirectory: str) -> str:
    if not subdirectory:
        output = _run_git(repo, ["rev-parse", "--verify", "--end-of-options", f"{commit}^{{tree}}"])
        return _validate_git_oid(output.decode("ascii", "strict").removesuffix("\n"), len(commit))
    # --end-of-options prevents the object expression from being interpreted as an option.
    output = _run_git(repo, ["rev-parse", "--verify", "--end-of-options", f"{commit}:{subdirectory}"], check=False)
    if not output:
        raise VerificationError("project subdirectory is absent from the requested commit")
    tree_oid = _validate_git_oid(output.decode("ascii", "strict").removesuffix("\n"), len(commit))
    kind = _run_git(repo, ["cat-file", "-t", tree_oid], check=False).decode("ascii", "strict").strip()
    if kind != "tree":
        raise VerificationError("project subdirectory does not identify a Git tree")
    return tree_oid


def _git_entries(repo: Path, tree_oid: str) -> list[dict[str, str]]:
    raw = _run_git(repo, ["ls-tree", "-rz", "-r", "--full-tree", tree_oid])
    if raw and not raw.endswith(b"\0"):
        raise VerificationError("Git tree listing is truncated")
    entries: list[dict[str, str]] = []
    seen: dict[str, str] = {}
    collisions: list[dict[str, str]] = []
    for record in raw.split(b"\0"):
        if not record:
            continue
        try:
            metadata, raw_path = record.split(b"\t", 1)
            mode_b, type_b, oid_b = metadata.split(b" ", 2)
            path = raw_path.decode("utf-8", "strict")
            mode, object_type, oid = mode_b.decode("ascii"), type_b.decode("ascii"), oid_b.decode("ascii")
        except (ValueError, UnicodeDecodeError) as exc:
            raise VerificationError("Git tree contains malformed or non-UTF-8 path metadata") from exc
        _register_path(path, path, seen, collisions)
        if mode not in ("100644", "100755") or object_type != "blob":
            raise VerificationError(f"unsupported Git entry kind at {path!r}: mode={mode}, type={object_type}")
        entries.append({"path": path, "oid": _validate_git_oid(oid, len(tree_oid))})
    if collisions:
        raise VerificationError("Git tree has case or Unicode normalization path collisions")
    return sorted(entries, key=lambda item: item["path"])


def _is_reparse(st: os.stat_result) -> bool:
    flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
    attrs = getattr(st, "st_file_attributes", 0)
    return bool(attrs & flag)


def _snapshot_entries(root: Path) -> tuple[dict[str, Path], list[dict[str, str]]]:
    result: dict[str, Path] = {}
    seen: dict[str, str] = {}
    collisions: list[dict[str, str]] = []
    stack = [(root, "")]
    while stack:
        directory, prefix = stack.pop()
        try:
            children = sorted(os.scandir(directory), key=lambda entry: entry.name, reverse=True)
        except OSError as exc:
            raise VerificationError("snapshot directory could not be completely enumerated") from exc
        for child in children:
            relative = f"{prefix}/{child.name}" if prefix else child.name
            try:
                path = relative.replace(os.sep, "/")
                _register_path(path, path, seen, collisions)
                info = child.stat(follow_symlinks=False)
            except (OSError, UnicodeEncodeError) as exc:
                raise VerificationError("snapshot contains an unreadable or ambiguous path") from exc
            if _is_reparse(info) or stat.S_ISLNK(info.st_mode):
                raise VerificationError(f"snapshot contains a link or reparse point at {relative!r}")
            if stat.S_ISDIR(info.st_mode):
                stack.append((Path(child.path), relative))
            elif stat.S_ISREG(info.st_mode):
                result[path] = Path(child.path)
            else:
                raise VerificationError(f"snapshot contains a non-regular entry at {relative!r}")
    if collisions:
        raise VerificationError("snapshot has case or Unicode normalization path collisions")
    return result, collisions


@contextmanager
def _git_blob_batch(repo: Path, object_format: str):
    command = ["git", "-c", "core.fsmonitor=false", "-C", str(repo), "cat-file", "--batch"]
    try:
        process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL, env=_git_environment())
    except OSError as exc:
        raise VerificationError("git blob reader could not start") from exc
    assert process.stdin is not None and process.stdout is not None
    finished = Event()
    timed_out = False
    deadline = monotonic() + GIT_TIMEOUT_SECONDS

    def read(oid: str, snapshot_path: Path | None) -> tuple[int, str, int, str, bool]:
        nonlocal deadline
        deadline = monotonic() + GIT_TIMEOUT_SECONDS
        return _read_blob(process, oid, object_format, snapshot_path)

    def kill_if_timed_out() -> None:
        nonlocal timed_out
        while not finished.wait(max(0, deadline - monotonic())):
            if monotonic() >= deadline:
                if process.poll() is None:
                    timed_out = True
                    process.kill()
                return

    # A wait() timeout alone cannot interrupt a blocked pipe read on Windows.
    # Reuse one watchdog and renew the deadline for each blob in a large tree.
    watchdog = Thread(target=kill_if_timed_out, daemon=True)
    try:
        watchdog.start()
        yield read
        deadline = monotonic() + GIT_TIMEOUT_SECONDS
        process.stdin.close()
        if process.stdout.read(1) or process.wait() != 0:
            raise VerificationError("Git blob object is missing or unreadable")
    except OSError as exc:
        raise VerificationError("Git blob object is missing or unreadable") from exc
    finally:
        finished.set()
        if watchdog.ident is not None:
            watchdog.join()
        if process.poll() is None:
            process.kill()
        with suppress(OSError):
            process.stdin.close()
        process.stdout.close()
        process.wait()
        if timed_out:
            raise VerificationError("Git blob reading timed out")


def _read_blob(process: subprocess.Popen[bytes], oid: str, object_format: str,
               snapshot_path: Path | None) -> tuple[int, str, int, str, bool]:
    assert process.stdin is not None and process.stdout is not None
    oid_bytes = oid.encode("ascii")
    process.stdin.write(oid_bytes + b"\n")
    process.stdin.flush()
    # Protocol headers are bounded by the full OID and Git's 64-bit size field.
    header = _BATCH_BLOB_HEADER_RE.fullmatch(process.stdout.readline(_BATCH_HEADER_LIMIT))
    if header is None or header[1] != oid_bytes:
        raise VerificationError("Git blob object is missing or unreadable")
    size = int(header[2])
    if size >= 1 << 64:
        raise VerificationError("Git blob object is missing or unreadable")
    remaining = size
    object_hash = hashlib.new(object_format, b"blob " + header[2] + b"\0")
    source_hash = hashlib.sha256()
    local_hash = hashlib.sha256()
    local_size = 0
    equal = True
    try:
        before = _snapshot_file_state(snapshot_path) if snapshot_path is not None else None
        with (snapshot_path.open("rb") if snapshot_path is not None else nullcontext()) as local:
            while remaining or local is not None:
                chunk_size = min(CHUNK_SIZE, remaining)
                source = process.stdout.read(chunk_size)
                if len(source) != chunk_size:
                    raise VerificationError("Git blob object is missing or unreadable")
                remaining -= chunk_size
                source_hash.update(source)
                object_hash.update(source)
                if local is not None:
                    copied = local.read(CHUNK_SIZE)
                    if not source and not copied:
                        break
                    local_hash.update(copied)
                    local_size += len(copied)
                    if source != copied:
                        equal = False
        if snapshot_path is not None and before != _snapshot_file_state(snapshot_path):
            raise VerificationError("snapshot file changed during verification")
    except OSError as exc:
        raise VerificationError("snapshot file could not be read completely") from exc
    if process.stdout.read(1) != b"\n" or object_hash.hexdigest() != oid:
        raise VerificationError("Git blob object is missing or unreadable")
    return size, source_hash.hexdigest(), local_size, local_hash.hexdigest(), equal


def _snapshot_file_state(path: Path) -> tuple[int, int, int]:
    info = path.stat(follow_symlinks=False)
    return info.st_size, info.st_mtime_ns, info.st_ino


def _inventory_digest(rows: list[dict[str, object]]) -> str:
    encoded = json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def verify_git_snapshot(repository: str | os.PathLike[str], commit: str,
                        snapshot_directory: str | os.PathLike[str],
                        project_subdirectory: str | None = None) -> dict[str, object]:
    """Compare the complete snapshot bytes with a path inside an existing Git commit.

    The returned boolean means byte equality with this candidate Git tree only.
    It is deliberately not a source-authenticity, ENET, EDA, or write-approval proof.
    """
    repo = _resolve_input_path(repository, "repository")
    snapshot = _resolve_input_path(snapshot_directory, "snapshot")
    if not repo.is_dir() or not snapshot.is_dir():
        raise VerificationError("repository and snapshot must be existing directories")
    subdir = _normalize_subdirectory(project_subdirectory)
    resolved_commit, root_tree, object_format = _git_oid(repo, commit)
    selected_tree = _scoped_tree(repo, resolved_commit, subdir) if subdir else root_tree
    git_entries = _git_entries(repo, selected_tree)
    if not git_entries:
        raise VerificationError("selected Git tree contains no regular files")
    snapshot_files, _ = _snapshot_entries(snapshot)
    git_paths = {row["path"] for row in git_entries}
    snapshot_paths = set(snapshot_files)
    missing = sorted(git_paths - snapshot_paths)
    extra = sorted(snapshot_paths - git_paths)
    mismatched: list[str] = []
    git_rows: list[dict[str, object]] = []
    snapshot_rows: list[dict[str, object]] = []
    with _git_blob_batch(repo, object_format) as read_blob:
        for entry in git_entries:
            path = entry["path"]
            snapshot_path = snapshot_files.get(path)
            source_size, source_sha, local_size, local_sha, equal = read_blob(entry["oid"], snapshot_path)
            git_rows.append({"path": path, "size": source_size, "sha256": source_sha})
            if snapshot_path is not None:
                snapshot_rows.append({"path": path, "size": local_size, "sha256": local_sha})
                if not equal or source_size != local_size or source_sha != local_sha:
                    mismatched.append(path)
    for path in extra:
        file_path = snapshot_files[path]
        before = _snapshot_file_state(file_path)
        digest = hashlib.sha256()
        size = 0
        with file_path.open("rb") as stream:
            while chunk := stream.read(CHUNK_SIZE):
                digest.update(chunk)
                size += len(chunk)
        if before != _snapshot_file_state(file_path):
            raise VerificationError("snapshot file changed during verification")
        snapshot_rows.append({"path": path, "size": size, "sha256": digest.hexdigest()})
    status = "verified" if not (missing or extra or mismatched) else "mismatch"
    return {
        "schema_version": SCHEMA_VERSION,
        "kind": "git-snapshot-candidate-verification",
        "verification_status": status,
        "claims": {
            "candidate_git_revision_verified": status == "verified",
            "oshwhub_source_identity": "unknown",
            "enet_same_revision": "unknown",
            "authorization_to_write_or_advance": False,
        },
        "source": {
            "commit": resolved_commit,
            "root_tree": root_tree,
            "selected_tree": selected_tree,
            "object_format": object_format,
            "project_subdirectory": subdir,
        },
        "comparison": {
            "git_file_count": len(git_entries),
            "snapshot_file_count": len(snapshot_files),
            "compared_file_count": len(git_paths & snapshot_paths),
            "missing_from_snapshot": missing,
            "extra_in_snapshot": extra,
            "mismatched_files": sorted(mismatched),
            "git_inventory_sha256": _inventory_digest(sorted(git_rows, key=lambda row: str(row["path"]))),
            "snapshot_inventory_sha256": _inventory_digest(sorted(snapshot_rows, key=lambda row: str(row["path"]))),
        },
        "limits": [
            "Verifies byte equality with the specified candidate Git tree only.",
            "Does not authenticate an OSHWHub listing or establish its relationship to this Git revision.",
            "Does not bind an EDA host session, project/page identity, or ENET export to the revision.",
            "Does not prove design coverage, pin/net correctness, DRC, or authorize EDA writes or stage advancement.",
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", required=True, help="Existing local Git repository; no fetch is performed")
    parser.add_argument("--commit", required=True, help="Full commit object ID, not a branch or tag")
    parser.add_argument("--snapshot", required=True, help="Complete snapshot directory to compare")
    parser.add_argument("--subdirectory", default=None, help="Optional project path inside the commit")
    args = parser.parse_args(argv)
    try:
        report = verify_git_snapshot(args.repository, args.commit, args.snapshot, args.subdirectory)
    except (VerificationError, UnicodeError) as exc:
        report = {
            "schema_version": SCHEMA_VERSION,
            "kind": "git-snapshot-candidate-verification",
            "verification_status": "blocked",
            "claims": {
                "candidate_git_revision_verified": False,
                "oshwhub_source_identity": "unknown",
                "enet_same_revision": "unknown",
                "authorization_to_write_or_advance": False,
            },
            "error": str(exc),
        }
        print(json.dumps(report, ensure_ascii=False, sort_keys=True))
        return 2
    print(json.dumps(report, ensure_ascii=False, sort_keys=True))
    return 0 if report["verification_status"] == "verified" else 2


if __name__ == "__main__":
    raise SystemExit(main())
