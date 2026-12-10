# 模块外围候选发现 v1

2026-12-10，EDA-R114，研发进行中。入口 `scripts/module_peripheral_candidates.py` 从重放过的完整嘉立创 ENET v2 中发现跨接显式网络对的外部器件，供后续图面/参考电路关联使用。它不改变种子选择，也不自动归档结果或创建工程。

输入 JSON 精确包含 `schema_version: 1`、`kind: enet-peripheral-discovery`、`candidate_record_id` 和 `net_pairs`。网络对为二元素字符串数组，最多32对；精确区分大小写，不修剪身份，反向重复和同名网络拒绝。两个网络都必须触及原候选的所选集合。**多种子时采用集合的联合网络，不保证两网触及同一器件**。字段形状与语义由入口的 `validate_plan` 单点验证；这是单模块诊断接口，未另建存储合同。

```powershell
. ./scripts/project-env.ps1
python scripts/module_peripheral_candidates.py --root 'D:/eda agent/knowledge' --plan 'D:/input/peripheral-plan.json' --output 'D:/output/private-peripherals.json'
```

在无 profile PowerShell 中运行；所有路径在 D 盘。输出必须在权威库目录外，已有文件不覆盖。默认要求来源活动；`--historical` 仅放宽修订状态，保留完整性、角色和评测隔离检查。读取先在同一验证作用域重建 candidate → report → raw，再扫描完整报告图；不只扫描截取候选。输出保留来源许可、原始属性、逐脚位置指针、未知属性、空网络及整个种子网络的外部连接。

`pair-only-export` 表示该器件全部已导出引脚均连接此网络对；有额外网络或空网则标 `additional-or-unconnected-pins`。前者也可能是负载、保护或远端去耦，不能从拓扑断言是电容、局部外围或电源模块成员。角色和工况保持 unknown，归属及功能完整性 not-established，设计使用 not-authorized。输入输出预算不是操作系统资源隔离；写出失败无事务回滚承诺。

## 实测与后续消费者

既有已见 OpenBattery U10 开发网表中，`+5V–GND` 得到 C9；`+3V3–GND` 得到17项，其中8项 pair-only：C11、C10、C7、C8、D8、C2、C6、C1。D8 与多个远端器件共同说明共享网络无法确定外围归属。这不是独立盲标、四层电源验收或模型识别成绩。

原库与 R113 的完整恢复库重算结果一致，实际 CLI 输出一致；本轮权威记录未增加，仍590条。本轮没有新备份写入或索引变更，使用既有恢复证据核对只读结果。全量与失败测试见 [R114反馈](../progress/2026-12-10-EDA-R114.md)。独立 AI 静态审查未见明确阻断，建议的旧版本拒绝及多种子反例已补定向测试；审查不是人审或宿主验收。

下一消费者需要原生图面定位、作者分组及同型号参考电路来解释归属，再关联电容参数、额定值、工况及布局约束。当前原生库清单尚不提供几何位置消费；不能用器件位号或名称编造位置/角色。DocEDA 结构关联与 MuaLLM 回源提供工程方向，本入口不是论文算法复现；没有新的 BEIR、Lost in the Middle 或 AI 准确率结论。C++设计/计算内核与TS宿主职责不变，此Python入口仅做来源证据候选分析。
