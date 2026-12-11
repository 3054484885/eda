# 原生 DEVICE 与实例声明核查

日期：2026-12-12。M2/M4 进行中。入口 `source-project-cli` / `source-bundle-cli --analysis devices`，其余输入与D盘输出限制沿用来源读取入口。

本包保留 DEVICE META.attributes 的 Symbol/Footprint 原声明及原行号/字段指针，分别与实例的显式声明比较。缺失、空串、null、歧义及冲突均不继承库值。`pinSwap`、`pinSwapInfo`、`pinMap` 只报告来源是否提供及原值；不解释为运行时映射，缺失不等于false。其他字段仍在完整原始observation中，不宣称这三个键穷尽所有格式。

号码观察仅使用实例显式选择的符号part和封装，不自动选择库默认、其他part、备选符号或封装。同号不是电气映射；重复号码、未知号码和孤立引脚分别保留。该入口按单实例比较，不跨SCH/PCB补全身份；因此真实样本0组同实例pin/pad同号不能解释为没有可对应引脚。

真实OpenBattery原源SHA256 61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab：92个DEVICE文档均只有META，未发现独立pin-map。192实例（125 SCH、67 PCB）均找到DEVICE元数据；4个SCH实例的显式Symbol与DEVICE Symbol不同；192实例至少一侧引用未知。交换控制字段均未提供，状态保持unknown。4项冲突位于原行11037、11044、11051、11058。这些是来源声明差异，未认证为设计错误。

格式依据为项目本地easyeda-format的 DEVICE/meta.md、PCB/component.md、SCH_PAGE/component.md；未进行本轮在线版本核验。META自由属性不是独立pin-map的权威说明，不能通过相同号码构造verified映射。DocEDA/Hardware Descriptions启发结构/来源分层；本轮无论文模型复现、识别准确率、独立标签或仿真。

AI审查发现单侧重复号码曾先标单侧缺失，已修正为先保留重复歧义并加双侧反例。真实3组改标ambiguous-number：原行14686号码41有9个焊盘，原行14797号码10及9各有2个焊盘。封装同号多焊盘可能合法，本分类仅表示无法据此确定一对一映射，不认定设计错误。总体统计不变。

没有修改原工程，未生成EDA源码；没有宿主写入/保存重开、实体导线、铜连通、模块适用性、ERC/DRC或工程验收。最终完整诊断仅D盘私有.runtime/same-project-analysis-20261212/devices-final.json（SHA256 d38da2a143143593cb5998c5224a1ab3b8241997bb87f2524b1e4dce97d11b05）；尚未正式入库，本轮不覆盖上一包归档的旧报告。
