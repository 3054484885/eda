# 模块引脚候选消费 v2

EDA-R33 扩展现有module_evidence.py，不另建模块库。新增module-evidence-plan-v2和module-evidence-packet-v2两个JSON合同，v1输入及输出保持原语义。v2每条link必须显式提供pin_proposal_record_id（可null）；报告引用指向R32的不可变pipeline-run，不接受任意外部JSON文件。

模块构造除原有字段、来源、身份、精确导出脚号和依赖检查外，对非空报告执行当前R32完整重放。字段集必须逐字节规范等于重建的整个v2候选payload，不能截取一条、修改值/审核声明后借用原报告。报告及header/structure/source祖先加入模块依赖，报告更新或来源失活后默认读取拒绝。报告被伪造为“没有未解决行”即使重新入库获得新哈希也会被重放拒绝。

v2 association新增pin_consumption：

| 字段 | 含义 |
| --- | --- |
| state | not-applicable / missing-report / bound-candidate |
| proposal_record_id | 实际输入报告记录，缺失为null |
| completeness | 报告的not-proven，或缺失时unavailable |
| row_states | 全部已解释表正文的page/block_id/零起始row/state；原始内容可回到报告 |
| reasons | 缺报告、pin-map不完整、未解决行、身份不明/冲突、字段非known、候选未工程核验 |
| design_use | 固定not-authorized；关联证据包不是EDA执行许可 |

field.category为pin或entity.pin非null均作为引脚字段，缺报告显式missing-report。非引脚字段不能附带引脚报告；null报告返回not-applicable。厂商、MPN、封装继续按调用者指定的导出属性键精确比较，不做别名、修剪或等价推断；exact-identities也不证明是精确订货号或真实封装适用性。引脚unknown、待审声明及原有semantic_check均保留。

本轮pin报告的完整性恒为not-proven，所以没有“允许设计”的分支。当前只把不足传递给现有模块消费者，未新增认证人审、完整pin-pad核对或自动器件选择能力。后续设计编排必须采用此信息并通过其自身门槛，不能把v1包、候选或exact-identities当成已验证器件。

v2引脚报告采用current-only重放。即使module_evidence resolve --historical允许其他历史依赖，旧pin报告仍不能豁免活跃和当前实现核对；错误会明确返回。需要按当前实现重新生成报告/字段/模块计划，不能改写旧记录。v1历史读取不受本扩展改变。

归档复用原有candidate→plan→packet链、完整dependencies、composite许可标记、D盘限制和32MiB预算；两个记录并非整体事务。公共返回值与存储隔离，报告与计划不进入检索。CLI沿用：

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/module_evidence.py --root D:/eda-agent-data/store build --plan D:/eda-agent-data/module-plan-v2.json
.\.venv\Scripts\python.exe scripts/module_evidence.py --root D:/eda-agent-data/store import --plan D:/eda-agent-data/module-plan-v2.json
.\.venv\Scripts\python.exe scripts/module_evidence.py --root D:/eda-agent-data/store resolve --record <packet_record_id>
```

P1/P5启发模块、字段、结构和运行来源的分层；P2启发回到原证据。本轮完整报告重放、v2合同、候选不授权设计及精确字符串比较是工程决定，不是论文算法复现。合成ENET/PDF/模块链测试不证明真实开源工程、物理封装或识别准确率；P3独立标签、P4模型证据使用实验均未新增。实际验收见[R33反馈](../progress/2026-12-09-EDA-R33.md)。
