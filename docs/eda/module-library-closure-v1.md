# M4.1-B：目标库与依赖闭包 v1

本工作包实现 M4.1-B 的保守依赖闭包 compiler。它消费 M4.1-A `jlceda-module-evidence-package` 和逐器件候选观察；可选的 `witness_context` 将完整来源工程绑定、来源 binding、页面和原始 package witness request/observation 交给 compiler，由现有 `observeModulePackages` → `resolvePackageWitnesses` → `verifyLibraryImportEvidence` 链在编译时重新计算，并保留重算结果。调用方预先序列化的 `verified` 状态不会被当作认证见证。

这条已有链的证明范围有限：单器件被记录的导入观察、DEVICE/SYMBOL/FOOTPRINT 声明及选定实例。它不证明宿主观测真实性、保存持久化、独立进程新鲜回读、3D/model 二进制闭包、物理 pin-pad、电气适用性或制造可用性。source-library-dependencies 目前只遍历 DEVICE META 中已知的 Symbol/Footprint 引用；未知外部资产、继承语义和其他库引用仍显式不闭合。闭包结果继续保守保持 `unknown`/`blocked`，不产生 `engineering_verified` 或 `save_authorized`。

## 论文与架构边界

DocEDA 对应分层证据节点和来源定位；Hardware Descriptions 对应厂商来源与公共字段分层；MuaLLM 对应候选与验证分离。它们提供设计启发，不是 compiler 正确性证明。BEIR 与 Lost in the Middle 的评测不属于该实现，也没有在本工作包中进行。

## 验证

阶段反馈文件记录当前构建、29 项定向测试以及完整回归的实际结果。调用方写入的 `uuid_remap.state: "verified"` 也保留为未认证声明并触发 blocker。测试仅证明软件合同和失败门禁，不是跨工程迁移成功或工业认证。此节点没有真实 EDA 宿主写入、保存关闭重开、独立新进程读取、DRC/ERC 或物理 pin-pad 验证。

## 退出状态

M4.1-B 保持 `in_progress`。迁移准入要求尚缺可认证的 3D/model 依赖、目标端修订闭包、真实物理 pin-pad 核验和真实目标工程回读。未满足前不得将候选闭包升级为迁移许可。
