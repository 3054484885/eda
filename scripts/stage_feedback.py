"""Validate versioned stage feedback. Report text is data, never executable code.

This gate checks completeness and referenced files, not truth, engineering
acceptance, independent review or remote publication. Those need real evidence.
"""
from __future__ import annotations

import argparse
from datetime import date
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import subprocess
import sys


FIELDS = {
    "schema_version", "phase_id", "title", "date", "status", "scope",
    "work_completed", "problems", "solutions", "next_goals", "validation",
    "remaining_limits", "research_basis", "architecture_refs", "evidence_refs",
}
TEXT_FIELDS = ("phase_id", "title", "date", "status", "scope")
LIST_FIELDS = (
    "work_completed", "problems", "solutions", "next_goals", "validation",
    "remaining_limits", "research_basis", "architecture_refs", "evidence_refs",
)
HEADINGS = (
    ("work_completed", "已完成工作"), ("problems", "遇到的问题"),
    ("solutions", "解决方式与结果"), ("validation", "验证记录"),
    ("remaining_limits", "未覆盖范围与限制"),
    ("research_basis", "论文依据及方法边界"),
    ("architecture_refs", "架构关联"), ("evidence_refs", "证据入口"),
    ("next_goals", "下一目标"),
)
PROTECTED_PREFIXES = (
    "scripts/", "src/", "core/", "contracts/", "tests/",
    ".agents/roles/", ".github/", "adapters/", "apps/", "packages/",
    "services/", "include/", "cmake/",
)
PROTECTED_FILES = {
    "AGENTS.md", ".agents/team.json", "CMakeLists.txt", "CMakePresets.json",
    "package.json", "package-lock.json", "tsconfig.json",
}
PENDING = re.compile(
    r"^(?:未执行|尚未执行|待验证|待执行|未验证|not[- ]run|pending|planned|not executed)(?:$|[\s:：，,。;；])",
    re.IGNORECASE,
)


class FeedbackError(ValueError):
    """An invalid or incomplete stage feedback artifact."""


def checked_reference(root: Path, value: str, *, allow_local_only: bool = False) -> Path:
    """Resolve repository files, or explicit local-only runtime evidence pointers."""
    if "\\" in value or "\x00" in value:
        raise FeedbackError(f"reference must use relative POSIX syntax: {value!r}")
    if any(character in value for character in "\r\n`"):
        raise FeedbackError(f"reference contains Markdown control characters: {value!r}")
    posix, windows = PurePosixPath(value), PureWindowsPath(value)
    if posix.is_absolute() or windows.drive or ".." in posix.parts:
        raise FeedbackError(f"absolute/traversal reference: {value!r}")
    resolved = (root / value).resolve()
    if not resolved.is_relative_to(root.resolve()):
        raise FeedbackError(f"missing or out-of-repository file: {value!r}")
    if allow_local_only and value.startswith(".runtime/"):
        if resolved.exists() and not resolved.is_file():
            raise FeedbackError(f"local-only evidence reference is not a file: {value!r}")
        return resolved
    if not resolved.is_file():
        raise FeedbackError(f"missing or out-of-repository file: {value!r}")
    return resolved


def validate_report(report: object, root: Path) -> dict:
    if not isinstance(report, dict):
        raise FeedbackError("report must be a JSON object")
    if set(report) != FIELDS:
        raise FeedbackError(
            f"report keys: missing={sorted(FIELDS-set(report))}, "
            f"unexpected={sorted(set(report)-FIELDS)}"
        )
    if type(report["schema_version"]) is not int or report["schema_version"] != 1:
        raise FeedbackError("schema_version must be integer 1")
    for field in TEXT_FIELDS:
        if not isinstance(report[field], str) or not report[field].strip():
            raise FeedbackError(f"{field} must be a nonempty string")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", report["phase_id"]):
        raise FeedbackError("phase_id must be an ASCII stage identifier")
    try:
        parsed = date.fromisoformat(report["date"])
    except ValueError as exc:
        raise FeedbackError("date must be a real YYYY-MM-DD date") from exc
    if parsed.isoformat() != report["date"]:
        raise FeedbackError("date must use YYYY-MM-DD")
    if report["status"] not in {"in_progress", "completed", "blocked"}:
        raise FeedbackError("unsupported status")
    for field in LIST_FIELDS:
        values = report[field]
        if not isinstance(values, list) or not values or any(
            not isinstance(item, str) or not item.strip() for item in values
        ):
            raise FeedbackError(f"{field} must be a nonempty array of nonempty strings")
    for field in ("architecture_refs", "evidence_refs"):
        for reference in report[field]:
            checked_reference(root, reference, allow_local_only=(field == "evidence_refs"))
    if report["status"] == "completed" and all(
        PENDING.match(item.strip()) for item in report["validation"]
    ):
        raise FeedbackError("completed stage has only explicitly pending validation")
    return report


def render_report(report: dict) -> str:
    """Deterministic human view; source of authority remains the adjacent JSON."""
    lines = [
        f"# {report['phase_id']}：{report['title']}", "",
        "<!-- Generated by scripts/stage_feedback.py; edit adjacent JSON and render. -->",
        "", f"日期：{report['date']}。状态：`{report['status']}`。", "",
        f"阶段范围：{report['scope']}", "",
    ]
    for field, heading in HEADINGS:
        lines.extend((f"## {heading}", ""))
        for value in report[field]:
            if field in {"architecture_refs", "evidence_refs"}:
                # Private runtime evidence stays a plain-text pointer, never a broken public link.
                if field == "evidence_refs" and value.startswith(".runtime/"):
                    lines.append(f"- 本地私有证据（未随仓库发布）：`{value}`")
                else:
                    label = value.replace("[", "\\[").replace("]", "\\]")
                    lines.append(f"- [{label}](../../{value})")
            else:
                lines.append("- " + value.replace("\r\n", "\n").replace("\n", "\n  "))
        lines.append("")
    return "\n".join(lines)


def load_report(path: Path, root: Path) -> dict:
    try:
        report = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise FeedbackError(f"cannot read {path.name}: {exc}") from exc
    return validate_report(report, root)


def _git_environment() -> dict[str, str]:
    """Ignore inherited Git redirection and configuration for repository checks."""
    env = dict(os.environ)
    for key in tuple(env):
        if key.startswith("GIT_"):
            env.pop(key, None)
    env.update({
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_NO_REPLACE_OBJECTS": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
    })
    return env

def changed_paths(root: Path, base: str) -> set[str]:
    if not re.fullmatch(r"[0-9a-fA-F]{40}|[0-9a-fA-F]{64}", base):
        raise FeedbackError("base must be a full commit SHA")
    try:
        result = subprocess.run(
            ["git", "diff", "--name-only", "-z", base, "HEAD", "--"],
            cwd=root, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=_git_environment(),
        )
    except (OSError, subprocess.CalledProcessError) as exc:
        raise FeedbackError(f"cannot compare Git base: {exc}") from exc
    return set(filter(None, result.stdout.decode("utf-8").split("\0")))


def validate_change_feedback(changed: set[str], current_reports: set[str]) -> None:
    protected = any(
        path in PROTECTED_FILES or path.startswith(PROTECTED_PREFIXES)
        for path in changed
    )
    if protected and not changed.intersection(current_reports):
        raise FeedbackError("code/contract/team/workflow changes require changed stage JSON feedback")


def check_repository(root: Path, base: str | None = None) -> int:
    paths = sorted((root / "docs" / "progress").glob("*.json"))
    if not paths:
        raise FeedbackError("no stage reports in docs/progress")
    stages: set[tuple[str, str]] = set()
    for path in paths:
        report = load_report(path, root)
        identity = (report["date"], report["phase_id"])
        if identity in stages:
            raise FeedbackError(f"duplicate stage/date: {identity}")
        stages.add(identity)
        markdown = path.with_suffix(".md")
        if not markdown.is_file() or markdown.read_text(encoding="utf-8") != render_report(report):
            raise FeedbackError(f"missing or stale Markdown for {path.name}; run render")
    if base:
        validate_change_feedback(
            changed_paths(root, base),
            {path.relative_to(root).as_posix() for path in paths},
        )
    return len(paths)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    check = subparsers.add_parser("check", help="check all stage reports and optional Git diff")
    check.add_argument("--base", help="full Git base commit SHA")
    render = subparsers.add_parser("render", help="render one validated stage JSON to adjacent Markdown")
    render.add_argument("report", type=Path)
    args = parser.parse_args(argv)
    root = Path(__file__).resolve().parent.parent
    try:
        if args.command == "check":
            count = check_repository(root, args.base)
            print(f"Stage feedback check passed: {count} report(s). This is a structural gate, not proof of claims.")
        else:
            path = args.report.resolve()
            expected = root / "docs" / "progress"
            if path.parent != expected or path.suffix != ".json":
                raise FeedbackError("render accepts only direct docs/progress/*.json files")
            report = load_report(path, root)
            path.with_suffix(".md").write_text(render_report(report), encoding="utf-8", newline="\n")
            print(f"Rendered {path.relative_to(root).as_posix()}")
        return 0
    except (FeedbackError, OSError, UnicodeError) as exc:
        print(f"Stage feedback check failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
