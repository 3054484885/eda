# 嘉立创删除记录保留归档与来源逐脚消费 v2

日期：2026-12-10。对应 EDA-R112，整体研发仍进行中。

本入口把 R111 的嘉立创专业版原生库观测接入已有 JSON 证据基座。原始工程成员保持不可变，计划和整页观察分别成为 `pipeline-run` 新记录，通过 `derived_from` 回到原件及工程快照。它们不进入可检索文本。`.eprj3` 的 JSON 清单不能代表完整工程；本入口消费的是已有整项目快照链中的成员，不能用单个清单代替工程目录。

## 合同与重放

计划使用 `jlceda-library-page-plan-v2.schema.json`，必须明确版本 2、来源记录 ID 和图页 UUID。不接受 v1 的 scalar_context，不迁移或自动降级旧档案。独立角色 `jlceda-library-page-plan-v2` 和 `jlceda-library-page-evidence-v2` 防止版本混用。

归档调用固定编译后的 TS v2 CLI，保留整页删除记录、原文字节位置、实例/器件/符号/封装关系与未解决项。被删除 PAD 不参与活跃焊盘匹配；删除证据仍存在。未知、显式 null、继承未解和缺失脚号分别保留，不恢复历史值。

每次 resolve/query 都核验来源链有效性、许可、状态、实现/配置/Node 指纹，重新运行固定 CLI 并比较完整包。即使有人用合法新哈希重新导入修改后的观察，仍会因重建不一致被拒绝。历史访问只放宽 supersession，不绕过完整性、评测隔离或版本检查。重放属于同一实现重算，不能称为独立语义验证。

首次部分归档失败可能保留计划记录，异常返回已完成记录 ID；重试复用计划并完成证据记录。没有跨两个记录的事务回滚保证。子进程输出在返回后才检查预算，当前没有操作系统级资源隔离。

## 使用

在工作树根目录、无 profile 的 PowerShell 中执行；所有路径须在 D 盘：

```powershell
. ./scripts/project-env.ps1
python scripts/library_page_store_v2.py --root 'D:/eda agent/knowledge' archive --plan 'D:/path/plan.json'
python scripts/library_page_store_v2.py --root 'D:/eda agent/knowledge' query --record <证据记录ID> --component-id <实例ID>
python scripts/library_routed_pins_v2.py --source-root <手册库> --structure <结构记录ID> --library-root <工程库> --library-record <证据记录ID> --component <实例ID> --adapter explicit-pin-table-v1
```

逐脚入口先重放 v2 归档，再使用现有来源路由和字面比较。输出分别保留来源与器件身份、行级原文、额外符号脚/焊盘、缺项和未知。`VDD/VCC` 字面不同不证明功能不同；厂商名称附注不同不证明不是同一厂商；编号相同不证明物理映射或封装适用。所有结果保持 `not-authorized`，不导入设计字段、不写 EDA。

## 论文与业务边界

DocEDA 的多结构关联、MuaLLM 的回源和 Hardware Descriptions 的适配分层为工程启发。版本、哈希、删除与失败恢复是本项目工程决定，不是上述论文验证结果。本轮没有模型推理、BEIR 独立标签、Lost in the Middle 位置扰动实验或论文算法复现。

测试、真实归档及恢复证据见 [R112反馈](../progress/2026-12-10-EDA-R112.md)。既有 SHTC3 双层开发资料不能代替正式四层电源案例。正常全 D 宿主保存重开、自主选型、模块复用、可编辑工程与制造输出、仿真和保锁增量改版仍需验收。
