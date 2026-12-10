# 外围候选与原生图面声明关联 v1

2026-12-10，EDA-R115，进行中。TypeScript 观测器 `native-component-placement.ts` 读取静态原生 SCH_PAGE 的 COMPONENT 声明；Python `module_placement_context.py` 在既有验证作用域内，关联 R114 的完整 ENET 外围候选。

位置不是已验证几何。每项分别保存 x、y、rotation、isMirror、groupId、locked、partId 的原始值及 missing/null/reported 状态，含零、false、空字符串或异常类型；没有单位转换、镜像/旋转合成、距离排序或分组推断。原始字节定位、属性及删除器件保留；坐标单位/坐标框架为 unknown。库存解释器要求 live COMPONENT 有合法 partId；不因本入口保留 missing 状态就放宽其原有身份规则。

跨源只比较显式页中 Unique ID 的精确值与导出 component ID。零匹配为 missing，多匹配为 ambiguous，唯一匹配也仅 unique-id-candidate。完整原生页和所选网对完整 fanout 保留；不按位号、名称、坐标或第一项替代。两源许可分别返回，未合并许可。来源由调用者显式选定，唯一 ID 匹配不证明同一工程修订、同步或功能归属。

## 调用

计划精确含 `schema_version: 1`、`kind: module-placement-context`、`peripheral_plan`（R114原计划对象）、`source_record_id`（原生字节记录）和 `page_uuid`。验证位于同一Python模块；未另建权威存储或包合同。

```powershell
. ./scripts/project-env.ps1
npm --prefix adapters/jlceda run build
python scripts/module_placement_context.py --root 'D:/eda agent/knowledge' --plan 'D:/input/placement-plan.json' --output 'D:/output/private-placement.json'
```

使用无 profile PowerShell。输入、临时及输出均在D；CLI拒绝权威库内输出和覆盖。`--historical`只放宽活动修订，不绕过评测隔离、对象/依赖验证。固定构建JS、解释器、Unicode配置及Node二进制指纹在调用前后核对；这是同实现重放，不是独立语义证明。预算不提供OS级内存隔离，输出失败无事务回滚承诺。

## 实测与范围

既有OpenBattery开发输入中，种子U10及外围候选去重后19个导出ID，在指定原生页125个live组件中均找到唯一声明匹配。原库、R113完整恢复库和实际CLI结果一致；590权威记录无新增，索引未变。本轮不新建完整备份，使用既有恢复库检查只读结果。原生数据、完整结果及运行日志留在D盘私有目录，不自动发布。

合成反例涵盖null/缺失/false/零、删除、错误页、重复Unique ID、版本/计划错误、失效来源、评测隔离、指纹变化、备份恢复及CLI输出保护。TS全套首次从仓库根启动失败，因为部分既有测试依赖适配器工作目录；实际通过范围以[反馈](../progress/2026-12-10-EDA-R115.md)最终日志为准。

没有推理模型、宿主打开/保存/重开、四层电源、布局或仿真验收。没有外围归属、原生单位、图面坐标语义或工程同步准确率。DocEDA结构关联、MuaLLM回源为工程启发，非论文算法复现；BEIR独立盲标及Lost in the Middle实验未在本轮执行。后续应结合参考电路、作者标注与实际宿主几何，建立外围归属证据，并继续器件工况、性能及制造验证。
