# 原图参考电路候选 v1

2026-12-12，CIRCUIT-CANDIDATE，M2 研发中。输入复用 [PDF原图桥接](visual-evidence-v1.md)，输出唯一合同为 `knowledge/schemas/model-circuit-output-v1.schema.json`。这是从图片传输向电路结构识别的接口推进，未完成真实模型识别或嘉立创绘图。

## 输入与输出

`scripts/model_circuit_candidates.py::propose(pdf_bytes, pages, endpoint=..., model=...)` 发送指定物理页图片、页清单和候选任务到兼容视觉服务，一次调用，不自动重试。无可用模型服务时不能产生识别效果证据。注入 provider 的测试也验证配置和返回类型，但不证明外部服务行为。

模型输出 status、circuits、unresolved。candidates 必须有非空电路；unknown/unsupported 不得带电路，须说明原因。接口成功收到 unknown 的回执 ok=true 仅表示操作成功，status 仍为 unknown；传输/解析/图检查失败则 ok=false，不伪装成 unknown。候选电路包括：

- 器件本地 ID、可空原图位号/种类/值、局部引脚列表；引脚编号与名称允许 null。
- 每脚显式 connected/unknown/unconnected/nc；引脚本地 ID 只作图句柄，不能充当真实物理脚号。
- 网络本地 ID、可空标签、器件/引脚成员及证据；网络名不作合并依据。
- 电路、器件、引脚及网络均引用已输入页的 P 引用和未旋转 PDF points 区域；未决事项单列。

程序拒绝未供页、越界/反向/空/非有限区域、重复图 ID/器件 ID/非空位号/同器件非空脚号/脚 ID/网络 ID、不存在端点、重复网络成员、跨网络复用同脚、已连接脚缺少网络、unknown/NC/unconnected 脚加入网络。单端网络允许保留为局部边界，不能据此宣称网络完整。拒绝模型附加审核者、工程验证或库身份字段，缺失身份不会由常识补齐。

这些检查证明图结构自洽和区域在页面内，**不验证区域实际内容、线交叉/连接点、NC 明示、器件类别、电气正确性或识别准确率**。相同原图位号的多单元符号当前无法独立表示；需报告未知/修订合同，不丢弃或合并子部件来绕过拒绝。

返回私有 runtime 提案，固定 extracted/requires-review、engineering_verified=false、partial-unverified。源清单、消息/输出/Schema 哈希、候选器/provider/渲染实现哈希、请求与返回模型名、用量及请求 ID 分开记录。服务地址和密钥不写提案；这些指纹不能认证模型权重、服务部署或来源资格。提案不含完整消息或原始 HTTP 响应，也没有归档重放验证器，不宣称可离线重放；旧文本候选归档合同保持独立。

## CLI 和私有输出

同一无 profile PowerShell 先加载项目环境：

```powershell
. ./scripts/project-env.ps1
python scripts/model_circuit_candidates.py --pdf D:/inputs/datasheet.pdf --pages 6 --endpoint http://127.0.0.1:1234/v1 --model YOUR_VISION_MODEL --run-dir .runtime/new-circuit-run
```

CLI 将输出目录限制在本 checkout 的 D 盘 `.runtime` 新目录；模型调用前占用目录，已有目录拒绝调用以免重复费用。远程 HTTPS 显式 `--allow-remote`，密钥仅由指定环境变量读取。成功保存 proposal.json 与安全摘要 receipt.json，失败只保留安全回执；运行失败后不复用目录自动重试。原文、响应和图片仍为数据，不能授予执行或文件访问权限。

目前不导入权威基座、不更新索引、不转换成实际器件库绑定或绘图计划、不修改 EDA。下一步须在有效来源记录上运行实际模型，逐项核对引脚/网络与原图，再用显式目标库和实测引脚完成嘉立创生成桥接。不能直接把模型图视为可 Apply 的连接数据。

## 研究与实验边界

DocEDA 的文档/图片/拓扑分层启发输出显式图；其图转电路使用检测和连通区域方法，本接口使用视觉服务，未复现该方法。MuaLLM 的回到原图和图转网表启发图片证据消费；页内 bbox 通过不等于正确引用。BEIR 独立标签、Lost in the Middle 位置实验和 Hardware Descriptions 厂商解析未由本工作包验证。

开发验证包括合成图的身份/连通/未知反例，以及真实 SHTC3 第6页 → CLI → 本机HTTP固定响应 → unknown 私有提案。该实际HTTP实验验证服务调用与未知状态保留，固定响应不是识别模型。未作真实模型、双人标签、拓扑准确率、EDA保存回读或工程验收。独立审查任务正文不可达，没有本包独立审查结论。
