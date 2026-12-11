# 来源WIRE与引脚接触候选 v1

日期：2026-12-12，SOURCE-CONTACTS，M2/M4进行中。

## 作用

把现有C++几何结果变成有来源的引脚—WIRE二部关联，为后续模块边界、端口和原理图复用提供输入。复用prepareSourceEndpoints结果与严格返回校验，不读外来JSON报告当可信工程，不新建源解析器、不在TS重复计算几何。

每个PIN保留实例/模板来源、原号码声明、几何支持状态、坐标、NC来源声明与issues。同一PIN对同一WIRE的多个端点/内部/点命中只生成一条关联，hits数组逐条保留类型、几何ID和来源。不同WIRE即便网络名相同也不合并。

每个WIRE保留组来源、全部NET属性、几何成员及支持覆盖、关联PIN和每PIN命中数。NET状态分别为missing、empty、single-nonempty-claim、repeated-equal-claims、conflicting-claims、invalid-claim；仅单条非空字符串提供value，其他状态保留原claims不补名字。重复相同声明也不折叠为单条证据。

同名分组same_name_groups仅按单条非空来源声明建审查索引，scope=unknown、merge=not-applied。它不建立全局电气等价，不把相同字面NET变为同一网络。没有接触不转NC；NC与接触并存标declaration-and-contact-coexist，包含no/false/null等原值时也只是声明存在，不直接判定设计错误。

几何不支持PIN与没有几何接触PIN分别统计。WIRE无成员、部分成员不支持、全成员受支持分别报告；all-members-supported不代表组内连续、电气正确或宿主读入成功。

## 接入与实验

source-endpoints-cli在已有D盘路径、源/内核指纹、原生返回校验之后生成contacts，并随同原始preparation/result输出；没有额外写原件或改库。当前只覆盖显式选择图页，不推断跨页、总线、网络端口或PCB对应。

固定真实源和图页同source-endpoints-v2.md：312PIN、176WIRE、302条唯一PIN-WIRE关联，10PIN无接触、0不支持PIN、0多WIRE的PIN、0 NC声明与接触并存、0部分支持WIRE。176WIRE全部至少关联一个PIN。NET为160单条非空、15缺失、1空；48个名称在多个独立WIRE出现。私有报告.runtime/same-project-analysis-20261212/contacts-v1.json，新报告尚未入库。

这些计数不证明网络连通或原理图正确。测试覆盖一WIRE多命中去重、同名不同组不合并、多组命中、NC与接触并存、无命中不转NC、NET缺失/空/重复/冲突/无效、部分几何与unsupported PIN，以及实际CLI报告中的来源引用。成功路径仍是离线源解析与本地C++计算，没有宿主保存重开或ERC/DRC。

## 方法和后续

DocEDA/Hardware Descriptions的结构、拓扑与来源分离为设计启发，本包不复现其识别效果；MuaLLM、BEIR、Lost in the Middle的检索/上下文实验另验。没有独立人审或有效独立AI复审。

下一步增加WIRE几何连续性与跨组交点诊断，明确标签/端口作用域，再与固定同源导出网表作差异定位。只有这些边界可靠后，才能把该关联用于自动模块提取、可编辑原理图生成与PCB布局迁移。

后续私有研究：按轴对齐闭集相交做组内连通分量，176组均为单分量，跨组相交30对；分类见cross-wire-research.json。该脚本是开发观察，未集成正式C++内核，不作为结点/电气验收，不能将跨组相交自动短接。

30对跨组相交全部为线段内部交叉（没有端点参与）；按单条非空NET来源比较的计数为{"different-names": 18, "name-unknown": 12}。它进一步说明几何交叉不能作为自动合并依据；标签作用域仍未证明。
