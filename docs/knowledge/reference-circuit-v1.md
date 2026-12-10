# 原图锚定的参考电路候选与 ENET 对照 v1

本轮把独立 PDF 中的参考电路连接候选接入既有 JSON 证据基座，供嘉立创 EDA 专业版的 ENET 模块复用前置核对。连接由显式视觉转录提供；程序检查来源、页区域、映射与网络分组，不自动识别图线，也不批准设计复用。

## 数据与运行

`reference-circuit-candidate-v1.schema.json` 分开保存原 PDF 记录、物理页码、参考图区域、器件、引脚、网络及逐脚证据区域。区域采用 PDF points、左上原点，v1 拒绝旋转页。未知网络为 null；候选固定为 candidate-unreviewed。逐脚框可以是整个参考图，精细程度须在实验中说明。

导入前验证原始 document/datasheet 来源、当前依赖、页数、区域包含与重复器件/引脚；裁剪样本哈希绑定定位与 PyMuPDF 版本。它证明定位可回放，不证明图中导线支持转录的连接。候选通过既有不可变对象/记录 API 导入，父记录指向原 PDF；旧版本与评测依赖策略沿用现有基座。索引属于可重建缓存。

```powershell
. ./scripts/project-env.ps1
python scripts/reference_circuit.py --root 'D:/eda agent/knowledge' ingest --input 'D:/path/candidate.json' --uri 'development://reference/candidate'
python scripts/reference_circuit.py --root 'D:/eda agent/knowledge' compare --plan 'D:/path/plan.json' --output 'D:/path/new-result.json'
python scripts/evidence_base.py --root 'D:/eda agent/knowledge' index
python scripts/evidence_base.py --root 'D:/eda agent/knowledge' doctor
```

比较计划要求双方所有选中器件一一映射，全部参考引脚一一映射；目标多出的引脚完整保存在 unmapped_target_pins。存在额外目标脚时 coverage=partial-target；否则为 all-selected-export-pins。topology.state 只描述映射端点的同网等价关系，允许网络改名。equal 不表示功能、物理 pin-pad 或电气等效。

Python 负责证据与候选消费，调用 R116 固定 C++20 网络分组内核，不重新构造可冒充平台导出的 ENET。结果保留完整目标候选、外部 fanout、各自许可、实现指纹、未映射脚及未评估项。输出必须是权威库之外的新文件。

## R117 真实开发实验

从既有 U10 原生属性中的实际链接取得供应商托管、UMW 品牌的 AMS1117 PDF，8 页，源 SHA-256 为 `8aad1d104c0cb9e39ebd8cb8e2367d6c7b4407a60aec33023aad44db17347127`。未认证发布者与修订，许可未知，原文只保留在 D 盘私有资料库。

查看第 1 页下方固定 AMS1117-3.3 参考图，区域 `[89.87999725341797,520,286.67999267578125,631.1400146484375]`。Agent 显式转录稳压器及两个电容，共 7 个引脚；每脚证据框均为整个图，定位较粗。不是人工独立标注，也不是自动图识别器输出。本轮没有另行启动模型推理任务。

目标是既有 OpenBattery 开发 ENET 中显式选择的 U10、C9、C10，3 器件 8 脚。7 个映射端点的网络分组 equal，但 U10 第 4 脚 TAB 未映射，coverage=partial-target。图中的电容标签仅保留文本候选；Note 1、ESR、极性、数值语义、工况及功能模块归属未评估，不因为 10uF 标签相同而认定可用。

5 条新记录经合法导入进入原库，合计 595 条；原库重建索引与 doctor、全库备份恢复后重建与 doctor、比较回放及独立 CLI 输出一致。新增 PDF 尚未生成全文结构索引，检索单元仍为 5932；本轮通过记录 ID 和页区域回查，不能称参考图已可语义检索。完整私有结果、备份和原文不随公开代码发布；具体摘要与测试日志指纹见 [阶段证据](../development/evidence/eda-r117-reference-circuit.json)。

## 论文关系、边界与后续

DocEDA 的文档/图像/拓扑分层和 MuaLLM 的回源提供工程启发；本轮没有复现其识别器或论文实验。BEIR 独立标签、Lost in the Middle 证据位置实验及 Hardware Descriptions 厂商适配仍须各自验证，不能由此合同声称完成。

输入有字节/页数/像素/引脚预算与子进程超时；PIPE 在收集后才检查输出大小，不构成操作系统内存隔离。裁剪指纹受解析器版本影响。本轮没有真实宿主写入、保存重开、正式四层电源、仿真、制造或保锁改版验收，M0–M6、T06 继续开放。

下一业务步骤是补充逐脚功能、精确器件/封装与工况支持，包括额外 TAB 的来源核对，再进入模块适用性与仿真。自动发现参考图/连线、独立标注和识别准确率另立实验，不用显式映射成功代替。
