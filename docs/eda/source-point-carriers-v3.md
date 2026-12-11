# 零长度LINE的点状候选与端点合同v3

日期：2026-12-12。SOURCE-POINTS，M2/M4进行中。

## 为什么单独建模

前版真实工程17条零长度LINE被排除，28个PIN因此无几何命中。原记录仍属于WIRE并有GND/+3V3等NET属性，不能无条件丢弃，也不能擅自把它们扩为普通线段。本包将坐标相等且其余支持条件通过的LINE表示为point-carrier-candidate，保留原LINE、WIRE、坐标轴、来源行与NET主张。不推导其电气作用域或工程正确性。

## 跨语言合同

endpoint-request-v3在v2外增加必需points，每项为id/group/point/axis。segments仍要求起终点不同，零长度只能走points；v1/v2行为不扩展。C++分别归一Y轴并比较PIN位置与点坐标，结果每行新增必需point_hits，引用point_id/group，不混入endpoint_hits或interior_hits。实例PIN位置仍是候选语义。

segments与points合计不超过4096，二者ID共享唯一空间；PIN不超过4096。所有三类命中共享65536上限，恰好上限允许，超出整体失败。保持4MiB输入、深度24、ID512字节、坐标边界、重复键拒绝和既有CLI超时/输出限制。TS返回校验按版本拒绝缺字段、未知点引用、重复点、错误组及超额。调用显式指定的内核并记录SHA256，v3报告不改写历史v2报告。

## 实际结果

沿用固定openbattery-hub源与图页，身份见source-endpoints-v2.md。125实例、312PIN、295普通线段及17个点状候选均进入支持集合。302个PIN有几何命中，278次普通端点命中、28次点命中、0次内部命中；剩余10PIN无命中，均有实例NO_CONNECT声明，带NC的PIN没有命中。这不证明NC或电气正确。

历史同仓库导出的236个唯一号码候选对照：196项恰好一条非空NET声明相等、30项缺失或多条声明、10项无命中，0项不同非空声明。重复相同声明仍算多条，不静默去重。历史导出不保证与源码同次保存，身份/号码亦只是候选，因此这些计数不能叫准确率或宿主验证。

私有报告.runtime/same-project-analysis-20261212/endpoints-points-v3.json及points-v3-research.json，输入未修改，新报告未入库。原工程和完整数据不随公开代码发布。

## 测试与剩余能力

原生黑盒验证点轴翻转、近点不命中、点与线段同时命中仍分类、跨类型重复ID/错误轴/布尔坐标/v2带points拒绝，以及三类共享命中预算的边界。Node覆盖源记录分类、悬空WIRE不形成点、严格返回引用和既有输入保护。开发反例不构成独立标注。

下一步核查WIRE组连续性、跨组交点/标签作用域、NET空值与冲突，形成来源可追溯的连接候选后推进功能模块与PCB对应。没有自动功能识别、模块复制、宿主保存重开、ERC/DRC或四层制造闭环验收。

这是确定性几何接入，DocEDA/Hardware Descriptions提供结构来源分离启发，不证明点状电气语义；MuaLLM、BEIR、Lost in the Middle实验另行验证。本包没有取得有效独立AI审查或人工工程验收。

进一步将同一PIN命中同一WIRE的重复引用按WIRE身份去重，保留每条不同ATTR来源，对照结果为198项非空NET相等、25项无NET属性、3项空名、10项无命中、0不同非空声明。此前196/30/10是逐几何命中展开属性的计数，未丢弃；两种统计不混称网络准确率。私有证据points-group-claim-research.json。

历史网表候选投影覆盖170个WIRE，未出现单WIRE被这些候选投影为多个不同非空导出网络的情况；未匹配实例/引脚不在该检查覆盖内。私有证据wire-group-partition-research.json。
