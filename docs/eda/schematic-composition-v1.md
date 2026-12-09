# 显式原理图模块装配

EDA-R73支持 `modules[].source` 使用[原生源码加 ENET 包装](native-schematic-inventory-v1.md)，保留原生实例/引脚来源与最终装配映射。原生网络未知，跨源拓扑、宿主、电气和制造验证分别保留未验状态。

EDA-R72 扩展：`modules[].source` 也可使用 [ENET 来源约束模板](schematic-enet-source-v1.md)，逐脚核对原导出后再装配，来源身份保留在 `bindings[].source_evidence`。仍不自动识别模块或授权工程使用；以下 R71 合成装配与宿主限制保持。

EDA-R71，2026-12-10，进行中。此入口把多个可独立校验的显式模块模板，装配成现有 `SchematicSourcePlan`，由嘉立创专业版三文件生成器落盘并逐脚对账。它推进 S06 模块化原理图生成，不关闭 M4、真实宿主或完整赛题验收。

## 可运行结果

公开[开发输入](../../examples/jlceda/schematic-composition-v1.json)实例化同一模板两次。模板各含两个合成器件；装配后为4个器件、8个引脚、3个网络。调用者把两个局部 `MIDDLE` 网显式接成 `SHARED_MIDDLE`，两个局部 `RETURN` 网保持隔离。

从无 profile PowerShell 运行，输出父目录须预先存在，`GeneratedSchematic` 须不存在：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/schematic-project-cli.js --input "D:/gptwork/eda-core/eda/examples/jlceda/schematic-composition-v1.json" --output-dir "D:/your-existing-parent/GeneratedSchematic"
```

输出仍是 `GeneratedSchematic.eprj3`、`sch/Schematic1/Schematic1.ecfg`、`sch/Schematic1/P1.esch2`。CLI 的 `module_composition.bindings` 给出源实例/组件/局部网到目标组件/位号/网络的映射；`native_pin_net_comparison` 应为 `matching-candidate`、`pins=8`。全部宿主、电气和正式格式验证状态仍分别保留 `not-run`；命令不会启动嘉立创或修改用户原工程。

## 输入边界

新增精确 kind `jlceda-schematic-composition-plan`，`schema_version=1`。同一 TypeScript 构建内以运行时校验函数和导出的接口为边界，不另设存储或重复一套图求解器。

| 字段 | 语义 |
| --- | --- |
| namespace、title | 根工程命名空间与说明；非空、良构文本，各最多128个UTF-16代码单元 |
| unit、y_axis | 固定 `0.01inch` 与 `up`，不隐式换算 |
| modules | 1至16个实例，每个含 instance_id、完整source、translation、designators |
| instance_id | 唯一、非空、最多128；不是原厂器件身份或证据记录ID |
| source | 可被现有v1源码计划校验器独立接受的完整模板；保留符号、引脚及器件属性 |
| translation | 调用者给出的整数 `[dx,dy]`，各绝对值不超过1000000；不计算最优位置 |
| designators | 对模板每个component.id恰好一次的显式位号映射；不自动分配，不允许全图位号冲突 |
| joins | 0至256项；每项含唯一name、2至16个members及非空显式连接paths |
| members | 每项指定instance与局部net；一个join中每个实例只能贡献一个局部网，一个局部网最多加入一次 |
| paths | 调用者给出的全图坐标连接路径；与平移后的局部路径合并，仍须通过现有正交/连通/引脚归属检查 |

上述结构均拒绝多余或缺失字段。composition的实例名、join名、引用及位号等文本上限为128；旧source可接受较长文本，故不是所有合法旧source都保证可组合。CLI总输入仍限1MiB。

## 如何组合及核验

组件和符号身份使用 `JSON.stringify([instance_id, local_id])`，独立局部网使用相同元组编码，避免用斜杠/点拼接造成身份混淆。原始模板namespace保留在bindings中；目标原生UUID仍由既有生成器基于根namespace和目标身份产生。同一输入可重复生成相同结果；不承诺交换数组顺序后字节相同。

平移只改变器件实例坐标和局部导线路径。符号本体与符号引脚仍为局部坐标。不同实例即使都写 `GND`，也不会仅凭名称合并。

显式join会把成员网的全部引脚、已平移路径和给定连接路径合成一个目标Net，随后既有生成器输出一个WIRE。不是单纯改名，也不允许用一个名称掩盖几段不连通的电路。最终整图复用既有校验器，拒绝引脚重叠、跨网相交、碰到错误引脚、断开路径、同名网及聚合预算超限。没有新增布局、路由或通用几何求解算法；C++20计算核心的既有职责不变。

全部组合与整图预检在CLI创建输出目录之前完成。预检失败不产生工程目录；落盘中或落盘回读失败仍按原入口保留新目录供检查，不自动删除、覆盖或重试。旧v1输入仍走原输出结构，不追加module_composition。

落盘回读沿用[生成子集读取器](schematic-readback-v1.md)，从原生记录独立重建实例引脚、坐标、电气类型与网络，再与展开后的显式计划核对。它不独立验证调用者声明的模块功能、原始需求或适用性，也不保证图形外观和值属性完整正确。

## 当前验证与限制

本轮已实际生成上述合成工程并进行两种工具的父配置/图页严格预检。安装内工具两份通过；固定格式技能图页通过、父配置仍报 `SCHEMA_REQUIRED(folder)`。详情见[R71证据摘要](../development/evidence/eda-r71-module-composition.json)。R56/R57规则差异没有被修改或隐藏，不能宣称双严格或真实宿主通过。

本次复用既有基座归档完整三文件工程及诊断、备份恢复并比较字节。输入计划独立留档，诊断关联工程快照；现有快照合同不自动证明生成器对输入的完整派生血缘。开发实验的归档修订及结果见阶段反馈，旧存储记录没有手工改写。

首版只接受完整模板：每个局部网至少两个引脚、全部引脚显式有网且路径连通。单脚接口片段、NC、标签式全局连接、跨页、多部件符号、实例旋转/镜像都仍未支持。没有自动从社区工程切模块、自动补电路、自动选型或自动布局布线。

当前生成器继续给器件输出 `Add into BOM=no` 和 `Convert to PCB=no`，模板没有器件库/封装适用性证据，不能称为可采购BOM或可转PCB的电源模块。首个用户四层电源案例未确定；新版普通宿主全D盘方案仍待验证。

本轮是平台表示与装配工程。DocEDA的拓扑/原文分层及Hardware Descriptions的身份保留仅提供组织启发；它们没有验证本装配算法。没有新增MuaLLM检索、BEIR独立标签、Lost in the Middle位置实验或AI准确率结论。
