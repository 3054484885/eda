# WIRE几何连续性与跨组交叉 v4

日期：2026-12-12，SOURCE-WIRE-GEOMETRY，M2/M4进行中。

## 算法与边界

endpoint-request-v4沿用v3 pins/segments/points字段，增加严格轴对齐线段要求；v1-v3保持旧行为。C++先完成既有引脚变换/接触，再把普通线段和点统一为轴对齐闭集，逐对求两个坐标区间的交集。两个闭集相交且group相同则并入组内并查集；不同group仅输出交叉观察，不合并。

输出wire_geometry.groups按来源group给出所有几何ID的完整分区components。组内分量表示所支持闭集的几何连接，不证明编辑器电气连续性或结点语义。没有支持几何的WIRE不出现在原生groups中，TS保留原WIRE并用null表示未计算，不能伪造空分量已验证。

跨组交集为单点时，按交点是否为两对象端点分类endpoint-endpoint、endpoint-interior、interior-crossing；交集有长度则为collinear-overlap。点对象两个端点相同，参与分类。bounds为Y向上坐标的闭区间左下/右上角。不输出电气junction=true，也不按名字合并。

成员合计4096，PIN4096，输入4MiB，交叉对总数65536，超限整体拒绝；既有引脚命中65536上限独立保留。两两比较最坏O(n²)，在固定上限内；同组相交边不展开输出，只保留分量，避免密集组产生平方输出。整数坐标与区间比较不做浮点容差。v4拒绝对角线而不声称其包围盒交叠就是交叉。

## TS来源接入

返回校验要求groups覆盖每个支持几何恰好一次、组身份准确、非空分量；跨组对要求不同组、有效成员/组引用、允许类型、坐标边界及唯一无序对。此层验证传输与引用，不重复几何重算，也不证明没有遗漏交叉。几何正确性需黑盒对照及宿主验收。

source-contacts为WIRE加入geometric_components，为交叉附两侧原LINE来源，状态electrical_junction=not-inferred。partial覆盖状态继续独立保留；受支持子集的分量不能升级为全WIRE完整性证明。

## 验证

真实固定源/页同source-endpoints-v2.md，报告.runtime/same-project-analysis-20261212/wire-geometry-v4.json。176个有支持几何的组均为一个分量，30跨组对均为interior-crossing；与此前独立Python开发研究的组分量和交叉类别一致。302条PIN-WIRE关联及306次几何接触未改变。全部为当前样例开发验证。

原生反例包含同组断开几何、同点归组、端点-端点、端点-内部、内部交叉、共线重叠、对角线v4拒绝/v3保持旧行为、交叉对预算拒绝。Node包含分区漏成员/重复成员/空分量、错组/未知ID/重复对/错误类别及反向bounds拒绝，实际CLI回读v4分量。

没有有效独立AI复审或人审，原始工程及完整报告不公开，新报告未入证据库。原件和历史报告不变，D盘项目输出边界保持。

## 研究与后续

这是确定性几何与来源工程。DocEDA/Hardware Descriptions启发拓扑与来源分离，不证明本算法的宿主电气语义。MuaLLM、BEIR、Lost in the Middle检索和上下文实验仍单独验证。

下一步核查Name/Global Net Name/NET及标签/端口作用域，与同源网表定位差异；形成可审查网络/模块边界后推进原理图复制、PCB布局迁移、宿主保存重开、ERC/DRC。当前仍没有完整自动设计和四层制造闭环验收。

根补充不同算法开发对照：95个小整数几何对象逐格点枚举，89个跨组交集及全部组内分量与原生输出完全一致；真实分量和30对交叉bounds也与先前研究逐项相等。私有wire-geometry-integrity.json。这是实现者的开发核查，非独立人审或宿主电气验证。

标签后续预查：125实例均存在Name属性，其中121为null、4为空；64个Global Net Name属性均为null。属性存在不表示有名字，当前样例不能靠这些默认属性推断标签作用域。私有label-scope-research.json，后续需要更多具有非空端口/标签的工程和宿主对照。
