# EDA-R4：当前原理图图页的器件与引脚观测

日期：2026-12-08。版本化 JSON 连接 TypeScript 宿主采集与 Python 独立消费。本合同提供工程理解的数据入口；不代表已完成模块识别、完整网表解释或自动设计。阶段实测状态见 [阶段反馈](../progress/2026-12-08-EDA-R4.md)。

## 采集对象与覆盖

请求必须明确指定会话、工程 UUID、图页 UUID 和精确 CLI 版本。适配器先运行 R2 新鲜工程树预检，核对固定方法的本机官方文档，然后最多发送一次固定只读调用。输入身份通过 JSON 参数传递，不拼入代码；不执行文档中的示例。

宿主连续采样两次。每次读取工程树与工程就绪、当前图页与图页就绪、当前图页普通器件 `part`、每个器件的属性和关联符号引脚，以及 `JLCEDA` 格式的网表原文；采样结束重新核对工程、图页和就绪状态。对象返回后立即复制，器件/引脚实例先通过固定 getter 投影为数据，再复制；不得直接序列化带方法的实例并据此声称属性齐全。

当前图页必须属于同次采样的工程树；UUID、类型、名称、父原理图身份必须一致。两份样本必须一致。这个检查是分次采样一致性，不是原子快照，无法发现所有 A→B→A 瞬时切换，也不证明保存到磁盘。

引脚读取选用器件实例的 `getAllPins()`。本机 `getAllPinsByPrimitiveId` 示例描述了可直接访问字段的纯数据对象，因此本合同不把两条路径的返回形态混用。类文档和返回类型匹配仍不能证明现场实例具备继承 getter；实际缺 getter 时保持 `incomplete`。

`getAll('part', false)` 只取当前图页普通器件。网络标识、端口、图框和层次模块图元不在这个器件列表内。工程树中的全部预期图页 UUID 与本次未观测图页分别输出；即便工程只有一页，也不把整个工程的网络、物理引脚或电气覆盖升级为完成。本机官方文档明确说明 `getAll(..., true)` 不主动加载未打开图页，本适配器不使用它冒充全页采集。

## JSON 解释与未知

- [载荷 Schema](../../knowledge/schemas/jlceda-schematic-payload-v1.schema.json)定义双样本、当前图页、器件、引脚及网表原文；[报告 Schema](../../knowledge/schemas/jlceda-schematic-observation-v1.schema.json)定义请求、R2 预检、方法文档、调用原文、摘要与错误。
- 器件 primitive ID 在本图页内唯一；引脚 primitive ID 在所属器件内唯一。位号可以因多部件器件重复，引脚编号可以因堆叠引脚重复，不能因此静默去重、合并或丢脚。编号作为字符串保留，`01` 不转成 `1`。
- 位号、名称、唯一 ID、制造商编号、子部件、符号和封装允许未知。可选 getter 返回 `undefined` 显式存为 `null`；已返回的空字符串原样保留。制造商编号仅为宿主原值，未据此认证采购 MPN 或封装匹配。
- `no_connected` 的 `null`、`false`、`true` 含义分别为未知、宿主返回无非连接标识、宿主返回有非连接标识。不能把 `null` 或 `false` 当作引脚连接有效，也不能把 `true` 当作已核验电气隔离。缺少 getter 与未知值分开，前者拒绝本次采集。
- `pins` 表示宿主返回的关联符号引脚，不等于已核验封装全部物理焊盘；本阶段没有 pin-pad 对账。
- 网表作为原始字符串保留，空字符串标 `unavailable`，非空标 `captured-unparsed`。不根据非空文本声称网络解析成功；不将 `components[].pins` 误当顶层 `nets`，不自行补网络范围、跨页连接、悬空或 NC。当前 `SCH_Netlist.getNetlist` 已被本机文档标记为弃用，后续迁移需验证 `SCH_ManufactureData.getNetlistFile` 的实际返回和文件读取边界。

## 运行与消费

实际工程应先由用户明确选择，图页处于当前焦点并就绪。以下身份为占位符，需替换为探测到的实际值。所有项目可控输出在 D 盘，输出路径独占创建，不覆盖旧报告。

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/schematic-cli.js --cli "D:/Program Files/lceda-pro/lceda-pro.exe" --output "D:/gptwork/eda-core/eda/.runtime/new-schematic.json" --session "实际sessionId" --project-uuid "实际工程UUID" --page-uuid "实际图页UUID" --cli-version "实际精确版本"
./.venv/Scripts/python.exe -O scripts/verify_jlceda_schematic.py --report .runtime/new-schematic.json
./.venv/Scripts/python.exe -O scripts/verify_jlceda_schematic_roundtrip.py --report .runtime/new-schematic.json --run-dir .runtime/new-schematic-restore
```

断连、焦点/身份变化、接口缺失或超时停止，不自动重试。`incomplete` 报告通过独立校验只说明失败记录一致，不表示读取成功。校验器不执行报告源码，不将模型/来源内容用作命令。

归档恢复复用既有 `knowledge/objects`、版本化 `records`、`pipeline-run` 和模板派生关系，保持字节和原观测状态；诊断报告不进入搜索。恢复成功不证明宿主工程可保存、重载或通过 ERC/DRC。原始工程、报告、对象、备份和本地日志不自动公开。

## 研究关系与后续验收

本包借鉴 DocEDA 和 Hardware Descriptions 的结构、身份、出处与派生分离，属于工程数据入口，未复现论文的模型和识别结果。它不改变 MuaLLM 的多模态理解、BEIR 的独立相关性标签、Lost in the Middle 的证据位置实验状态。

后续仍需现场核验实例返回形态、完整图页覆盖和网表实际格式，建立器件/子部件/引脚/网络的身份映射，再做原工程模块识别与 pin-pad 对账。实际四层电源、网络和封装完整性、ERC/DRC、模拟仿真与保存重载均须各自提供验收证据。
