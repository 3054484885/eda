# 原理图模块实例组装 v1

2026-12-12，MODULE-ASSEMBLY，M4 研发中。`adapters/jlceda/src/module-assembly.ts::assembleModuleConnectivity` 消费本次进程内 `compileModuleConnectivity` 结果，按显式映射组合 canonical connectivity 1.4。它是 TypeScript 应用编排的身份重映射，不是电路、布局或几何求解器；没有新增对象库或改写源记录。

## 输入合同

第一个参数是 1..32 个 `{id, candidate}` 模块实例。id 唯一；同一候选可复用多次，每个实例必须显式绑定同一目标工程和图页。第二参数以导出的 `AssemblyBindings` 接口为编译期合同，并执行运行时校验：

```json
{
  "schema_version": 1,
  "components": [
    {"moduleId":"left","componentId":"local-u","id":"left-u","ref":"U1","evidence":"明确实例映射依据"},
    {"moduleId":"right","componentId":"local-u","id":"right-u","ref":"U2","evidence":"明确实例映射依据"}
  ],
  "nets": [
    {"moduleId":"left","netId":"local-vcc","id":"shared-vcc","name":"VCC","evidence":"明确网络映射依据"},
    {"moduleId":"right","netId":"local-vcc","id":"shared-vcc","name":"VCC","evidence":"明确网络映射依据"}
  ],
  "joins": [{"id":"shared-vcc","evidence":"明确跨模块连接意图，仍需电气验证","members":[
    {"moduleId":"left","netId":"local-vcc"},
    {"moduleId":"right","netId":"local-vcc"}
  ]}]
}
```

每个源器件、每个源网络必须恰好映射一次；最多4096个器件、8192个源网络、16384个连接。器件目标ID和位号不得重复，位号为经典字母加正整数。目标网络名可以显式更名，但保留全部源名称与依据，禁止两个不同目标网络ID共享名称，避免后续宿主按名称误合并。

多个源网络映射同一目标网络时，必须有完整且唯一的 joins 成员集合；即使同属一个源模块也不能隐式短接。拒绝缺成员、多成员、重复成员、未知网络、单成员及多余 join。合网的目标名称必须一致。没有合网意图时，调用者为各实例指定不同目标网络名；不会自动猜测 GND、电源或总线是否相同。

## 输出与边界

输出 connectivity 保留完整器件引脚、NC/未连接状态及网络成员；仅重映射实例/位号/网络身份。provenance 深拷贝全部候选、源外部成员及显式映射，原候选不改写。模块原有 blockers 逐实例保留，另列组装电气相容、功能归属、几何、宿主持久化未验。

输入为同一应用内编译结果；没有对外部文件、模型响应或不可信 JSON 提供认证加载器。结构检查不能证明库身份、完整物理引脚、源网表当前修订、参考模块适用性或合网电气相容。输出不授权 Apply，不生成布局，不把源外部器件伪造成已放置目标器件。核心/外围归属仍需另外显式制定，不凭共享网络推断。

## 实验与证据

合成测试从源快照观察、C++端点计算、网表绑定和模块编译开始。覆盖重复模块实例独立网络、显式合网、完整性反例、源状态保持及身份冲突。实际固定哈希 EasyEDA v1.18.0 CLI 已接受组装后的 connectivity，完成离线 lib-layout/compose，产生2个器件位置及非空导线；该实验的库和几何为合成，不能作为宿主或真实图面验收。

真实开发源为固定 OpenBattery EPRU，SHA256 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`。重新读取源字节并计算端点后，将U5的8脚/8网络候选重复实例化：独立组装得到2实例、16网络、16连接；显式连接一个电源网后得到15网络、16连接；移除 join 声明则拒绝。源导出修订/新鲜度未认证，目标库UUID和工程为开发占位，未生成真实目标图面。

私有实验材料为 `.runtime/module-assembly-real-20261212/{assembly.json,receipt.json}`，报告SHA256 `e3155d48557d35c7204139e2a08457fcf3ed13fe47f2d10d267670a7dcb7b42b`，不随公开代码上传。

DocEDA启发源拓扑与目标实现分层；显式身份、名称作用域和join策略是本项目工程合同，不是论文已证明的模块自动组装算法。下一步仍需真实模型/目标库、模块相容性、核心外围约束、宿主绘图保存重载及四层PCB复用验证。
