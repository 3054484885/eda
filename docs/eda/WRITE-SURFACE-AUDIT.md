# 嘉立创 EDA 写入面审计

日期：2026-12-13

范围：审计 `adapters/jlceda` 当前会话、宿主调用和 CLI 代码，判断下一阶段最小原理图内容写入与最小 PCB 几何写入可以复用的边界。本文是工程审计，不代表写入能力已经完成。

## 结论

当前适配器已经具备可靠的只读执行骨架，但没有可交付的通用写入适配器。现有代码可以直接复用以下四部分：

1. 明确的 D 盘路径与真实路径检查。
2. 拥有者会话、版本和工程 UUID 的身份围栏。
3. 固定 JavaScript 模板、固定参数、无 shell 的宿主 invoke。
4. invoke 前后宿主二进制哈希、原始响应、结构化 JSON 报告和失败状态。

下一阶段需要在这些边界之上新增一个独立的写入合同和写入 CLI。不能把 `source-*` 离线模块选择结果直接当作宿主写入计划，也不能把现有 `schematic.ts`、`stackup.ts` 或 `source-pcb-module.ts` 的只读结果改名后冒充写入能力。

## 当前可复用组件

### 会话和路径

`adapters/jlceda/src/owned-session.ts` 提供应用拥有的 daemon 生命周期、健康检查、owner ID、实例 ID、端口范围、状态目录和停止结果。它要求二进制、状态目录和临时环境变量都解析到 D 盘，并通过 `windowsHide`、无 shell 子进程和新建状态目录降低环境串扰。

`adapters/jlceda/src/probe.ts` 提供 `requireDPath`、`hashFile`、固定超时、无重试的子进程执行和原始 stdout/stderr 保留。写入实验应复用这些检查，不能另写一套允许 C 盘临时目录或相对路径的 runner。

注意：当前 Node 测试曾因临时目录落在 `C:\Users\...\AppData\Local\Temp` 触发项目门禁。写入 CLI 和测试必须在同一无 profile PowerShell 进程加载 `scripts/project-env.ps1`，并确认 `TEMP`、`TMP`、`TMPDIR` 的真实路径都在 D 盘。

### 工程身份预检

`adapters/jlceda/src/project-tree.ts` 的 `observeProjectTree` 是写入前最重要的复用入口。它会：

- 运行固定版本、doctor、session、工程 API 文档和持久化相关探测；
- 检查明确 session 是否唯一；
- 检查当前工程 UUID 与请求 UUID 一致；
- 检查工程 ready 状态；
- 调用前后检查宿主 CLI 二进制哈希；
- 对工程树父子关系和 Board/Schematic/Page/PCB/Panel 身份做结构校验。

写入器应把该报告作为 `preflight`，并额外保存目标文档 UUID、工程目录完整快照和目标文件初始哈希。工程树报告本身不能替代内容快照，也不能证明写入成功。

### 原理图读取模板

`adapters/jlceda/src/schematic.ts` 已证明以下模板模式可用：

- 先做工程树预检；
- 通过固定 `SCHEMATIC_SOURCE` 调用宿主；
- 以明确 `project_uuid` 和 `page_uuid` 作为参数；
- 对宿主返回 envelope 做严格结构检查；
- 保存模板哈希、原始响应和业务摘要；
- 将 netlist 原文、器件、引脚和未知状态分开。

该模块当前声明 `no open/activate/write/save/reload`。它只能提供写入前的对象和引脚基线。下一阶段不能复用其 `observeSchematic` 结果作为写入确认，而应新增 `writeSchematicContent`，并在写入前后重新调用读取模板进行回读。

### PCB 读取模板

`stackup.ts`、`source-pcb-module.ts`、`pcb-relative.ts`、`pcb-route-plan.ts` 和相关 `source-pcb-*` 模块分别提供叠层、模块候选、相对坐标和布线候选数据。它们的边界都明确写着没有宿主写入、保存重载或 DRC 验收。

这些结果可以作为候选计划输入，但写入前必须增加：

- 目标 PCB UUID 和工程 UUID 的绑定；
- 目标层、单位、坐标原点、旋转和镜像的明确合同；
- footprint、pad、track、board outline 等实际对象的完整身份；
- 计划中每个对象的来源和锁定约束；
- 写入后 PCB 读取回读以及 `.epcb2` 快照变化证明。

## 当前只读边界

以下现有模块不能证明内容生成或持久化：

- `schematic.ts`：当前页器件/引脚观测，不写入。
- `schematic-source.ts`：离线源计划与候选 atom，不调用宿主。
- `source-project.ts`、`source-snapshot.ts`：完整工程文件快照和来源字节验证，不修改宿主工程。
- `source-module*.ts`：模块候选、网表和封装证据，不是 copy-ready 工程操作。
- `source-pcb-module.ts`：PCB 模块来源选择，明确 `copy_ready:false`。
- `stackup.ts`：叠层只读采样，不是物理层写入。
- `project-tree.ts`：工程树身份和 ready 状态，不是设计内容验收。
- `probe.ts`：能力诊断，不是业务成功。

`adapters/jlceda/README.md` 也明确 R1/R2/R3/R4/R5 的成功路径主要是只读或模拟宿主验证；不能因为这些 CLI 返回 `completed` 就推导器件、网络、几何、保存、ERC 或 DRC 成功。

## 写入适配器应新增的合同

建议新增 `docs/eda/host-content-write-contract-v1.md` 和对应 JSON Schema，至少包含以下阶段：

```text
preflight
plan_validation
document_open
memory_change
in_memory_readback
persist_state
save_call
disk_snapshot
close
reopen
reopen_readback
electrical_checks
```

状态必须分别表示：

```text
unsupported
write-attempted
memory-changed
save-confirmed
reopen-confirmed
readback-matched
incomplete
conflict
```

一次写入报告必须保留：

- 工程 UUID、文档 UUID、页 UUID 或 PCB UUID；
- 宿主版本、CLI 二进制哈希和模板哈希；
- 写入计划规范化 JSON 的哈希；
- 写入前后完整 `.eprj3` 文件清单及目标文件哈希；
- 宿主原始响应和结构化响应；
- `getPersistState`/`waitForPersistReady` 结果；
- 关闭重开后的新 session 身份和回读结果；
- 每个对象的来源、约束、状态和未解决问题。

`save()` 返回 `true` 只能记录为 `save_call`，不能单独升级为 `save-confirmed`。只有文件快照、关闭重开和回读共同满足合同，才允许升级状态。

## 最小验证顺序

### 原理图

第一步应选已有真实工程中的一个明确页，在不改变电气拓扑的情况下写入一个可回读的最小设计内容，例如一个明确身份的文本/标注或一个已存在对象的受控属性。随后再验证新增器件和一条网络。每一步都应独立快照，不能一次加入多个未知变量。

最低证据链：

```text
工程树身份 -> 页面打开并就绪 -> 计划校验 -> 写入返回 -> 页面回读变化
-> persist barrier -> save -> .esch2/.eprj3 快照变化 -> 关闭重开 -> 回读匹配
```

### PCB

第一步应选已有 PCB 中一个不影响电气连接的最小几何对象或明确名称属性，随后再验证一个已绑定 footprint 的 pad/track 或受控布局移动。必须保留坐标系、层和单位，不能把一个候选中心点直接当成可写的 PCB 实例。

最低证据链与原理图相同，但还必须加入层、坐标、对象类型和几何约束回读。只有对象身份、坐标和文件快照都匹配，才可进入 DRC 试验。

## 测试入口和门禁

当前适配器测试入口是：

```powershell
. .\scripts\project-env.ps1
npm.cmd --prefix adapters/jlceda test
```

测试应覆盖：

- C 盘二进制、输出、临时目录和 junction 拒绝；
- 缺失/错误工程 UUID 拒绝；
- 计划对象重复、未知、越界和单位/层不一致拒绝；
- invoke 超时、非零退出和二进制变化不升级成功；
- 内存回读旧值、persist barrier 未完成、文件未变化和重开不匹配都保持 `incomplete`；
- 已有输出不可覆盖；
- 失败后不重试、不写入权威对象、不污染检索索引。

当前测试存在环境风险：Node 的测试临时目录若未加载项目环境会落到 C 盘，导致 D 盘路径断言失败。这个问题应先修复测试执行环境，再将新的写入测试接入 CI；不能通过放宽路径断言来掩盖问题。

## 结论与下一目标

当前代码足以作为写入适配器的安全骨架，但还缺少真实内容写入的官方模板、计划合同、文件快照报告和测试夹具。下一步应由根集成者在 D 盘串行完成：

1. 固化一个最小原理图写入模板，并用真实工程关闭重开回读。
2. 固化一个最小 PCB 几何写入模板，并用真实工程关闭重开回读。
3. 将两项实验纳入新的阶段 JSON/Markdown 报告。
4. 通过内容写入验收后再进入首个四层电源案例、ERC/DRC 和仿真闭环。

