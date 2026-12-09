# 真实 ENET v2 的模块候选消费

日期：2026-12-10。对应 K01/K02、S05 和嘉立创 EDA 专业版 A01。此处的“模块候选”是明确选择的导出子图，不是已识别完整功能的电源电路。

## 合同与消费者

沿用 `enet_module.py` 和 `enet_module_store.py`，新增版本 2 的候选 Schema/profile。旧入口默认仍为版本 1；导入 v2 必须显式指定 `source_version=2` 或 CLI 的 `--source-version 2`。读取已存候选时按候选版本选择合同，并核对 candidate → normalization → raw 三层记录角色、许可、哈希和派生关系；混用版本角色会拒绝。

模块构建重新运行对应版本的独立 Python ENET 解释器，核对报告与原文，不信任预先计算的 graph。v2 完整保留原导出的 `props_state`、`props_source_pointer`、`props: null` 和空脚名。属性缺失与已报告的空对象不同；空网的 `intentional_nc` 继续为 unknown。选中器件涉及的每条网络保存全部外部引脚及外部器件属性，不截去公共电源/地网上的其他器件。

可运行示例，先在 `selection.json` 中填写**确切导出 component ID** 的 JSON 数组：

```powershell
. .\scripts\project-env.ps1
python scripts/enet_module_store.py --root D:/eda-runtime/knowledge import --report D:/input/enet-v2-report.json --selection D:/input/selection.json --source-uri development://explicit-project-and-revision/enet --license unknown --source-version 2
python scripts/enet_module_store.py --root D:/eda-runtime/knowledge resolve --record <candidate_record_id>
python scripts/enet_module_store.py --root D:/eda-runtime/knowledge query --record <candidate_record_id> --component-id <exact_component_id>
```

这是 CLI 结构示例，路径和 ID 必须替换。原件和派生候选仍写入既有 `knowledge/objects`、`knowledge/records`，不新建另一套权威格式。索引按已有入口重建，pipeline-run 不进入检索文本；存储、恢复与精确图查询不等于语义检索质量。

现有 `module_evidence` 能消费显式 v2 候选 ID，并用原有明确字段关联构建证据包；合成数据验证了这条生产链和恢复。没有手册关联时，不构造虚假 links 来凑包。原理图生成的 v1 证据入口显式拒绝 v2 候选，避免包裹成 v1 后假称消费完成。原生/ENET 候选对应见 [R82 接口](../eda/native-enet-correspondence-v1.md)，本轮未把其 unique 状态转为网络同步认证。

## 真实开发实验与边界

冻结 OpenBattery 研发输入的同一导出 component ID（U10，导出名称 AMS1117-3.3），分别从原理图和 PCB ENET 提取 1 器件、4 引脚及 3 条边界网络。原理图保留 51 个外部器件，PCB 保留 54 个；PCB 四脚均无 props、名称为空，原样保存，没有用原理图补齐。两个候选分别查询、归档、备份与恢复，恢复后的完整 resolve 与原结果比较。

该选择是显式研发输入，不是 AI 自动识别出的完整稳压器模块，也不是用户首选四层电源案例。公共地网上有大量外部连接，这正说明仅按邻接选择不能代替功能边界、外围归属、回流和工况判断。两源外部连接差异继续保留，不能据此直接判定电路错误。

DocEDA / Hardware Descriptions 启发来源、结构和缺失分域；版本选择、子图边界保留及恢复检查是工程决定。本轮没有新的 MuaLLM/BEIR/Lost-in-the-Middle 实验结论，也没有 AI 识别准确率、工程同步、pin-pad、布局布线、仿真、ERC/DRC 或制造验收结论。实际结果及未完成项见 [R83 反馈](../progress/2026-12-10-EDA-R83.md)。
