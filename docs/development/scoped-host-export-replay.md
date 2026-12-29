# M4.1：限定页面的宿主 ENET 导出复跑

此入口用于 N1-B-3，只读取一个已存在的原理图页。产物是同次运行观测和一次正式回执尝试。当前路径没有独立修订证据，即使运行退出码为 0，回执仍为空。

在 Windows 上使用无 profile 的 PowerShell 7.4 或更新版本，在 D: 工作树加载 `scripts/project-env.ps1` 后运行 `npm --prefix adapters/jlceda run build`。启动前应准备以下本地输入：

- 完整 EPRJ3 工程目录（含清单旁的源文件目录）、采集清单 JSON（`revision`、`files`）和静态限定页报告（`kind=jlceda-source-project-scoped-observation`、`inventory`、`bindings`）。采集修订仅用于固定所复制的输入，不能证明宿主读取了同一修订。
- 已按本仓库 `owned-host-probe` 接入并核对摘要的私有隔离运行时。入口要求既有 `resources/app/probe-built.cjs` 加载构建后的探针，以及已固定版本的 `resources/jlceda-host-engine/app.js`。脚本不会下载、安装或准备运行时；普通安装目录未经配置不适用。启动前关闭同名 EDA 进程。
- 独立记录的可执行文件与引擎 SHA-256、目标清单文件名、板 UUID 和页 UUID；都应来自已复核的本地输入。运行名每次唯一，不能覆盖历史记录。

```powershell
. .\scripts\project-env.ps1
.\scripts\run-scoped-host-export.ps1 @runInputs -Multiunit
```

`$runInputs` 是由操作者填入的 PowerShell 参数表，键名为 `RunName`、`SourceRoot`、`InventoryReceipt`、`ReferenceReport`、`RuntimeRoot`、`ExecutableSha256`、`EngineSha256`、`AcquisitionRevision`、`ManifestName`、`BoardUuid`、`PageUuid`。路径使用 D: 上的规范绝对路径。`-Multiunit` 启用单独的采样回放检查。运行目录为工作树下 `.runtime/scoped-host-<RunName>`。

如果只想确认输入，可从工作树根目录运行 `./scripts/run-scoped-host-export.ps1 @runInputs -PreflightOnly`。它核对完整文件清单、固定的宿主文件摘要和静态报告中的页板绑定，返回选中页路径、SHA-256 和匹配的现有进程数。该模式不启动宿主、不创建单次运行目录，也不复跑多单元分析。页板绑定来自输入报告；如需独立重算，请用 `source-project-cli.js --analysis scoped-readonly` 从冻结源工程重新生成报告并比较。预检通过后，仍须等待现有 EDA 会话退出才能执行真实读回。

对已保存的运行单独复核：

```powershell
node adapters/jlceda/build/scoped-export-supervisor-cli.js $runDirectory $expectedEngineSha256
```

CLI 比对启动身份、退出记录、清单比较结果和 ENET 字节；它读取已保存的记录，不重新启动宿主，也不验证记录署名。`independent-replay.json` 单独记录两次样本的回放结论。把 `scoped-export-consistent` 或 `historical-consistency-only` 用作工程认证、来源认证或迁移放行都不成立。保留本地完整证据；Git 仅发布入口、合成测试和摘要。

`-ObserveProjectTree` 仅可搭配 `ScopeControlBoardUuid` 和 `ScopeControlPageUuid`，在尝试两页回读前独立记录工程树、就绪状态、等待结果和第二次工程树。等待必须严格成功，且两页分别具有唯一的预期板及原理图归属，才可继续。指定 `-DiagnosticLargePcb` 的入口仍要求同板；跨板观测不可用于认定同板页作用域。

`-ArchiveOnly` 复用同一份 `$runInputs`，不能和 `-Multiunit` 或 ENET 两页对照参数合用。它串行打开已固定的源工程副本，确认页和板的上下文，调用宿主归档接口；成功时在运行目录留下 `project-archive.epro2` 以及 `scoped-project-archive-observed` 回执。归档上限 768 KiB，超过上限时保留实际大小并拒绝写出归档。默认不调用 ENET，不能用上面的 ENET CLI 验收；复核者应比对 `supervisor-result.json` 的 `archive_bytes`、`archive_sha256`、进程退出状态及两侧完整清单，再按 DOCHEAD 的类型和 UUID 统计覆盖。运行目录保留私有字节，不随 Git 发布。归档回执的 `revision_authority` 固定为 `unknown`。

归档正文诊断：加载项目环境后，运行 `python scripts/audit_jlceda_archive_body.py $archive $sourceRoot`。两个输入均为 D: 上的本地路径。工具只读取并将 JSON 输出至标准输出，需保存时将输出留在私有运行目录。`raw_record_lines_equal` 比较非空原始记录行，`ordered_body_payloads_equal` 比较不含 DOCHEAD 的行类型和有序 JSON 载荷，`ordered_body_shell_and_payloads_equal` 同时比较完整记录外层字段；未匹配载荷数同时包含变化和缺失，不能推为删除数。方向检测只在同一对文档内按唯一行类别及 ID 关联五个固定标量字段，不做坐标正规化及等价认证。

`-ArchiveOnly -CapturePageSource` 另行采集已固定的活动原理图页，宿主把 `getDocumentSource()` 返回值无损编码为最多 512 KiB 的 UTF-8，保存为 `active-page-source.txt`。源码 getter 和归档调用前后校验同一项目、页和 tab。两者仍是串行观测，回执不签发修订权威。使用 `python scripts/audit_jlceda_archive_body.py $archive --live-page $activePage --disk-page $pinnedDiskPage --receipt $supervisorResult` 比较三组记录。源码、归档、日志和三方比较的原始工件保存在 D: 私有运行目录。

对同次导出的全工程归档，可以运行 `python scripts/audit_jlceda_archive_body.py $archive $frozenProject --receipt $supervisorResult`。工具独立核对回执状态与归档大小、SHA-256，然后按文档类型和 UUID 列出磁盘、归档的覆盖及未配对项。回执选项只绑定归档字节；磁盘目录应选该次已核对的冻结输入。工具仅扫描声明支持的磁盘设计文件类型，因此归档单边项不证明磁盘缺失。归档成员存在也不等于独立活动页回读、同次 ENET 或同修订见证。
`-ArchiveOnly -CaptureEnet` 在固定的活动原理图页等到画布一致后读取 ENET，再导出 EPRO2。可同时指定 `-CapturePageSource`。`project-netlist.enet` 保存 API 返回字符串的 UTF-8 字节（上限 1 MiB），保留空白和换行；`project-archive.epro2` 保存宿主返回的文件字节。两件文件落盘校验通过后才写 `scoped-project-archive-and-enet-observed` 回执；单件文件出现而无成功回执只可作为诊断。活动板和页是读取时的上下文，不能用来断定 ENET 包含哪些页面。`enet_page_scope` 与 `revision_authority` 为 `unknown`，`atomic_snapshot` 为 `false`。

```powershell
. .\scripts\project-env.ps1
.\scripts\run-scoped-host-export.ps1 @runInputs -ArchiveOnly -CaptureEnet -PreflightOnly
# Confirm D: capacity and zero concurrent host processes before dropping -PreflightOnly.
python scripts/audit_jlceda_archive_body.py $archive $frozenProject --receipt $supervisorResult --enet $enetFile
```

审计器重算两件文件的摘要并检查 ENET 工程标识和器件数。它不验证生产者签名，不核对电气连接，也不据回执签发同修订证明。

### 在线编辑器的显式网表范围对照

用获准的两板三页测试工程，将同板 A1、A2 和异板 B1 的各两个独立端点预先记录在本机。网页从原理图编辑器打开「文件 → 导出 → 网表」，选择嘉立创 ENET，并记录界面实际显示的页面范围、所选页和导出属性。分别采集单独文档与全部工程，若宿主另有当前板选项，单列该组。每次先记录版本、活动工程、板、页和已有保存节点，再将原始文件保存到 D 盘。切换范围后重新核对活动身份。[官方网表导出](https://prodocs.lceda.cn/cn/schematic/export-netlist/index.html)

本地逐项核对六个固定端点按 UID、脚号和原始网名是否出现。空值、漏端点、无匹配来源和相同位号跨页分别保留。单独记录扩展菜单返回的 API 回执和手工导出文件的摘要，两种导出分别判读。已用桌面宿主完成的两板三页 API 标记矩阵可作参照；其结果只覆盖该冻结测试输入。保留各范围的实际文件、界面选择和独立保存证据，缩小仍未确认的层次与隐藏网络范围。[桌面标记实验](../progress/2026-12-26-M4.1-N1B-4E-E2-ENET-PAGE-CENSUS.md) · [封存告警与来源诊断](../progress/2026-12-28-M4.1-N1-NATIVE-DECLARATION-RECHECK.md)

### 用三页对照区分 ENET 范围

在专用验收副本中，板 A 放原理图页 A1、A2，板 B 放页 B1。每一页用两个独立、有显式 `Unique ID` 的器件引脚接一条该页独有的测试网，且该网只有这两个端点。先从原理图源或独立回读确认六个器件 ID 与三个网名，固定这份对照表。依次让 A1、A2、B1 活动，在每次捕获前后核对活动页身份，保留三份未改写的 ENET。不要从 ENET 本身反推对照表。

在 D 盘私有目录放一份 JSON 清单；`pages` 每项形如 `{"page":"A1","board":"A","net":"SCOPE_A1","terminals":[{"uid":"实际ID_1","pin":"1"},{"uid":"实际ID_2","pin":"2"}]}`。`page` 和 `board` 应填实际页、板身份；`captures` 每项形如 `{"activePage":"A1","enetFile":"A1.enet"}`，文件路径相对清单目录。根对象需有 `schema_version: 1`、三项 `pages` 和三项 `captures`。

使用真实网页版测试工程时，将事先从编辑器记录的工程 UUID 写为根字段 `project_uuid`。三份 ENET 的 `projectId` 都必须与它相同。若根字段省略，三份声明须完全相同，或均未声明工程 ID。身份冲突、部分缺失或类型无效时输出 `unknown`。共同的自报 ID 只支持本次标记矩阵对照，运行来源和保存节点仍须单独验证。

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
node adapters/jlceda/enet-scope-experiment.mjs 'D:\验收目录\marker-manifest.json'
```

结果 `active-page`、`active-board`、`project` 只表示这组受控捕获的标记矩阵相符；三组预测不符或对照缺失给 `unknown`。返回的 ENET 摘要可与原始捕获核对。调用者提供的页身份及对照表不是宿主见证，网表范围观测不适用于其他捕获，也不证明修订、持久化或 A1 通过。命令只读输入并向终端输出；不要提交真实工程清单、网表或报告中的私有标识。

当三份输入来自网页版扩展的「显示私有工程归档与原理图网表（仅供本地核对）」菜单时，用 `schema_version: 4`。保留上述事先固定的 `pages` 和 `project_uuid`，将 `captures` 各项改为 `{"activePage":"实际页UUID","captureFile":"A1.json"}`。三个文件是同一工程、同一版本扩展保存的完整 JSON 正文，使用 UTF-8，与清单放在同一个 D 盘私有目录。三份文件名必须不同。继续用同一条命令运行，需要 Node 和 Python，使用项目环境。取证期间保持同一保存版本。

该模式核对每份回执声明的工程和活动页、原始 ENET 字节，以及采集前后归档内的全部成员。三份回执的扩展版本和归档成员清单必须一致。成员顺序或 ZIP 容器时间变化仍可复算，成员路径或内容变化会拒绝。网表原文只在两个进程之间传递，最终报告的 `browser-receipt-byte-match` 附捕获和归档清单摘要；没有中间网表文件。通过只表示受控标记的观测结果，仍须独立核验板页身份、保存节点和新会话读回。若对话框未能完整复制，保留已取得的摘要，完整回执缺失时不会生成范围结论。

真实宿主采集用 `schema_version: 2`：沿用独立记录的 `pages`，根对象增加冻结工程的 `project_uuid` 和 `inventory_sha256`，每个 `captures` 项改为 `{"activePage":"实际页UUID","receiptFile":"本次运行目录/supervisor-result.json"}`。三个回执应来自同一冻结工程、同一宿主版本的不同运行；回执所在目录需保留同次 `project-archive.epro2` 和 `project-netlist.enet`。命令核对两份工件的长度和摘要，以及回执中的工程、板、页和运行标识。`input_binding: receipt-byte-match` 仅表示输入字节与所给回执吻合，不能证明回执未被伪造、导出是原子的或工程修订已获认证。`schema_version: 1` 仍可用于测试外部 ENET 输入，输出会标注 `caller-input`。

若启动器每次使用不同的独立输入副本，改用 `schema_version: 3`。根对象保留 `inventory_sha256`，省略 `project_uuid`；每个 `captures` 项增加 `expectedProjectUuid`。在执行采集的机器和工作树中，以各次采集相同的 `RunName` 跑 `-ArchiveOnly -CaptureEnet -PreflightOnly`，将输出的 `expected_project_uuid` 写入清单的对应 `expectedProjectUuid`。三个 ID 必须互不相同，不能由事后回执反填。实际采集必须传 `-ExpectedCaptureProjectUuid` 使用这个预先固定的值；缺少参数或换目录、改运行名导致 ID 不匹配时，启动器在创建目录和打开宿主前拒绝。将既有回执搬到别处回放时，保留原先固定的 ID，只调整 `receiptFile`。校验回执和 ENET 内的项目身份时使用对应运行的 ID，三个回执仍须绑定同一冻结清单摘要和同一引擎。路径派生 ID 只用于区分运行副本，不认证源工程修订，也不证明各项读数来自原子的工程快照。

旧的三页结构副本只验证了同板和跨板的页切换准备条件，缺少电气阳性对照。新[电气对照副本](../progress/2026-12-23-M4.1-N1B-4E-E2-OFFLINE-ELECTRICAL-CONTROLS.md)已离线核对三条独立的两端点测试网；在可核实写盘边界的宿主中，需再确认宿主能读取这些端点，并按固定活动页分三次采集。历史 SQLite 异常发生于初始化和项目树读取之后，失败的具体数据库路径未知。

复跑已封存的桌面三页采集时，选用与 `cold-0`、`cold-1`、`cold-2` 和 `project` 同目录的 `cold.json`，核对[公开摘要](evidence/m41-enet-page-census.json)中的九份工件摘要，再向上述命令追加 `--page-census`。这组原件和既有清单已按当前 CLI 复跑。早期 `v3.json` 指向其他运行目录。[封存回放记录](../progress/2026-12-29-M4.1-N1-ENET-SCOPE-SEALED-REPLAY.md)

当宿主公开接口以错误返回时，页范围实验会在对应样本记录失败的步骤：工程就绪、打开文档、文档就绪、活动工程/文档回读、画布一致性、器件读取或 ENET 读取。如错误提供 `SQLITE_CANTOPEN`，同时保留该错误码，不记录原始数据库路径。运行到失败步骤即停止；记录不能确定内部数据库或故障根因，也不能覆盖宿主崩溃或未返回错误的超时。正式归档中的网表读取另有导出步骤记录。
