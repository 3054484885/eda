# 已映射模块的网络分组比较 v1

2026-12-10，EDA-R116，进行中。目标是让开源模块与参考电路的复用链路具备一个实际比较消费者。Python读取既有不可变ENET v2候选与完整来源链；C++20比较明确映射后的引脚网络分组。没有新建证据库，也不以原生位置声明推断模块归属。

## 算法和可观察边界

计划合同为`module-topology-plan-v1.schema.json`。调用方选定两个已归档的候选记录，并给出逐器件、逐引脚的一一映射；双方所选候选的全部器件及全部引脚必须覆盖，不允许仅比较有利的引脚子集。完整候选仍保留选中器件触及网络的外部fanout，但外部器件不参与本次分组等价计算。映射是调用方声明，当前不自动识别器件、引脚功能或参考电路图片。

固定C++内核接受`net-partition-request-v1.schema.json`，输出`net-partition-result-v1.schema.json`。对双方均有非空网络的映射端点，比较两两“是否同网”的关系：参考同网而目标多网形成split；目标同网而参考多网形成merged。实现按网络聚合，避免产生平方规模的端点对输出。网络可整体改名，名称字面不同不构成冲突。没有分裂/合并且全部连接已知为equal；存在未连接导出项为unresolved；已知部分发现分裂/合并则different并同时保留未知项。

ENET空网络只转为null参与未知覆盖统计，不解释为意图NC。比较无法识别保持分组不变的引脚功能互换，例如只有两个独立网络的器件交换引脚；不能替代逐脚功能核验。equal也不证明MPN、参数、封装、引脚物理映射、外围归属、工况、时序、布局、网络实际电气连续性或功能等效。所有结果保持design_use=not-authorized和electrical_verification=not-run。

## 运行

在无profile PowerShell中：

```powershell
. ./scripts/project-env.ps1
./core/netpartition/build.ps1
python scripts/module_topology_compare.py --root 'D:/eda agent/knowledge' --plan 'D:/input/topology-plan.json' --output 'D:/output/topology-result.json'
```

计划包含schema_version=1、kind=module-topology-comparison、reference_record_id、target_record_id及components。每项指定reference_component_id、target_component_id、pins；pins每项指定reference_pin_id和target_pin_id。CLI输出必须位于权威库外且不存在。`--historical`允许失效修订，仍拒绝评测材料及其依赖。来源许可证分别保留，不因拓扑相同授予复制授权。输入和项目临时/构建文件仅在D盘；没有宿主写入。

内核严格拒绝重复JSON键、重复端点、布尔/小数版本、超深JSON、非法UTF-8和预算越界；最多512映射端点、4MiB请求。Python前后核对固定可执行文件、合同和消费者指纹。固定实现重放、Schema及哈希都不构成独立语义证明。子进程PIPE会先收集输出再检查大小，预算和超时不构成OS内存隔离；输出无事务恢复承诺。

## 验证与后续

测试包括网络改名、漏脚/重复映射、split/merged、unknown、独立两两关系随机基线、版本/重复键/预算拒绝、失效来源、评测排除、实现指纹变化、恢复和实际CLI输出保护。真实开发输入使用既有OpenBattery U10四脚进行自比较与故意错误的引脚映射，后者将输出TAB与VIN映射互换，检测到分裂和合并。它不是独立参考电路验证、自动模块识别或模型准确率。具体计数、日志指纹及失败范围见[R116反馈](../progress/2026-12-10-EDA-R116.md)。

DocEDA的文档与拓扑分层、MuaLLM回源是工程启发；本轮没有复现论文拓扑识别算法，没有运行模型、BEIR盲标或Lost in the Middle实验。下一步应把厂家参考电路和开源作者模块边界转换为带原文/图像锚点的候选，提供真实跨来源比较；继续逐脚身份、器件参数/工况与仿真验证，才能判断可复用性。
