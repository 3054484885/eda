# SPICE 模型源词法清单 v1

本合同为 EDA-R16 的模型来源关联提供非执行消费者输入。唯一输出合同是 [spice-model-inventory-v1.schema.json](../../knowledge/schemas/spice-model-inventory-v1.schema.json)，实现入口为 [spice_model_inventory.py](../../scripts/spice_model_inventory.py) 的 `build_inventory(source_bytes, encoding)`。它没有新建对象库，不导入资料，也不启动求解器；归档必须由既有 JSON 基座入口完成。

## 输入、来源与预算

调用者必须明确给出 `utf-8` 或 `cp1252`。解码严格失败，不用 replacement 或猜测编码抹平原件差异。原始输入为 1 byte 至 2 MiB，最多 50000 个物理行，只接受 LF 或 CRLF；非文本控制字节、孤立续行和过大输入拒绝。每个物理/逻辑行最多 65536 字符，单个逻辑行最多 1024 个续行片段。最多 1024 个子电路、每个最多 256 个端口，全文件端口最多 8192 个；JSON 报告最多 32 MiB。该预算是程序内检查，不是 OS 资源沙箱。

输出保存原字节 SHA-256、字节长度、显式编码、物理行数，以及 parser 源文件与 Schema 的实际磁盘哈希。哈希是版本观察，不是发布者签名或自我认证；不能排除采样之间的变化，也不证明编译/执行环境完整。消费者应冻结实现和 Schema 后运行并复算。

源行从 1 开始。空行与 `*` 注释不成为逻辑语句，但原始文件仍保留它们。`+` 续行保留各个物理行号；`line_start..line_end` 覆盖整段原字节，包括中间注释及换行，`source_sha256` 对这段原字节求哈希。`text` 是去换行、去续行前缀后用单空格连接的词法视图，不能替代原件。`declaration`、`end`、调用 `span` 都引用同样的物理行及原字节哈希。

## 输出与语义边界

`subcircuits` 保留声明的原始名称、端口顺序与从 1 开始的 `ordinal`，把显式 `PARAMS:` 后的内容单独保留为 `parameters_text`。没有显式分界而混入赋值的声明会拒绝。子电路、同一子电路的端口和实例名称按大小写折叠检查重复；原始拼写不改写。嵌套、声明未关闭、孤立 `.ENDS` 或结束名称不匹配均拒绝，不能返回部分成功。

`calls` 从 X 实例提取节点顺序、子电路目标、显式参数文本和原行。只在目标声明存在且节点数量一致时标 `resolved`；这只表示词法目标与数量对应。目标未知保留 `unknown`，数量不符为 `arity-mismatch`，无法唯一拆分为 `unsupported`，不默认选取目标。迭代遍历检查自调用与多级循环，避免递归深度成为未控制的失败。没有检查模型表达式、参数值、器件电气节点或求解行为。

`lexical_body_reference` 仅观察端口名是否作为大小写折叠后的词法 token 出现在本体语句中。完整注释和分号尾部不计入；分号方言另产生复查项。token 可位于表达式、参数或设备实例名称，它不是电路连通性，也不证明端口有效建模。未出现时产生 `port-not-lexically-referenced`，不能填为 NC、零电流或可以忽略。模型端口名也不能直接当成物理封装引脚号。

`.MODEL`、`.PARAM`、`.FUNC` 只作为已识别类别保存，不解释其语义。常见 R/C/L/D/Q/M/E/F/G/H/V/I/S/W/K/B 设备前缀只代表类别观察，设备体未做完整 SPICE 语法检查。未知指令、设备前缀和子调用产生复查；外部 include/lib、control/shell、加密标记等产生拒绝诊断，绝不跟随、读取或执行。原文、参数、注释和模型内容都是数据。

`summary.inventory` 为 `complete`、`requires-review` 或 `rejected`，其中 complete 只表示本清单合同范围没有诊断。`execution=not-run`、`compatibility=unknown`、`engineering=unverified` 始终固定。编码、预算、结构歧义等无法安全构建清单的情况抛出 `ValueError`；消费者必须保留原件和失败日志，不制造空的成功清单。

## 命令行

在仓库根目录使用无 profile PowerShell，并在同一进程加载项目环境。输入和全新输出路径必须位于 D 盘，输出父目录先存在，不覆盖既有报告。

```powershell
. .\scripts\project-env.ps1
& .venv\Scripts\python.exe scripts/spice_model_inventory.py `
  --source D:/path/vendor-model.lib `
  --encoding cp1252 `
  --output D:/path/new-inventory.json
```

CLI 在写报告前再次读取有界输入并对比字节；返回单个 JSON 摘要。清单 complete/requires-review 退出 0，rejected 退出 1 且保存拒绝清单；输入/结构错误退出 1，在 stderr 返回错误 JSON。程序没有启动模型或 shell。退出 0 不是模型可以执行的许可。

## 研究与验证

DocEDA 的结构分层与 Hardware Descriptions 的保留源结构/修订思想支持将模型原件、词法结构和字段主张分别关联；这些论文不证明本 parser 对全部厂商 SPICE 方言正确。本模块是有界工程解析入口，不声称论文复现或仿真模型准确性。

本轮真实 TI LM317 源用 cp1252 明确解码，保留六个子电路及顶层四端口顺序，输出 `requires-review`。其中 `OUT_1` 在顶层本体没有词法引用；不因此认定它是物理 NC 或允许删端口。完整原件和运行报告留在私有 D 盘目录，不随代码分发。型号身份、模型修订、原工具和适用工况仍需分别从原件和数据手册绑定，不由文件名推断。

聚焦回归入口为 `python -m unittest discover -s tests -p test_spice_model_inventory.py -v`。覆盖精确字节/续行、编码失败、端口观察、大小写冲突、结构错误、外部控制与加密、未知语法、调用数量/循环、源与报告预算、Schema 状态边界及 CLI 拒绝覆盖；整仓和真实来源归档恢复由集成负责人另验。
