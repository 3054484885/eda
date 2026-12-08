# 当前实施状态与公开范围

快照日期：2026-12-08。T00 将现有 Python 基座最小代码闭包、三份 JSON Schema、合成测试和复现入口纳入本检出；实际检查见 [T00 基线](../development/t00-baseline.md)。原件、私有对象/记录和历史运行材料仍仅保留本地。JSON 优先决定见 [ADR-003](json-foundation.md)。

## 本地已有基础

存在不可变对象/记录、PDF页面/区域/表检测、候选字段合同、词法检索与原文回链、开发评测、完整工程快照和备份恢复入口。代码入口包括 scripts/kb.py、scripts/evidence_base.py、scripts/evidence_server.py、标注校验与评分脚本，已迁入 Git 开发工作树。

迁入后本机运行 48 项测试通过，另执行合成 PDF→检索→JSON 导出→备份恢复→doctor。全新环境结果和公开发布结果分别记录在 T00 阶段反馈；不把测试数量当作 AI 准确率或工业认证。

## 已确认的主要缺口

- SHTC3字段样例的数值、引脚与引用位置来自硬编码，不能算通用自动识别。
- 字段校验检查结构与引文位置，但真引文配错误声称值（999V反例）仍可被结构校验接受，语义支持需要补齐。
- 默认BM25加字符三元组为两路词法召回；真实语义编码器、多模态理解和重排尚未部署。
- 固定字符切块可能拆断表头、条件和脚注；上下文默认字符预算不是实际token预算验证。
- 开发qrels与结果未构成独立盲测，标签尚未全面绑定检索单元和配置。
- 自动方案发现、主动选型、统一设计内核、完整PCB生成、原工程保锁改版和制造闭环均为待建能力。

本地详细材料：docs/knowledge/paper-implementation-audit-20261208.md、docs/knowledge/validation.md，以及 research/experiments/paper-implementation-audit-20261208/。路径用于定位，不表示材料已在公开仓库。

## 如何使用本仓库

从 [核心架构](README.md) 进入；按 [研发任务](development-plan.md) 建设。论文方法与项目证据严格分开，方法边界见 [研究与验证矩阵](research-and-validation.md)。后续代码发布须独立检查依赖、许可、数据与测试材料范围，并将可复现验收与实际提交绑定。
