# 模块复用前的库声明筛查 v2

2026-12-10，EDA-R113，整体研发进行中。显式选择的 ENET 模块现在可以消费 R112 的删除保留库归档。新增入口是 `scripts/module_library_screen_v2.py`，计划合同为 `module-library-screen-plan-v2.schema.json`。

原 ENET 候选及库页档案必须在同一证据库，并在同一锁定只读作用域内重建。计划明确 ENET 器件 ID 与原生实例 ID，一一覆盖整个所选子图；不按位号猜测、不自动识别功能边界。只接受 v2 计划、观察型 ENET v2 候选和库归档 v2；v1 档案不自动迁移。

比较复用已有确定性逻辑：Unique ID、位号、符号 UUID、精确引脚编号及名称，保留前导零、未知、冲突和所有导出边界网络/外部同伴。相关删除造成的库资格不足继续传到器件 `shortages`，并使其 `withheld`。整页删除另保存在 `library_page_deletions`；无关文档的删除只作为背景，不能凭它判定所选器件错误。删除字节和定位在库重放结果中保留，不把历史值恢复成活跃引脚或焊盘。

没有声明缺口的器件只标 `exact-key-number-candidate`。这不证明项目同步、物理 pin-pad 映射、外围完整性、工况适用性或电气正确。结果始终保持 `candidate-unverified` 与 `not-authorized`，没有自动模块复用或工程写入资格。

## 运行

使用无 profile PowerShell，在 D 盘工作树根目录运行：

```powershell
. ./scripts/project-env.ps1
python scripts/module_library_screen_v2.py --root 'D:/eda agent/knowledge' --plan 'D:/path/plan.json' --output 'D:/path/private-screen.json'
```

结果必须位于权威库目录之外，已有文件拒绝覆盖；输入链和全部比较完成前不创建输出。`--historical` 只放宽修订活动状态，不绕过对象完整性、实现指纹或评测隔离。输入输出预算不提供进程内存隔离，输出失败也没有事务回滚保证。

计划字段为 `schema_version: 2`、`kind: jlceda-module-library-screen-plan`、`candidate_record_id`、`library_record_id`、`components`；每项 components 含 `enet_component_id` 和 `native_component_id`。两类来源许可分别保留，不合并或升级。完整输出含原件内容，只放私有运行目录。

## 验证与下一业务缺口

本轮复放既有 OpenBattery 开发资料中的 U10 显式选择，保留三条边界网络和 51 个外部器件；选择仅含 U10，不是完整电源功能模块。另将 SHTC3 错配进该选择作跨工程负例，保留五项整页删除并因身份/引脚/库资格缺口而 withheld。二者均在全新恢复库重算，实际 CLI 输出与原结果一致。

这组已见资料不是独立盲测或 AI 准确率；SHTC3 未有对应 ENET 输入，本轮没有猜造网表。详见 [阶段反馈](../progress/2026-12-10-EDA-R113.md) 与审计。

DocEDA 的关联表示、MuaLLM 回源及 Hardware Descriptions 分层只提供工程启发。本轮未复现论文算法，也未增加 BEIR 盲标或 Lost in the Middle 位置实验。下一业务环节仍需功能边界、外围器件、适用工况和封装依据，以及真实嘉立创宿主回读。四层电源、自主选型、仿真、制造与保锁增量改版验收保持开放。
