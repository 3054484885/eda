# ENET 来源约束的原理图模板 v1

EDA-R73增加可选的[原生源码加 ENET 包装](native-schematic-inventory-v1.md)，在本合同之外核对原生实例属性与所选 PART 的完整引脚标签。旧 v1 输入保持原语义；原生网络和跨源同工程身份不由标签相等推定。

EDA-R72，S05→S06、M2→M4 的接线增量。新入口把嘉立创专业版 `.enet 2.0.0` 的明确导出内容与显式绘图模板逐脚核对，再进入既有三文件工程生成器。它补足“来源网络证据没有被装配器消费”的缺口；不自动理解参考电路、选择器件或求解布局。

实现与运行时合同在 [schematic-enet-source.ts](../../adapters/jlceda/src/schematic-enet-source.ts)。输入及消费者同属一个 TypeScript 构建边界，不新增权威对象存储或另一份网表规范化器；直接复用既有 [ENET 解析](enet-normalization-v1.md) 和 [模板校验](schematic-source-v1.md)。

## 输入与检查

新 `kind=jlceda-enet-schematic-plan`、`schema_version=1`，顶层字段精确如下。可独立传给工程生成 CLI，也可放进 [模块装配](schematic-composition-v1.md) 的 `modules[].source`。

| 字段 | 含义 |
| --- | --- |
| `source_text` | 原始 ENET UTF8 内容对应的字符串，含原有 BOM、空格、CRLF；不超过 1 MiB |
| `source_sha256` | 对上述字符串编码为 UTF8 的字节计算 SHA256；仅绑定内容，不认证导出者或项目来源 |
| `drawing` | 完整既有 v1 原理图模板；坐标、符号图形和引脚电气类型由调用者明确提供 |
| `components` | 每个模板器件唯一对应一个源器件，不按相同位号或型号合并；可以选取导出的封闭子集 |

R84 将工程 CLI 整个输入文件预算扩为 16 MiB，以容纳嵌入的真实原生归档及 JSON 转义；本 v1 入口的 `source_text` 自身仍限制为 1 MiB。新原生/ENET v2 入口见 [v2 合同](schematic-enet-source-v2.md)。

每项映射字段是 `source_component`、`target_component`、`designator_property`、`value_property`。后两项是明确指定的原导出属性键，值必须分别与模板位号和值逐字相等。不自动解释属性键名或根据 MPN 推断 Value。跨实例新位号通过现有 `designators` 显式指定，来源属性不重写。

检查会保留源组件完整属性、引脚及 JSON Pointer，并要求：

1. 所选每个组件的全部导出脚号和名称与模板完整一致，包括前导零与空白；不省略裸焊盘。
2. 模板每个网名、引脚归属及成员数与来源一致；源导出的网络范围仅是该导出所报告的范围。
3. 所涉网络不能有未选器件，不能把边界对端悄悄删掉。不相关的其他源器件可以未选。
4. 空网名保持“导出未连接、意图未知”，本入口拒绝将它转成模板网络或 NC。单脚网络也不能通过既有完整模板限制。
5. 继续执行既有完整模板的几何连接、交叉、数量预算及精确身份检查；不引入第二个几何求解器。

输入错误在创建 `GeneratedSchematic` 输出目录前失败。项目 CLI 的 JSON 输出增加 `enet_source`；装配模式在每个 binding 中增加 `source_evidence`，可沿“源器件→模板器件→实例器件”追溯。源 pin-net 在加入显式跨模块 join 之前核对；join 是新设计决定，不宣称其与原导出相同。

## 运行

以下使用公开的**合成开发样例**，并非真实社区项目、厂商参考电路或可制造电源。输出父目录须存在，输出目录须未存在。所有操作从本检出根目录的无配置 PowerShell 执行：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
New-Item -ItemType Directory -Path .runtime/enet-drawing-demo -Force | Out-Null
node adapters/jlceda/build/schematic-project-cli.js --input D:/gptwork/eda-core/eda/examples/jlceda/schematic-enet-source-v1.json --output-dir D:/gptwork/eda-core/eda/.runtime/enet-drawing-demo/GeneratedSchematic
```

先在 `adapters/jlceda` 构建，测试也应以该包为工作目录；部分既有 CLI 测试按此解析 `build/` 路径。预期为候选工程、4 脚 native pin-net 对账，以及带来源哈希和 JSON Pointer 的核对报告。宿主打开、保存和重开仍为 `not-run`。

## 来源、基座与验收界限

这里接收原始 ENET 文本，**不调用基座 resolve，也不核对记录活跃状态、许可证或评测隔离**。需要从基座使用时，调用者先通过 [模块证据入口](../knowledge/enet-module-candidate-v1.md) 核对来源记录；本入口的哈希不能代替该过程，回执也不宣称已核验。后续须进一步接入活跃记录与完整工程来源链，才可作为端到端证据消费者验收。

引脚电气类型明确标作 `caller-declared-not-source-verified`。原导出的型号和封装属性在核对报告中保留，但现有生成器没有据此建立库资产/订货/焊盘适用性，仍 `Add into BOM=no`、`Convert to PCB=no`。不要把生成结果用于制造或宣称电路已验证。

本轮真实来源调查只找到历史宿主开发夹具，没有取得用户首例社区四层电源及其真实 ENET。软件反例与合成 CLI 实验只证明当前接线行为，真实来源复用、工程精确性、ERC/DRC、四层 PCB、BOM、仿真和制造继续待验。

DocEDA 的拓扑/原文分层、Hardware Descriptions 的精确身份保留提供组织动机；逐字比较和封闭选择是本项目工程规则，不是论文验证过的电路设计算法。没有新增模型运行、独立标注、BEIR 检索效果或 Lost in the Middle 位置实验。详见本轮反馈与规划/平台/赛题审计。
