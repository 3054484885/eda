# 真实 ENET 观测兼容 v2

本轮显式 profile 为 `easyeda-enet-2.0.0-observed-v2`，承接真实嘉立创专业版导出。官方固定 ENET 文档描述原理图，未明确 PCB 引脚 `props` 可缺省；本实现依据实际开发输入保留这一差异，不作官方普适兼容声明。v1 原件、合同和解析器不变。

缺失 own `props` 映射 `props_state=absent-in-source`、`props=null`、引用为 null；显式 `{}` 仍是 object-reported，显式 null/数组/标量均拒绝。脚名、脚号、网络和组件 props 必须满足现有身份约束；空网只表示导出未连，intentional NC 继续 unknown。原 text、UTF8 SHA、精确 JSON 指针保留。上限4MiB/48层容器；不解释规则或扩展为电气结论。

```powershell
. ./scripts/project-env.ps1
# 从 adapters/jlceda 运行 npm run build 后，回项目根目录；下列路径须替换为实际D盘路径。
node adapters/jlceda/build/enet-v2-cli.js --input D:/source.enet --output D:/new-report.json
./.venv/Scripts/python.exe -O scripts/verify_jlceda_enet_v2.py --report D:/new-report.json
./.venv/Scripts/python.exe scripts/compare_jlceda_enet_v2.py --left D:/sch-report.json --right D:/pcb-report.json --output D:/new-comparison.json
./.venv/Scripts/python.exe scripts/verify_jlceda_enet_roundtrip.py --report D:/new-report.json --run-dir D:/gptwork/eda-core/eda/.runtime/fresh-restore
```

CLI拒绝覆盖输出、非D路径和过大/非法UTF8输入。v2不是旧消费者的隐式升级；精确比较要求两报告均可由各自原文独立重建，不按位号猜对应。`export_membership=equal`也不认证铜连接、工程同步、物理脚、ERC或DRC。

实际开发输入固定于 `swingstate/openbattery-hub` revision `318d573ba75edd138b06d12b327720457bddc678`：SCH61器件/248脚/64网/10导出未连，PCB67器件/269脚/68网/11导出未连；PCB269脚均无props。精确共有57器件、SCH独有4/PCB独有10，共有脚有19处网名差异、244处脚名差异。此结果约束后续模块复用，不能当作板子有19个电气错误。它是开发样本，未替代用户首选四层电源案例。

原件和全量报告留在私有runtime及原有 `D:/eda agent/knowledge`。新增五条pipeline-run记录，原始报告与profile关联、比较报告两侧引用保留；复用既有不可变导入、恢复与索引入口。元数据引用不构成新的自动多父失效消费者。新v2目前尚未接显式模块提取，下一步需逐项继承缺失状态和来源。

真实EPRU协议研究确认firstTicket保留创建逻辑时钟；263唯一文档超出现有256预算，另有NET/RULE_SELECTOR归一身份与类型缺口。本轮仅研究，不剥除字段、不伪造协同重放。摘要见[协议证据](../development/evidence/eda-r78-native-protocol.json)。本轮软件、真实数据和公开边界见[反馈](../progress/2026-12-10-EDA-R78.md)及[验收摘要](../development/evidence/eda-r78-enet-v2.json)。
