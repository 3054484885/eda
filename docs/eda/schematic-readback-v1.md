# 原生源码的逐脚网络重建与输入对账

EDA-R59，M4/S06前置能力，进行中。目标消费者是嘉立创专业版三文件工程生成CLI：写入完成并通过目录身份检查后，重新读取磁盘`P1.esch2`，从原生记录重建实例引脚与导线接触网络，再与显式输入逐项比较。它不是宿主回读或ERC；完整许愿式硬件目标保持原范围。

## 输入、输出与失败

`readNativeSchematicPins(source)`只接受本生成器支持的LF、正交线、y向上、单图页、单部件符号、实例零旋转、无镜像子集。输入最多4MiB、20000条记录、1024个实例引脚、256个网络组、2048条线；不支持的记录/坐标/姿态、缺失或重复属性、重复身份、非规范类型、断开的网络、网络相交、未接引脚、孤立导线均拒绝，不推断NC或空网。它不是通用专业版源码解析器，日志重放、跨页、标签连接、总线、网络端口、实例旋转和其他宿主保存形式须后续版本支持。

输出逐脚包含designator、number、name、electrical_type、x、y、net。重建通过原生COMPONENT的Symbol/PART、PIN及ATTR定位实例引脚，通过WIRE/LINE/NET和坐标接触判断连接，不调用生成器或复用生成器内存atoms、哈希ID公式。解析JSON使用已有重复键/不安全数值拒绝接口，原文永远不执行。类型集合独立列出本机规范值，固定字面量测试核对结果。

`compareNativeSchematicToPlan(source,plan)`以既有输入校验器验证显式计划，派生预期逐脚元组，再比较重建结果。成功仅返回`matching-candidate`与引脚数量，host/electrical均为not-run；任何不一致抛错。工程CLI落盘后调用该检查，失败保留新目录，不自动修复、覆盖或重试。输出JSON增加`native_pin_net_comparison`，原字段语义不变。此检查不测元件功能、器件/封装适用性、阻抗、导线宽度、pin-pad、BOM、PCB或制造文件。

## 验证与平台边界

冻结示例应重建X1.1→RETURN、X1.2→MIDDLE、X2.1→MIDDLE、X2.2→RETURN。反例改网络名、引脚名/号/类型、位号、姿态、连接端点、引用或ticket，不能仍报告匹配。它提供未来宿主导出对账的预期模型，当前不能声称已接受宿主导出。

本轮新鲜CLI诊断connected=false、会话列表为空，进程查询无lceda/easyeda进程。本机普通模式从Documents推导hr，从home/AppData/Local推导缓存根；embed目录不替代正常宿主，未启动GUI。私有诊断与静态摘要在D盘`.runtime/r59`。R56双严格门槛仍未过，R57字段差异不篡改；本轮不靠新增检查器宣布原工程验收通过。

本实现属于平台表示与可复验工程决定。DocEDA表示分层、Hardware Descriptions精确身份启发了输入/原生观测区分，但本轮没有复现模型算法；MuaLLM、BEIR、Lost in the Middle的研究实验仍保留原验收。运行回归及实际生成结果以阶段报告和机器摘要为准。
