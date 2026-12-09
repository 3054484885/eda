# 需求改版检查点消费原生引脚证据 v2

2026-12-09，EDA-R54。对应 S01/S04/S05/S10、K02 及 M2/M3/M5 的前置接线；不是原 EDA 工程增量改版验收。

## 合同和消费者

权威合同为 `knowledge/schemas/requirement-change-plan-v2.schema.json` 和 `requirement-checkpoint-v2.schema.json`。Python `scripts/requirement_changes.py` 按显式版本调用现有 `component_screen.screen_candidates`：检查点 v1 使用筛查 v1，检查点 v2 使用筛查 v2。v2 的 candidates 结构直接采用筛查 v2 合同并有漂移测试，不维护另一种引脚比较格式。C++20 的需求差异/整项锁与区间计算协议继续为 v1，本轮未复制或修改计算算法。

v2 自动发现当前模块 v1/v4；每次接受修订均复验全部冻结候选。范围结论、型号/脚号/脚名比较、来源、未表示来源脚、裸焊盘与适用性待审信息随检查点归档，重放时从原证据重新计算。范围满足且有原生关联的候选仍为 `needs-native-review`，不会因需求未改动或出现新修订而自动进入暂定清单。数值超界仍显示超界，同时保留原生证据。

没有原生关联的组件标记 `not-supplied`，可以保留数值预筛结果；这不是引脚适用性批准。冻结包可由调用者显式调整，现有锁约束需求整项，不锁包集合、器件、几何或网络。不得把本轮描述成对全部设计约束的锁定。

## 版本链与失败

- 旧 v1 记录保持原字节和结果，不写回、不迁移旧对象。显式新修订可将 v1 链升级到 v2；根需求、整项锁继承、前驱、唯一 genesis、change ID、分支及预算规则不变。
- 同项目链禁止 v2 降回 v1，防止后续改版退回缺少原生诊断的输出。图检查和 build 均检查降级；默认 v1 CLI 在 v2 链上提交新修订会明确拒绝。
- 新归档 role 为 `requirement-checkpoint-v2`，URI 和 root-derived/supersedes 规则沿用 v1。读取按存档版本校验 role/schema，完整重放混合 v1/v2 祖先。
- 相同 change ID 重试先匹配原版本、需求、锁和前驱并使用原冻结池，不重新发现候选；旧请求重试仍返回旧记录的真实 active 状态。请求版本不同不是相同重试。
- 锁冲突只计算差异，不运行筛查，不归档新 checkpoint；默认读取仍检查当前依赖，历史读取不绕过评测隔离。

原生上游目前要求当前源链活跃，历史读取也如此。因此含 v4 原生资料的祖先过期后，v2 全链重放可能阻止后续修订。程序明确失败，不跳过祖先或删掉该候选；这是现有上游限制，不宣称已解决历史工程迁移。纯 v1 的旧历史策略保持原范围。

## 使用

在 D 盘检出根目录，以无 profile PowerShell 运行，先加载项目环境。`--checkpoint-version` 只用于 `import-current`；冻结输入自带版本，resolve 按存档选择版本。

```powershell
. ./scripts/project-env.ps1
python scripts/requirement_changes.py --root D:/data/store `
  --range-kernel D:/data/eda_range_cli.exe --change-kernel D:/data/eda_change_cli.exe `
  --checkpoint-version 2 import-current --project-id power-case --change-id revision-2 `
  --requirements ROOT_REQUIREMENTS_ID --previous PREVIOUS_CHECKPOINT_ID `
  --proposed D:/data/proposed.json --lock vin
```

首次 genesis 不传 previous，需求须等于原 root。升级和后续修订须带原头及所有继承锁。`build`、`import-frozen`、`resolve --historical` 的其他参数沿用 [v1文档](requirement-changes-v1.md)。没有自动解锁或强制迁移开关。

## 实际验证与赛题关系

开发测试覆盖升级/禁止降级、继承锁/冲突不写、需求改变后保留原生待审、旧请求幂等、跨版本隐藏分支、合规JSON篡改重算拒绝、错误role、CLI、恢复、来源失效及合同漂移。完整结果以 [R54反馈](../progress/2026-12-09-EDA-R54.md) 为准。

实际开发实验使用已见 ADI 图框报告，加明确合成的 ENET、参数 PDF 和需求，执行真实 C++ 进程、v1→v2 修订、锁冲突/降级反例及备份恢复。它不是盲测、模型识别准确率或真实嘉立创工程验收。

P1/P5 的来源与解释分层、P2 的原证据回链作为证据组织动机；检查点版本、锁和重放规则是工程设计，不是论文证明的改版算法。本轮未调用模型，也未完成 P3 独立标注或 P4 上下文使用实验。

本轮是官方目标中“变更需求后保留约束并复验”的前置软件消费者。嘉立创路径为专业版 ENET→模块候选/模块v4→筛查v2→检查点v2，后续仍必须经官方 TS/JS 适配器执行并保存、重开、回读真实 .eprj3 工程。当前没有实际宿主写入、几何锁、精确物理影响传播、ERC/DRC、DFM、四层PCB或制造输出验收。逐项对照见 [规划/平台/赛题审计](../development/audits/eda-r54-alignment.json)。
