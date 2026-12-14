# M4.1-A：模块候选证据包 v1

日期：2026-12-14。状态：`candidate-only`。

## 目的

把已有的嘉立创 EDA 来源模块候选、同源网表候选和端口候选编译为一个可追溯的 JSON 派生包，作为 M4.1-B 目标库闭包和 M4.1-C 多器件迁移的输入。该包不是原始 EPRJ3 对象，也不是宿主写入计划。

## 输入

`compileModuleEvidencePackage` 接收三个已有观察结果和调用方提供的完整工程快照身份：

- `candidate`：`discoverSourceModuleCandidates` 产生的候选；
- `netlist`：`bindSourceModuleNetlist` 产生的来源网表候选；
- `ports`：模块端口候选观察；
- `source_snapshot`：`snapshot_id`、完整工程根 SHA-256、不可变修订。

快照身份在本合同中只作为 provenance claim 保存，编译器不会把它当作已认证事实；认证必须由 evidence_base 和完整 EPRJ3 快照入口完成。

## 门禁

包只有在下列结构齐全时才保持 `state: candidate`：至少两个组件、非空引脚、至少一个内部网候选、至少一个边界端口候选、组件和引脚映射均为唯一候选、端口网的 selected-pin 覆盖完整、候选与网表的组件成员和来源页哈希一致。

缺少快照身份、页绑定、观察输入、依赖映射、网络分类或来源哈希时，包返回 `state: blocked`，并在 `blockers` 中保留机器可读 code、JSON path 和说明。冲突、未解析项、unconnected 项和 unsupported 项都会原样保留，并阻止候选闭包。

## 状态边界

`review_state` 固定为 `candidate-unreviewed`。功能识别、库依赖闭包、pin-pad 映射、物理映射、宿主生成、保存重开和工程验证均不会被本编译器升级。`candidate` 只说明观察结构满足输入门禁，不说明电气等价、功能正确、可迁移或 DRC 通过。

## 论文到工程的边界

该合同落实 DocEDA 的分层证据和来源定位方向，保留 MuaLLM 所需的原文/原图回链入口；它没有复现 DocEDA 的模型、MuaLLM 的多模态重排，也没有产生 BEIR qrels、Lost in the Middle 位置实验或 Hardware Descriptions 的跨厂商准确率。论文方法仍需通过独立实验验证。

## 后续

M4.1-B 必须用真实完整 EPRJ3 和同修订导出网表认证依赖闭包，再进入目标库解析。M4.1-C/D 才能做宿主写入、保存关闭、独立新进程回读和逐脚逐网核对。
