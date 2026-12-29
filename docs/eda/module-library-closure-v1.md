# M4.1-B：目标库与依赖闭包 v1

本工作包实现 M4.1-B 的保守依赖闭包 compiler。它消费 M4.1-A `jlceda-module-evidence-package` 和逐器件候选观察；可选的 `witness_context` 将完整来源工程绑定、来源 binding、页面和原始 package witness request/observation 交给 compiler，由现有 `observeModulePackages` → `resolvePackageWitnesses` → `verifyLibraryImportEvidence` 链在编译时重新计算，并保留重算结果。调用方预先序列化的 `verified` 状态不会被当作认证见证。

这条已有链的证明范围有限：单器件被记录的导入观察、DEVICE/SYMBOL/FOOTPRINT 声明及选定实例。重算时，device/symbol/footprint 来源 UUID 与来源观察比较；pin/pad 声明按 locator、原始 atom 和编号主张核对。它不认证目标端身份、宿主观测真实性、保存持久化、独立进程新鲜回读、3D/model 二进制闭包、物理 pin-pad、电气适用性或制造可用性。source-library-dependencies 目前只遍历 DEVICE META 中已知的 Symbol/Footprint 引用；未知外部资产、继承语义和其他库引用仍显式不闭合。闭包结果继续保守保持 `unknown`/`blocked`，不产生 `engineering_verified` 或 `save_authorized`。

UUID remap 结果将输入的 `claim` 与 compiler 的 `verification_state: not-verified` 分开，调用方 claim 内容仍保留以供审查。每个器件须给出非空的 `revision.source` 和 `revision.target`。即使缺少 `witness_context`，仍逐侧比较顶层修订和该器件所有身份行的修订声明，并在 `/revision/source` 或 `/revision/target` 报告缺项或矛盾。声明一致仅表示这些输入相符。修订的权威性与新鲜度仍须独立核验。依赖字段的当前观察覆盖及建议状态定义见[库依赖覆盖合同](module-dependency-coverage-v1.md)。

每条引脚和焊盘身份观察均独立检查来源/目标身份、冲突、修订和 UUID 重映射。多条观察的身份 blocker 使用输入索引定位，例如 `/pins/0` 或 `/pads/1`；有效的后续条目不能掩盖前面条目的缺证。既有 blocker 代码与候选状态保持不变。

## 论文与架构边界

DocEDA 对应分层证据节点和来源定位；Hardware Descriptions 对应厂商来源与公共字段分层；MuaLLM 对应候选与验证分离。它们提供设计启发，不是 compiler 正确性证明。BEIR 与 Lost in the Middle 的评测不属于该实现，也没有在本工作包中进行。

## 验证

截至 2026-12-15 的新增子节点阶段反馈记录 TypeScript 构建、31 项定向测试、439 项 adapter 全量测试和 Python 全量测试的实际结果。调用方写入的 `uuid_remap.state: "verified"` 作为原始 claim 保留，但 compiler 输出仍是 `not-verified` 并触发 blocker。测试仅证明软件合同和失败门禁，不是跨工程迁移成功或工业认证。此节点没有真实 EDA 宿主写入、保存关闭重开、独立新进程读取、DRC/ERC 或物理 pin-pad 验证。

## 退出状态

M4.1-B 保持 `in_progress`。迁移准入要求尚缺可认证的 3D/model 依赖、目标端修订闭包、真实物理 pin-pad 核验和真实目标工程回读。未满足前不得将候选闭包升级为迁移许可。
