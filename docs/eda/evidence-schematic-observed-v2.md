# 真实 v2 来源接入既有持锁生成与归档

日期：2026-12-10，EDA-R85。沿用 [既有协议与运行方法](evidence-schematic-consumption-v1.md)，不新增存储、生成器或工作进程。来源引用显式采用 `schema_version=2`，由既有基座解析真实 native/ENET 后进入 R84 消费者，最后保存来源消费、三文件产物及生成回执。状态始终是候选。

## 唯一合同与兼容

共享合同仍为 [JSON Schema](../../knowledge/schemas/jlceda-evidence-schematic-v1.schema.json)。协议外壳与归档角色继续 v1；它们的来源计划增加显式 v2 分支。旧 v1 来源分支的字段和约束保持，不能隐式消费 v2 候选。v2 来源也不能消费 v1 候选。文件名中的 v1 表示协议版本，不意味着源格式只有 v1。

v2 来源引用包含 `schema_version`、`kind=jlceda-evidence-native-enet-source`、`native_record_id`、`candidate_record_id`、`drawing`、`enet_components`、`native_components`、`boundary_ports`。最后一项使用 [R84 边界合同](schematic-enet-source-v2.md)。单源与装配模块都通过同一分派，不能夹带内联源码绕过来源核验。

Python 独立重建模块候选并验证选集，与请求版本严格相等；逐条检查活跃修订、全部标准依赖、许可声明、评测隔离及对象完整性。边界几何与外部 peers 的业务核对仍由现有 TS v2 消费者执行；Python 的只读 resolve 成功不证明图形、连接、宿主或电气正确。

请求仍限 1 MiB。v1 源 ENET 仍限 1 MiB；v2 ENET 与原生各限 4 MiB。含 v2 的展开计划限 16 MiB，全 v1 展开计划仍限 1 MiB。TS worker 协议单行限 20 MiB、累计限 40 MiB，留出来源描述余量；生成产物、生成回执和 finish 仍用既有 4 MiB 限制。消费归档读取限 32 MiB。超限拒绝，不自动降采样或删来源内容。

## 实际证据与边界

真实 OpenBattery 固定 revision 的原生及 SCH ENET，通过同一个生产 CLI 完成持锁读取、生成、三文件字节核对和五条不可变归档。展开计划约 4.96 MB，实际跨越旧 1 MiB/4 MiB 边界。隔离库备份恢复后，消费回放和完整回执链相等，双索引与 doctor 通过，运行材料检索单元为零。

主基座实验使用原有真实原生记录及 R83 模块候选；没有复制隔离库来代替原有主基座，也没有手改权威对象。许可明确采用 allow-unknown 并保留未知 ENET 声明；此策略不认证复用或再分发权。原始电路、主基座记录、备份和私有回执不进入公开 Git。

R84 的严格父配置校验失败继续存在。本轮归档并不声称完整格式或工程验收通过；没有启动普通官方宿主，没有新增 ERC/DRC、完整电源模块、自动选型、PCB、BOM、制造或保锁改版验收。用户首选四层电源案例尚未确定，当前来源仅是研发输入。

DocEDA/Hardware Descriptions 的结构与来源分层启发被落实到现有消费链；精确版本、持锁协议和归档预算是工程决策。本轮没有新论文复现、模型准确率、BEIR 盲测或 MuaLLM 检索效果结论。
