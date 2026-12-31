# MODEL3D 离线资产绑定 v1

任务：`M4.1-B-MODEL3D-ASSET-BINDING-OFFLINE`。

公开边界为 `compileModelAssetBinding(input)`，权威机器合同为
`adapters/jlceda/src/model-asset-binding.ts` 的导出 TypeScript 类型。
调用方与实现共享适配器构建；本合同不增加 CLI 或宿主入口。

输入为既有 `LibraryDependencyObservation[]`、一个 `target_namespace` 声明、
显式 `mappings[]` 及 `frozen_assets[]`。映射含 `source_reference`、`target_namespace`、
`asset_id`、`relative_locator`、`expected_bytes`、`expected_sha256`；冻结资产含
`target_namespace`、`relative_locator`、`bytes: Uint8Array`。命名空间的
`namespace_id`、`snapshot_id`、`revision` 均须显式且非空，才可成为候选。
这些身份只是调用方声明，不能证明修订权威。映射只作用于本次输入中原串完全相同的引用；
不会按 UUID、名称或哈希猜测映射，也不拆分复合引用、不 trim、不折叠大小写。

输出为 JSON 可序列化 sidecar，`schema_version=1`、
`kind=jlceda-model-asset-binding`。`assets[]` 保留每项映射及其字节评估，
`entries[]` 保留每条完整 `claim`（包括原引用与 source locator），并以 `asset_indexes`
关联精确引用匹配的映射。未匹配映射仍保留在 `assets[]`，不会静默丢弃。
实际字节只输出长度和 SHA-256，不输出冻结字节本身；未知值为 null。
`frozen_assets[]` 逐项保留冻结资产声明和实际长度/摘要，`assets[].frozen_asset_indexes`
关联完全匹配的冻结项。重复项不选择胜者，聚合 actual 值为 null，逐项证据仍在。

`reference_match` 与每项资产的 `bytes_verified` 分列。字节校验仅比较同一声明的
namespace/snapshot/revision/relative_locator 下调用方提供的冻结字节与 expected 值，
不读取磁盘。合法 locator 使用 `/` 分隔的相对路径，拒绝绝对路径、反斜线、空段、
`.`、`..`、控制字符、百分号、冒号、查询和片段。拒绝路径仍原样记录，不读取或规范化。

状态按以下优先级评估：非 MODEL3D 为 unsupported；明确的身份或字节冲突为 conflict；
重复精确映射/冻结资产为 ambiguous；缺失或无效身份、locator、expected 或字节为 unknown；
唯一精确映射且声明完整、字节一致才为 candidate。未知数据不证明资产缺失。
来源 snapshot 与 locator 的必需身份/摘要缺失时，entry 降级 unknown；独立字节事实保留。
`blockers[]` 保留具体失败原因，多项原因可同时存在。重复项不根据相同哈希去重。

sidecar 固定 `model3d_resolution=unsupported`、`revision_authority=unknown`、
`engineering_verified=false`，即使 candidate 且 bytes_verified=true 也不升级。
不会输出迁移许可或改写既有 observation 的 resolution。现有
`adaptSourceLibraryDependencies(binding, rootIds)` 的调用形状和输出完全保持原样。

每个 observations/mappings/frozen_assets 集合最多 8192 项，单个冻结资产最多 16 MiB，
累计冻结字节最多 64 MiB（重复项也计数）。超限在复制/哈希前抛错；不截断成功结果。
无效输入封套、非 Uint8Array 字节、不可无损 JSON 序列化的声明也抛错。
空批次合法；显式提供的零字节可校验长度/摘要，但不代表有效模型。

本模块无文件、网络或宿主 I/O，不验证 STEP/OBJ 等模型格式、几何、单位、坐标、变换、
模型归属、许可证、库完整性、保存/重开、迁移或工程正确性；不接受调用方“已验证”主张升级状态。
