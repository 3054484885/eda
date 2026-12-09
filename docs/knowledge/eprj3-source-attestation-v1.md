# EPRJ3 开源工程来源声明 v1

日期：2026-12-09。EDA-R23 为完整 EPRJ3 文件夹快照增加可选来源声明。权威合同为 [JSON Schema](../../knowledge/schemas/eprj3-source-attestation-v1.schema.json)，快照入口仍由 `scripts/evidence_base.py snapshot-project` 提供。

## 目的与边界

来源声明将公开仓库 URL、精确 Git 提交、仓库内工程相对路径、唯一 `.eprj3` manifest 路径及 SHA-256、许可证声明和许可证证据文件绑定到完整工程 ZIP。原工程只读；不会只复制 manifest，也不会改写工程内文件。

`source_assessment` 与许可证 `review_state` 固定为 `candidate-unreviewed` / `unreviewed`。工具只核对当前 HEAD、配置远端、工程范围内 Git 状态、完整文件均由该提交跟踪，以及 manifest/许可证证据的字节哈希。它不解释 SPDX 表达式、不裁定许可证适用性，也不证明原理图、PCB、DRC 或电气性能正确。许可证没有明确声明时使用 `unknown`，不能从仓库平台或文件名推断。

## 输入示例

将 `commit`、路径和哈希替换为实际工程数据。以下为结构示例，不代表真实来源：

```json
{
  "schema_version": 1,
  "kind": "eprj3-source-attestation",
  "repository_url": "https://github.com/example/power-board",
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "project_path": "projects/power-board",
  "manifest_path": "PowerBoard.eprj3",
  "manifest_sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "license_declaration": {
    "status": "declared",
    "expression": "MIT",
    "evidence_path": "LICENSE",
    "evidence_sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "review_state": "unreviewed"
  },
  "source_assessment": "candidate-unreviewed"
}
```

没有许可证声明时，`license_declaration` 必须将 `status` 设为 `unknown`，并将表达式、证据路径与证据哈希设为 `null`。不能填猜测值。

## 创建与归档

在完整仓库检出和项目目录都位于 D 盘时，生成声明 JSON，再执行：

```powershell
. ./scripts/project-env.ps1
python scripts/evidence_base.py --root D:/eda-data/knowledge snapshot-project D:/eda-projects/power-board --uri project://community/power-board --attestation D:/eda-projects/power-board-source.json
```

若当前检出 commit 与声明不一致、项目路径不符、工程有 Git 改动、声明 URL 未匹配仓库远端、文件未全部跟踪、manifest 哈希不符或许可证证据路径/哈希不符，命令会拒绝快照。临时 ZIP 位于知识根下的 `.runtime/tmp`；完整项目文件、来源声明和逐文件清单被打包成一个不可变对象，记录通过 SHA-256 引用。

不传 `--attestation` 仍可执行原有完整字节快照；这种记录的来源历史不会因此升级。快照及哈希只证明归档字节和来源检查结果，不证明电路连接、模块功能、布局、规则、仿真或可制造性。

## 验证要求

合成仓库回归覆盖干净已跟踪正例、相同输入幂等、脏工作树、commit 不匹配、路径穿越、manifest/许可证哈希、被 Git 忽略的额外文件与未知许可证状态。首个真实开源四层电源工程还需人工核对仓库许可和工程树，再做 E06 的 pin-net/pin-pad、模块边界与物理依赖审查；这一合同不代替真实工程验收。
