# 双行表头解释的引脚候选消费 v1

EDA-R32 新增 `propose-interpreted-pins <header_run_record_id> --output <new.json> --report <new-report.json> [--requested-pin <exact-string>]`。输入是R31不可变表头解释记录，字段输出沿用 field-assertions-v2；逐行消费报告使用 interpreted-pin-proposal-v1.schema.json。现有 propose-pins 与历史合同保持原行为。

消费先校验记录/对象字节、kind、父结构、全部祖先的活跃与评测隔离状态，再以当前R31实现重算完整解释报告，逐字节规范比较。旧实现报告、缺表、改列角色、来源/结构/表哈希不一致或伪造解释均拒绝。重新派生新解释后才能消费；历史记录不改写。这是当前实现重放约束，不是报告来源认证。

解释支持的每张表，正文每一行都在报告中保留零起始原始行号、raw_cells、原表页块短引与状态。单个十进制/网格脚号保持精确字符串，例如01不改成1；名称NC保持known文本。无编号的null/空白行标unresolved-identifier，保留全部内容作为其他候选的上下文，不推造EP或第9脚。完整性始终not-proven，即使所有行都有候选也不证明物理引脚全集。

非空复合/范围/错误类型脚号扣留整张表候选。有效脚号先计数再检查名称/几何，避免错误行隐藏重复；跨已解释表重复脚号扣留。未解释表不进行语义合并，所以候选仍不能作为完整器件pin map。名称多行或空、编号/名称格缺失、越界、重叠与错列均保留失败状态。不支持的非候选表仍可回到输入解释报告查看。

字段为extracted，回链原始行、两行表头及其他正文。未知请求返回unknown，不能据此声称该脚不存在或NC。厂家/MPN/封装/修订只引用来源元数据，不从文档标题推断精确订货号或封装适用性。v2字段本身绑定结构，不强制下游读取本次消费报告；使用这些字段的设计消费者必须核对对应报告的完整性与未解决行，不能直接授权EDA写入。

报告作为pipeline-run归档，父记录是输入解释；报告不进入检索。字段文件须显式import-assertions后才能检索，导入不等于工程验证。两个新输出文件及归档不是跨文件事务，后一步失败可能留下已有工件；不得盲重试覆盖。Windows根库和输出必须位于D盘，输出路径彼此不同、库外且不存在。

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:/eda-agent-data/store interpret-pin-headers <structure_record_id>
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:/eda-agent-data/store propose-interpreted-pins <header_run_record_id> --output D:/eda-agent-data/exports/pins-new.json --report D:/eda-agent-data/exports/pins-report-new.json
```

P1/P5启发结构/解释/字段分层，P2启发原证据回链；具体重放、几何、整表扣留和部分候选策略是工程决定。没有论文算法复现、独立标注准确率或模型成绩。实际测试与真实开发样本结果见[R32反馈](../progress/2026-12-09-EDA-R32.md)。P3/P4独立检索标签与模型证据位置实验本轮未新增。
