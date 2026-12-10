# 原理图v3与PCB身份、编号对照

EDA-R99，2026-12-10。消费者是开源模块复用中的同源逐脚检查；不推断网络拓扑，不授权生成。输入为原始SCH/PCB文本和精确页/板UUID，来源完整快照由既有记录链在外层约束，文本接口本身不能认证两输入属于同一工程。

## 显式原理图v3

`inspectNativeSchematicV3`重用v2活对象提取算法，但使用静态v3解析并在内部形成活对象视图。完整documents与带文档UUID的deleted_records保留原始载荷、行号、字节定位；源文本不删行、不重编码再送解析。缺失属性继续unknown，删除属性的旧parent/key无法从空载荷还原，不声称理解删除意图。记录唯一性仍由静态v3约束，协作历史不回放。

删除PART/PIN/COMPONENT不再出现在活对象清单；引用已删PART仍拒绝，引用缺失SYMBOL则unknown。活ATTR若没有活owner，在v3中进入未解析属性清单而非静默消失；不因ID包含分隔符而强行认定实例脚。旧v2输出形状和拒绝删除记录行为保持。

## 对照入口

`compareNativeSchPcb`输出schema_version:1、kind:jlceda-native-sch-pcb-correspondence；选择的SCH_PAGE与PCB必须存在。以唯一非空字符串Unique ID精确分组；PCB来自COMPONENT.attrs，原理图来自单一直接属性。缺失或重复身份不以位号/名称替代。位号和Device属性只作一致性检查，缺失、重复、不同均保留。非PART图纸符号单独列出，不参与物理脚候选。

对唯一身份对照，逐字符串脚号联合符号PIN与PCB精确封装覆盖的活PAD。01不等于1；重复/未知编号、仅一侧编号、有效引脚覆盖属性、符号未解析、封装覆盖缺口均扣留完整候选。每脚保留符号原定位和PCB封装/网络声明定位。非零网络名仍只是PCB声明，不证明原理图网络归属。pad-only包括裸焊盘，不能因原理图没有符号脚而忽略或当NC。

状态identity-and-number-candidate只表示本合同无缺口，不是物理映射认证。全报告固定project_synchronization:unknown、schematic_network_membership:unknown、physical_pin_correspondence:not-proven、copper_connectivity:not-verified、host_verification:not-run、design_use:not-authorized。所有缺口继续可见。

合同依据为既有原生格式身份及R97/R98；DocEDA/Hardware Descriptions仅启发证据/派生表示分离，本轮为工程接入。无论文拓扑恢复算法、模型/检索实验或准确率结论。真实双层SHTC3是已见开发输入，非正式四层电源或盲测。

固定官方tm-symbol.json说明20为SHEET_SYMBOL图纸符号，不能称为无电气图框或推断无网络作用。本版将它列为withheld_schematic_symbols，仅扣留物理脚对照，不证明全原理图覆盖。其他未知类型继续保留并报告unsupported-symbol-kind。

格式资料来源见[R78固定来源](../development/evidence/eda-r78-native-protocol.json)，本地tm-symbol.json SHA-256为`0de502a5327e806dcce5f3463bedfe4c2657ab7e5e38e7b4f1137d30b0edb1dd`。本轮未重新联网确认格式变动。

## 实际开发输入

SCH SHA-256为`c969826958418b65ff4593378241af1301af8dd26aedfea13cb07afc2be17cb0`，PCB为`471c8aa2f26724396a8d79a7edd8da2375426b3dfcf957df8149d8144bcae80b`，两成员基座记录共用同一完整快照父记录。SCH v3读取5组件及5条删除属性；4个PART组件得到11脚身份/编号候选，1个type20图纸符号扣留物理对照。未证明任何SCH网络归属。

实际Python优化模式脚本从原文重建并核对身份、Device/位号、脚号/焊盘集合、源定位和删除记录；这是实际输入交叉检查，非通用完整报告验证器。报告按pipeline-run/unverified、unknown许可归档；字段分类修正另存新修订，旧记录未覆盖。5条记录实际备份恢复字节一致，恢复后编译CLI结果相同；主库578记录5932单元doctor通过。真实源和完整报告不公开。

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
node adapters/jlceda/build/native-sch-pcb-correspondence-cli.js --schematic D:/path/source.esch2 --pcb D:/path/source.epcb2 --page-uuid <exact-page-id> --pcb-uuid <exact-pcb-id> --output D:/path/new-comparison.json
```
