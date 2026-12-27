# M4.1 A1：PCB 逐脚选择观测

本动作只针对冻结 EPRJ3 来源的隔离副本，读取一个已绑定 PCB 文档上的选中图元。逐项取证与最终 pin-pad 判定是两步：探针 v2 在改动选区前独立读取待测组件的焊盘列表，再逐脚记录选区的原始 ID 与调用诊断。只保留本轮涉及的组件和焊盘，不把这份记录当作整板或源文件覆盖证明。这里的 `board_uuid` 在探针结果中表示 PCB 文档 UUID；工程树的 board UUID 是另一个身份。

首跑用冻结的 RA6E2 `6afb7258e8e46bd636240e8113a48a883f9488f8`。Schematic1/P1 归属工程树板 `0d6fdceced7bb345`，页 `e6a2528e624140759706b28dea1a71e6`，对应 PCB2 文档 `ea7c232c881335e0`。这些 ID 用于定位公开样例，完整输入和原始运行保留在本地 D 盘。按以下顺序比较：

| 用例 | 单脚输入 | 静态对照，不是宿主结论 |
| --- | --- | --- |
| known-pin | U1 / 1 | 对应封装段 PAD `e53`；脚功能 P402 |
| shared-net-a | U1 / 6 | GND，对应封装段 PAD `e58` |
| shared-net-b | U1 / 13 | GND，对应封装段 PAD `e65`；须与前一脚可区分 |
| missing-pin | U1 / `999999` | 冻结样例中不存在；不得选出可归属焊盘 |
| repeated-pin | U1 / 1 | 复跑应与 `known-pin` 的原始选择一致 |

同一个裸 PAD ID 可能出现在不同封装段，因此从不按全文件裸 ID 关联。优先用选中 ID 精确关联宿主 PCB 器件的焊盘数组，记录组件图元身份、焊盘身份、父组件和 PCB 文档，再绑定源封装 PAD locator 和原理图 PIN locator。不得按相同引脚号、网名、相似 ID 或布尔诊断推定绑定。为空、仅组件、重复、找不到归属或歧义都保留未知。若控制组不满足预期，保留原始证据并停止扩大范围；通过后才扩大到 U1 的 49 脚和 H2 的 20 脚。

在 `probe-result.json` 的 `host_observation.editor.handshake.payload` 中，`component_pads` 按请求首次出现的位号排列，每项记录 `component_primitive_id` 及焊盘的 `primitive_id`、`parent_component_primitive_id` 和原始 `pad_number`。`null` 表示宿主未给出编号；空串保留原值。焊盘编号可重复，图元 ID 不能重复。逐脚的 `observations` 与焊盘列表分别保留，宿主不会因为编号相同而替换选中图元 ID。若宿主无法提供有效焊盘列表，终止该次观测，不以空清单表示不存在焊盘。v1 原始记录若已存在可供诊断，但不可代替 v2。
选区读取和修改之间无法获得原子锁。本动作只在串行、独占的隔离进程运行，发现标签漂移即终止，不清理已经切换到的无关标签。宿主超时不重发。原始观察、过程退出、项目字节前后校验与工程结论分开记录。即使控制组成功，同修订链、第二真实页和全工程覆盖仍需单独核验。

启动使用同一隔离准备流程，见 [限定页 ENET 复跑](scoped-host-export-replay.md)。在新的无 profile PowerShell 7.4 或更新版本中使用 D 盘项目环境和私有运行时。沿用其中的 `$runInputs` 参数表，删除 `PageUuid`，保留 `BoardUuid` 为工程树板 ID，填唯一 `RunName`，不要传 `-Multiunit`。`$pinCasesPath` 是 D 盘预先保存的 UTF-8 JSON 文件路径，内容仅为 `cases` 数组：

```json
{"cases":[
  {"case_id":"known-pin","designator":"U1","pin_number":"1"},
  {"case_id":"shared-net-a","designator":"U1","pin_number":"6"},
  {"case_id":"shared-net-b","designator":"U1","pin_number":"13"},
  {"case_id":"missing-pin","designator":"U1","pin_number":"999999"},
  {"case_id":"repeated-pin","designator":"U1","pin_number":"1"}
]}
```

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
.\scripts\run-scoped-host-export.ps1 @runInputs -PcbUuid ea7c232c881335e0 -PinCasesFile $pinCasesPath
```

宿主仍被占用时，可在同一条启动命令末尾加 `-PreflightOnly`。Pin 预检核对冻结清单、私有运行时摘要、静态板与 PCB 文件的绑定，以及宿主使用的逐脚请求合同。它返回 `offline-pin-preflight-only`、来源路径与摘要、用例文件摘要、用例数和现有宿主进程数；不创建单次运行目录，也不启动 EDA。这个结果只说明输入已预检，不能证明宿主接受了工程或选中了任何焊盘。恢复正式运行时去掉 `-PreflightOnly`，脚本仍会独立检查有无其他 EDA 进程。

监督脚本会保留启动身份、退出记录、冻结来源与运行副本前后清单、宿主原始返回和失败信息。`scoped-pcb-pin-selection-observed` 仅表示此轮得到可定位的原始观测，输出固定 `pin_pad_authority=unknown`，不生成 ENET 或同修订正式回执。历史运行目录不可覆盖。

逐脚探针还会把独立于最终结果帧的阶段标记写入本地 `editor-progress.jsonl`（事件 `pcb-pin-renderer-stage-entered`）。只接收本窗口、本调用、按预期顺序出现的固定阶段名；日志不写入调用随机标记或阶段载荷。超时回执记录送达数量、最后进入的阶段和日志写入状态。阶段进入不能替代结果帧；零条阶段记录只表示未观测到，不能判定命令体未执行。诊断不参与独立回放放行。

用下列 CLI 独立复核已保存的五组对照。`$runDir` 是启动时使用的原始运行目录；项目身份由其中 `input\project` 的路径生成，搬过目录的副本不能当成原路径复跑。`$referenceReport` 和 `$engineSha` 来自启动前固定的输入，不从待复核运行结果中提取。

```powershell
node adapters/jlceda/build/scoped-pin-controls-replay-cli.js $runDir $referenceReport $engineSha
```

复核比对启动、退出、监督状态、源码和副本的六份前后清单，以及 renderer 原始 JSON 帧与解包副本。已有监督失败回执、文件或帧不一致会拒绝；材料一致但选择未达到五组预期时输出 `controls-inconclusive`。只有三次正向命中各自的独立组件焊盘、两次 U1/1 命中同一焊盘、缺失脚返回空选择且清单无该编号，才输出 `controls-consistent`。这项离线复核不会认证运行记录作者，也不会证明宿主 ID 与源 PIN/PAD locator 的对应关系；两个状态都保留 `engineering_verified:false`、`source_authenticated:false` 和 `pin_pad_authority:"unknown"`。
逐脚探针使用专用 `pin_supervisor_run_id`。它必须由本次启动传入，并与启动、退出和监督回执的 `supervisor_run_id` 相同；PID 相同无法代替这个检查。缺少该字段的旧探针记录可人工诊断，不进入新版独立复核。逐脚探针采用独立的启动变量，限定原理图页的 ENET 导出也沿用原来的变量与处理分支。

## 冻结工程的静态源定位候选

在无 profile PowerShell 中，`$frozenSourceDir` 指向 D 盘冻结工程根目录下的 `source`，使用原生绝对路径。目录应包含 `RA6E2.eprj3` 和它的完整同级源树。可在 D 盘私有运行目录保存标准输出；退出码非零时不得使用输出。

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
node adapters/jlceda/build/ra6e2-pin-locator-candidates-cli.js $frozenSourceDir
```

工具只接受预先固定的全目录清单 SHA-256，读取结束前再次对照源字节。每行分别保留原理图实例、符号 PIN、封装模板 PAD 和 PCB 实例 PAD_NET 的文件摘要、文档 UUID 及源行。U1 的符号来自同文件内嵌 DEVICE META `/attributes/Symbol`，其中四个实例无独立 `Symbol` 声明；H2 由实例的 `Symbol` 声明绑定。输出保留 PCB 实例的封装声明；同号只生成候选，模板引用还须与 PAD_NET 一致。输出固定 `host_verification: "not-run"`、`pin_pad_authority: "unknown"`、`engineering_verified: false`，不可作为候选编译器的正式脚焊盘输入。

静态回执 `schema_version: 2` 在每个器件下增加 `schematic_primitives` 和 `pcb_primitive`，按 `path + sha256 + document_uuid + atom_id` 关联原有候选行。每个图元记录 `Unique ID`、`Designator`、`Device`、`Symbol`、`Footprint` 的实例声明。独立 `ATTR` 同时记录 `/value` 和 `/parentId`；内联声明记录在图元的 `/attrs/<key>`，`parent_link` 为 `null`。同值的重复声明仍标为歧义；缺失实例声明不会用 DEVICE META 或 ENET 填补。第一版回执可保留用于历史复验。

## 生成 69 脚请求

用同一个冻结源生成完整请求。先按上文加载项目环境并构建适配器，再运行：

```powershell
node adapters/jlceda/build/ra6e2-pin-locator-candidates-cli.js $frozenSourceDir --pin-cases
```

退出码为零时，标准输出可保存为 D 盘单个 UTF-8 JSON 文件，供 `-PinCasesFile` 使用。用例 ID 为 `位号/脚号`，脚号保留字符串，包含 U1 的 49 脚和 H2 的 20 脚。静态定位报告仍可用原命令生成。五组控制通过后才能执行全量现场采集。69 脚是否适合单次宿主调用要以实际返回预算为准，且全量结果需要独立复核。

全量采集成功后，在原运行路径执行独立回放。第四个参数指定原始冻结源目录，回放从其字节重新生成有序请求，再比对保存的原始帧及 69 条观测。

```powershell
node adapters/jlceda/build/scoped-pin-controls-replay-cli.js $runDir $referenceReport $engineSha $frozenSourceDir
```

`sweep-consistent` 表示全部请求均选中了对应组件清单内单一编号匹配的宿主焊盘。其他组件的同号焊盘、本组件重复编号、空选择和多选均不能满足该条件。此入口核对一个完整运行。若实际采集需要分批，须另行核对批次并集与重复项。宿主图元与源定位的绑定和同修订权威仍需单独核验。

## 联合回放历史选脚

限持有原位置封存件的 D 盘开发树。使用无配置 PowerShell、Node 22 或以上及已有适配器依赖。`$repo` 指向含提交 `6afb7258` 的本地来源 Git 仓库，`$runs` 是两次桌面运行的共同父目录，`$acquisition` 含 `source` 和 `scoped-project-observation.json`。五组对照在 `scoped-host-m41-ra6e2-pin-doc-cold-20261218`，全量在 `scoped-host-m41-ra6e2-pin-controls-v2`。工作树的 `.runtime` 还须保留同批 E5、单元回读、页面核对和 ENET 解析记录，具体相对路径见[回放入口](../../adapters/jlceda/bench/replay-pin-sweep.mjs)。

```powershell
. .\scripts\project-env.ps1
& .\adapters\jlceda\node_modules\.bin\tsc.cmd -p adapters/jlceda/tsconfig.json
node adapters/jlceda/bench/replay-pin-sweep.mjs $repo $runs $acquisition
```

只读核对来源 Git 树与封存清单，再逐文件核对七份副本。按位号与脚号匹配选择结果，另查 PCB 父图元、局部 PAD、PAD_NET、原理图单元、符号脚和后续回读。仅输出单行摘要。退出非零时停止，不得改写预期摘要绕过差异。分开检查上文两个回放和单元回读以定位失败。

同器件互换属于同网互换的子集。反例只改内存。网表比较保留两份原始摘要，单列工程 ID 区间的差异。成功仅确认这批已导出选区的一致性，不能推断同修订、实际铜连接或物理脚位。无私有输入时在 GitHub 查 `M4.1-N1-SWEEP-LINK` 和 `M4.1-N3-SWEEP-REVIEW`。
