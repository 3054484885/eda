from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location(
    "stage_feedback", Path(__file__).resolve().parents[1] / "scripts" / "stage_feedback.py"
)
feedback = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(feedback)


class StageFeedbackTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "docs" / "progress").mkdir(parents=True)
        (self.root / "docs" / "architecture.md").write_text("architecture", encoding="utf-8")
        (self.root / "evidence.txt").write_text("actual test evidence", encoding="utf-8")
        self.report = {
            "schema_version": 1, "phase_id": "RD00", "title": "阶段报告",
            "date": "2026-12-08", "status": "completed", "scope": "反馈门禁",
            "work_completed": ["实现字段校验"], "problems": ["缺失反馈"],
            "solutions": ["显式报告及失败测试"], "next_goals": ["接入真实研发"],
            "validation": ["已执行缺字段及路径越界反例"],
            "remaining_limits": ["不能自动证明报告叙述为真"],
            "research_basis": ["非算法阶段；论文方法效果另测"],
            "architecture_refs": ["docs/architecture.md"], "evidence_refs": ["evidence.txt"],
        }

    def write_report(self, report=None):
        report = self.report if report is None else report
        path = self.root / "docs" / "progress" / "2026-12-08-RD00.json"
        path.write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
        path.with_suffix(".md").write_text(feedback.render_report(report), encoding="utf-8")
        return path

    def git(self, *args):
        return subprocess.run(
            ["git", *args], cwd=self.root, check=True, text=True,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=feedback._git_environment(),
        ).stdout.strip()

    def test_four_user_feedback_fields_cannot_be_omitted(self):
        for field in ("work_completed", "problems", "solutions", "next_goals"):
            with self.subTest(field=field):
                bad = deepcopy(self.report)
                del bad[field]
                with self.assertRaises(feedback.FeedbackError):
                    feedback.validate_report(bad, self.root)

    def test_empty_or_whitespace_feedback_is_rejected(self):
        for value in ([], [" "], "not-an-array"):
            bad = deepcopy(self.report)
            bad["problems"] = value
            with self.assertRaises(feedback.FeedbackError):
                feedback.validate_report(bad, self.root)

    def test_absolute_traversal_and_directory_references_rejected(self):
        for path in ("../evidence.txt", "D:/evidence.txt", "/evidence.txt", "docs", "docs\\architecture.md"):
            with self.subTest(path=path):
                bad = deepcopy(self.report)
                bad["evidence_refs"] = [path]
                with self.assertRaises(feedback.FeedbackError):
                    feedback.validate_report(bad, self.root)

    def test_missing_evidence_is_rejected(self):
        bad = deepcopy(self.report)
        bad["evidence_refs"] = ["not-present.txt"]
        with self.assertRaises(feedback.FeedbackError):
            feedback.validate_report(bad, self.root)

    def test_runtime_evidence_reference_is_explicitly_local_only(self):
        bad = deepcopy(self.report)
        bad["evidence_refs"] = [".runtime/private-observation.json"]
        feedback.validate_report(bad, self.root)
        rendered = feedback.render_report(bad)
        self.assertIn("本地私有证据（未随仓库发布）", rendered)
        self.assertNotIn("../../.runtime/private-observation.json", rendered)

    def test_runtime_reference_rejects_markdown_injection_characters(self):
        for reference in (
            ".runtime/private`\n- [fake](https://example.invalid).json",
            ".runtime/private\r\n- injected heading",
        ):
            with self.subTest(reference=reference):
                bad = deepcopy(self.report)
                bad["evidence_refs"] = [reference]
                with self.assertRaises(feedback.FeedbackError):
                    feedback.validate_report(bad, self.root)

    def test_runtime_reference_rejects_resolved_path_outside_repository(self):
        runtime_path = self.root / ".runtime" / "escape.json"
        outside = self.root.parent / "outside-evidence.json"
        original_resolve = Path.resolve

        def resolve_with_external_target(path, *args, **kwargs):
            if path == runtime_path:
                return outside
            return original_resolve(path, *args, **kwargs)

        bad = deepcopy(self.report)
        bad["evidence_refs"] = [".runtime/escape.json"]
        with patch.object(Path, "resolve", resolve_with_external_target):
            with self.assertRaises(feedback.FeedbackError):
                feedback.validate_report(bad, self.root)

    def test_runtime_reference_is_not_allowed_as_architecture_reference(self):
        bad = deepcopy(self.report)
        bad["architecture_refs"] = [".runtime/private-observation.json"]
        with self.assertRaises(feedback.FeedbackError):
            feedback.validate_report(bad, self.root)

    def test_pending_validation_cannot_close_stage(self):
        bad = deepcopy(self.report)
        bad["validation"] = ["未执行：等待会话", "pending: tests"]
        with self.assertRaises(feedback.FeedbackError):
            feedback.validate_report(bad, self.root)
        bad["status"] = "in_progress"
        feedback.validate_report(bad, self.root)

    def test_empty_report_collection_is_rejected(self):
        with self.assertRaises(feedback.FeedbackError):
            feedback.check_repository(self.root)

    def test_missing_and_stale_generated_markdown_rejected(self):
        path = self.write_report()
        path.with_suffix(".md").unlink()
        with self.assertRaises(feedback.FeedbackError):
            feedback.check_repository(self.root)
        path.with_suffix(".md").write_text("outdated claims", encoding="utf-8")
        with self.assertRaises(feedback.FeedbackError):
            feedback.check_repository(self.root)

    def test_valid_json_and_human_view_match(self):
        self.write_report()
        self.assertEqual(feedback.check_repository(self.root), 1)

    def test_invalid_date_and_bool_schema_rejected(self):
        for key, value in (("date", "2026-02-30"), ("schema_version", True)):
            bad = deepcopy(self.report)
            bad[key] = value
            with self.assertRaises(feedback.FeedbackError):
                feedback.validate_report(bad, self.root)

    def test_actual_git_code_change_requires_report_change(self):
        self.write_report()
        self.git("init", "-q")
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "baseline")
        base = self.git("rev-parse", "HEAD")
        (self.root / "scripts").mkdir()
        (self.root / "scripts" / "new.py").write_text("# changed behavior", encoding="utf-8")
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "code without feedback")
        with self.assertRaises(feedback.FeedbackError):
            feedback.check_repository(self.root, base)
        changed = deepcopy(self.report)
        changed["work_completed"].append("检查新增行为")
        self.write_report(changed)
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "feedback added")
        self.assertEqual(feedback.check_repository(self.root, base), 1)

    def test_git_diff_ignores_hostile_inherited_repository_and_config_environment(self):
        self.write_report()
        self.git("init", "-q")
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "baseline")
        base = self.git("rev-parse", "HEAD")
        (self.root / "scripts").mkdir()
        (self.root / "scripts" / "new.py").write_text("# changed behavior", encoding="utf-8")
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "implementation without feedback")
        attacker = Path(self.temp.name) / "attacker"
        attacker.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=attacker, check=True, env=feedback._git_environment())
        hostile = {
            "GIT_DIR": str(attacker / ".git"),
            "GIT_WORK_TREE": str(attacker),
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": "core.repositoryformatversion",
            "GIT_CONFIG_VALUE_0": "invalid",
        }
        original = {key: os.environ.get(key) for key in hostile}
        try:
            os.environ.update(hostile)
            self.assertEqual(feedback.changed_paths(self.root, base), {"scripts/new.py"})
        finally:
            for key, value in original.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
    def test_invalid_git_base_is_not_passed_as_option(self):
        self.write_report()
        with self.assertRaises(feedback.FeedbackError):
            feedback.check_repository(self.root, "--output=elsewhere")

    def test_adapter_only_git_change_requires_feedback(self):
        self.assert_git_change_requires_feedback("adapters/jlceda/foo.ts", "export const ready = false;\n")

    def test_team_configuration_only_git_change_requires_feedback(self):
        self.assert_git_change_requires_feedback(".agents/team.json", '{"roles": []}\n')

    def assert_git_change_requires_feedback(self, relative_path, content):
        self.write_report()
        self.git("init", "-q")
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "baseline")
        base = self.git("rev-parse", "HEAD")
        target = self.root / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "implementation without feedback")
        with self.assertRaises(feedback.FeedbackError):
            feedback.check_repository(self.root, base)
        changed = deepcopy(self.report)
        changed["work_completed"].append(f"核对新增实现 {relative_path}")
        self.write_report(changed)
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "feedback added")
        self.assertEqual(feedback.check_repository(self.root, base), 1)


if __name__ == "__main__":
    unittest.main()
