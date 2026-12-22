# M4.1-A：模块候选证据包 v1

日期：2026-12-15。状态：`blocked`（缺少可验证的同修订导出绑定）。

## 目的

把已有的嘉立创 EDA 来源模块候选、同源网表候选和端口候选编译为一个可追溯的 JSON 派生包，作为 M4.1-B 目标库闭包和 M4.1-C 多器件迁移的输入。该包不是原始 EPRJ3 对象，也不是宿主写入计划。

## 输入

`compileModuleEvidencePackage` 接收三个已有观察结果和调用方提供的完整工程快照身份：

- `candidate`：`discoverSourceModuleCandidates` 产生的候选；
- `netlist`：`bindSourceModuleNetlist` 产生的来源网表候选；
- `ports`：模块端口候选观察；
- `source_snapshot`：`snapshot_id`、完整工程根 SHA-256、不可变修订。

三个观察各自的 `source_snapshot` 必须与包的 `snapshot_id`、`root_sha256`、`revision` 精确一致。缺少身份或有错配会形成可追溯的阻塞原因。一致声明只说明 JSON 中的值相符。`bind_project_observation.py` 可重算完整工程目录的字节清单和既有观察绑定；现有回执不认证另外传入的 ENET 是否出自该快照的同一修订。当前编译入口保留 `source-export-revision-unverified` 作为阻塞原因。

证据包本身及 candidate/netlist/ports 的每个 `source_snapshot` 都必须显式声明 `identity_scope: "complete-project"`。缺失或其他值均产生 `source-identity-not-complete-project` 阻塞项，并将 JSON Pointer 指向对应字段（例如 `/evidence/netlist/source_snapshot/identity_scope`）。若同时声明 `identity_kind: "source-document-content"`，也单独阻塞。单个原理图/文档的内容哈希只能证明该文档内容身份，不能替代 EPRJ3 工程根身份，也不能代表其同级源文件；候选、网表和端口原始观察仍逐字保留在 `evidence` 中供审查。

## 门禁

端口观察与 `export_subgraph.nets` 按原样网名逐一对应。每条网检查导出端点全集、所选器件端点和外部端点，以及选中端点与来源脚映射的对应关系。根据实际观察到的外部端点决定内部网或边界候选；重复、遗漏、错网和分类不一致都产生定位明确的阻塞原因。空网或未观察到的端点不能推断为明确 NC。核对也包括导出摘要与逐脚 ENET 指针；同名重复行及共享同一端点的所有网均从派生网表隔离。明确名称冲突、未解析项和导出未连接而 NC 意图未知的项分别记录。原始观察保留在 `evidence`，可回查被拒绝的分类和端点。

至少两个组件、非空引脚、至少一个内部网与一个边界候选等基础检查仍保留。即使这些结构检查全通过，缺失同修订导出绑定时也返回 `blocked`。

## 状态边界

`review_state` 固定为 `candidate-unreviewed`。功能识别、库依赖闭包、pin-pad 映射、物理映射、宿主生成、保存重开和工程验证均不会被本编译器升级。`candidate` 只说明观察结构满足输入门禁，不说明电气等价、功能正确、可迁移或 DRC 通过。

## 论文到工程的边界

该合同落实 DocEDA 的分层证据和来源定位方向，保留 MuaLLM 所需的原文/原图回链入口；它没有复现 DocEDA 的模型、MuaLLM 的多模态重排，也没有产生 BEIR qrels、Lost in the Middle 位置实验或 Hardware Descriptions 的跨厂商准确率。论文方法仍需通过独立实验验证。

## 后续

M4.1-B 必须用真实完整 EPRJ3 和同修订导出网表认证依赖闭包，再进入目标库解析。M4.1-C/D 才能做宿主写入、保存关闭、独立新进程回读和逐脚逐网核对。
