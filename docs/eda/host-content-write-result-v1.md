# EDA-R22: Host content write result classification

Date: 2026-12-13. Status: in_progress.

This document describes the evidence classification layer for EasyEDA Pro content writes through the easyeda-agent connector path. It does not invoke editor code. The native lceda-pro CLI is a separate transport; connector absence does not establish that native invocation is unavailable. See [接入路径边界](host-transport-boundaries-v1.md).

Only a connected connector, a visible editor window, and matching project and target identities permit a live write attempt. Missing gates produce unsupported with explicit unknown reasons.

The phases are separate: write attempt, memory readback, save persistence, close and reopen, and field-level readback. Any different or unknown phase produces incomplete. A final matched state does not certify ERC, DRC, simulation, manufacturing output, or physical hardware correctness.

## 2026-12-13 顺序与失败审计修正

状态只能沿连续证据前缀前进：`write:attempted → memory:matched → save:matched → reopen:matched → readback:matched`。仅报告后续匹配，不能补足前面的未执行证据。后续观测已执行但前置缺失、未知、不匹配或失败时，结果为 `incomplete`；`write:failed` 也始终为 `incomplete`。尚未执行后续阶段的合法前缀可以报告对应中间状态。全部阶段未执行时为 `unsupported`。

运行时检查窗口数量、连接及身份枚举、阶段枚举和非空计划身份；非法 JSON 值直接拒绝，显式 `null` 不再当作未执行。返回的 preflight 独立复制，避免调用方后来修改输入而污染已生成结果。

JSON Schema v1 校验字段形状和枚举；跨阶段顺序由 TypeScript 分类器执行。外部输入即使通过该 Schema，也不能据其自报的 state 授予写入权限，必须重新检查新鲜现场身份并根据观测分类。此分类器仍消费调用方提供的观测，不验证观测真实性、时间顺序或文件持久化；后续宿主执行器必须提供保存、重开和逐字段回读的实际证据。

新增测试遍历 768 种阶段组合，并单独覆盖失败后全匹配、缺写入/内存/保存/重开证据、合法部分进度、无效 JSON 与输入引用污染。它们是门禁行为测试，不是 EDA 写入实测。
