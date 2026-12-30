# M4.1：异机继承、恢复与子节点清理

本说明适用于本机与 limengpc。公开源码、合同、合成测试和阶段摘要以 GitHub 中**已经核对远端提交**的版本继承；原始许可文档、完整 EDA 工程、私有宿主运行记录及不可变证据库不在公开仓库。克隆成功不能恢复这些私有证据，也不能证明真实宿主验收通过。

只复核 Git 样例字节时，可沿用 `scripts/verify_git_snapshot.py` 的 `--repository`、`--commit`、`--subdirectory`、`--snapshot` 参数。先在 D 盘工作树加载 `scripts/project-env.ps1`。仓库与快照已在本机时，核验通过一个 Git 对象读取进程完成，无需生成临时压缩包或第二份工程。若本地 Git 对象缺失，保持 `blocked`，并另行取得所缺上游对象后重跑。报告保留 Git 源身份与 ENET 同修订两项状态。[固定样本、结果摘要和计时](../progress/2026-12-28-M4.1-N1-GIT-SNAPSHOT-BATCH.md)

LIMENGPC 或其他代理只查桌面实例与器件库差异时，在 GitHub 的 docs/progress 查 `2026-12-27-M4.1-N1-BINDING-DECLARATIONS.json` 即可。无需下载工程或部署第二套适配器。具备原始路径和封存输入的机器才执行[桌面只读回放](../eda/native-e5-endpoint-readback-v1.md#核对桌面来源实例的器件与封装标识)。

## LIMENGPC 只试用浏览器版时

LIMENGPC 现场复测使用固定的 0.26.0 扩展。先检查 D 盘已有文件，摘要一致即可复用。按下方 PowerShell 核对后在获准网页版会话中启用。只有在原件所在机器需要离线复算时才取同一提交的单文件 CLI。硬件工程和私有回执留在取证机器。 [0.26.0 扩展](https://github.com/3054484885/eda/blob/24a1ec7a1e6f462691aa453e0b8bcfd7090f3215/distributions/eda-online-context-probe.eext) [配套核对器](https://github.com/3054484885/eda/blob/24a1ec7a1e6f462691aa453e0b8bcfd7090f3215/distributions/eda-online-check.mjs) [本机网页版实测](../progress/2026-12-30-M4.1-N1-LIVE-EEXT-026.md)

历史模板复算仍可按下面的固定提交按需取得 0.25.0。 [0.25.0 扩展](https://github.com/3054484885/eda/blob/b75a84a6b85a0b6241b3544d73cca733570fafc9/distributions/eda-online-context-probe.eext) [本机现场结果](../progress/2026-12-30-M4.1-N1-LIVE-EEXT-025.md)

需离线复算时，按需在 D 盘取 `b75a84a` 的单文件 CLI，121325 字节，SHA-256 为 `e48853983f68b1afe1f75a4b5d3812a66d8c0ccbe5f0dcf7b0a334c7004a1f71`。运行 `--require-project-templates` 需要本机已有的 P1 私有属性回执及其标题绑定摘要、原始严格两行原理图/PCB 回执、工程库模板 JSON，以及后两份原件各自的 SHA-256。只查结果时直接读阶段记录。 [固定版单文件核对器](https://github.com/3054484885/eda/blob/b75a84a6b85a0b6241b3544d73cca733570fafc9/distributions/eda-online-check.mjs) [模板回放步骤](../../adapters/jlceda/eext-online-probe/README.md#复算来源工程库模板) [模板回放记录](../progress/2026-12-30-M4.1-N1-PROJECT-TEMPLATE-CLI.md)

LIMENGPC 已核对旧 0.23.0 分发字节及离线合成输入。0.25.0 待获准会话现场验证。旧版本按需回放。 [LIMENGPC 旧版记录](../progress/2026-12-29-M4.1-N1-ONLINE-023-COMPATIBILITY.md) [0.23.0 扩展](https://github.com/3054484885/eda/blob/62b8b5a415d300c67b44c7bc2e3aac30c15b1174/distributions/eda-online-context-probe.eext)

1. 打开[专业版在线编辑器](https://pro.lceda.cn/editor)，在获准使用的隔离测试工程中按[导入步骤](../../adapters/jlceda/eext-online-probe/README.md)启用扩展。记录编辑器版本、扩展版本、UUID 和启用状态；若导入失败，记录界面提示后停止。
2. 在测试原理图运行「核对当前工程与图页」和「一次核对当前页与同板 PCB（仅显示摘要）」，核对 `focus_restored` 及实际活动标签。复测 P1 源码与属性摘要，再在对应 PCB 运行 [IPC 与焊盘核对](../../adapters/jlceda/eext-online-probe/README.md#核对-ipc-d-356a-与-pcb-焊盘)。复算使用该机器 D 盘保留的本机原件。公开记录列出状态、错误、计数和摘要。
3. 完全退出原浏览器会话，在新会话打开同一工程与图页，重复采样。分别记录两次运行和各入口的结果。仅刷新标签页时记为刷新；版本控制只读节点中的观察另列，保存修订仍需独立核验。

核对 IPC 导出与当前 PCB 焊盘时，只需当前候选包和获准的测试 PCB。只查公开结果可打开[焊盘定位回放](../progress/2026-12-28-M4.1-N1-IPC-LOCATOR-REPLAY.md)。复算已有私有采样时，按[最小文件清单](../../adapters/jlceda/eext-online-probe/README.md#按需复取与公开样板回放)从同一提交在 D 盘取所需脚本。`--input` 需要 5 份，`--ipc`、`--scoped-run` 和 `--archive` 各需要 7 份。完成后可移除专用临时副本及其空缓存目录。保留当前使用的一份扩展及需审计的原始回执，旧包按提交取回。

同时核对选区和来源行时，使用当前扩展和[单文件核对器](../../distributions/eda-online-check.mjs)。按[采样和模块联合核对](../../adapters/jlceda/eext-online-probe/README.md#用同一份属性采样追踪模块引脚)从本机四份原件直接读取，不生成拼接副本。没有原件时在 GitHub 搜索 `M4.1-N2-CAPTURE-MODULE`。

只查结果可在 GitHub 搜索 `M4.1-N1-ATTRIBUTE-CAPTURE`。如需从同一轮观察离线核对属性与引脚，按[同次私有属性采样](../../adapters/jlceda/eext-online-probe/README.md#同次私有属性采样)取本版扩展和单文件核对器。不要复制工程或私有采样到另一台机器。仅复现旧行为时从 [0.17.0 提交](https://github.com/3054484885/eda/tree/4619f05e3ae03f2d76023f4ccc81c63650cb6691/distributions)按需取回。

只核对当前页属性时，取下方一份扩展，按[属性图元核对](../../adapters/jlceda/eext-online-probe/README.md#核对当前页属性图元)查看摘要。复查桌面模拟时搜索 M4.1-N1-ATTRIBUTES。历史 [0.16.0 包](https://github.com/3054484885/eda/blob/d20d792bfcbefd82442b4aa692f7fa6874b61011/distributions/eda-online-context-probe.eext)按需从 GitHub 取回，无需另存旧版。

只查两板实测和共同漏页反例时，在 GitHub 搜索 M4.1-N1-MANIFEST。已有两份私有原文及独立清单摘要时，只取同提交的单文件 CLI，按[清单核对](../../adapters/jlceda/eext-online-probe/README.md#用工程清单核对图页)复算。无需另装扩展、复制桌面运行时或保留中间拼接文件。

核查未进入普通器件回执的网络标识时，在当前扩展中使用[源码核对摘要](../../adapters/jlceda/eext-online-probe/README.md#核对未进入普通器件回执的图元)。只查结果请看 GitHub 的 M4.1-N1-NETFLAG。需要复现旧版时从[0.15.0 固定提交](https://github.com/3054484885/eda/blob/e36c60a6637d53235bc5b638140ef05b53cf88b6/distributions/eda-online-context-probe.eext)取回。

只查源码对照结果时在 GitHub 搜索 `M4.1-N1-SOURCE-TRACE`。现场试用只需下方的一个扩展，按[源码核对说明](../../adapters/jlceda/eext-online-probe/README.md#对照当前页源码)查看直接属性与宿主的差异。无需下载封存工程。另有获准的本地输入才使用单文件 CLI。

只做单侧核对，按[就地核对说明](../../adapters/jlceda/eext-online-probe/README.md#在浏览器就地核对)取本提交的扩展即可。无需 Node、仓库或私有数据副本。只查结果时在 GitHub 搜索 M4.1-N1-LOCAL-MENU。该网页菜单尚未在 LIMENGPC 现场验证。

只复核两行已有输入时，取 [单文件核对器](../../distributions/eda-online-check.mjs) 和[本版摘要与使用说明](../../adapters/jlceda/eext-online-probe/README.md#单文件核对)即可。机器需有 Node.js 22 或更高版本。要采集新输入才需要本提交的扩展。无需克隆、安装 npm 依赖或同步私有资料库。旧包按提交取回，保留正在用的一份。仅查看结论时直接查 GitHub 的 M4.1-N1-PORTABLE-CHECK。

只看跨页摘要时用同一个包完成[两步核对](../../adapters/jlceda/eext-online-probe/README.md#两步核对原理图与-pcb)。切到对应 PCB 后须在暂存有效期内完成。宿主重载丢失暂存时停止。其他代理在 GitHub 搜索 M4.1-N1-JOINT-MENU 可查模拟结果和限制。

需要独立复算时使用同提交的包和单文件核对器。在允许本地处理完整私有网表时，按[同次读取的私有输入](../../adapters/jlceda/eext-online-probe/README.md#同次读取的私有输入)操作。先原理图后 PCB，每侧保留一行，使用 `--require-page-board-lines`。未获完整文本时停止严格核对。先看[图页与板的归属检查](../progress/2026-12-27-M4.1-N1-BROWSER-BOARD-LINK.md)。两侧归属缺失或不一致时停止联合检查。两份带摘要回执交给[联合核对 CLI](../../adapters/jlceda/eext-online-probe/README.md#联合核对当前页与-pcb)，两份 ENET 原文齐备时可严格核对。仅查看已知冲突时打开[固定回放记录](https://github.com/3054484885/eda/blob/70072ffaea665028f4b9146f96a9f7fd17ab7af1/docs/progress/2026-12-27-M4.1-N2-BROWSER-PAGE-BOARD.json)。没有真实在线测试工程时只复核离线结果。

用[专业版在线编辑器](https://pro.lceda.cn/editor)时，无需克隆仓库。复核历史数据时可按需取回 [0.13.0](https://github.com/3054484885/eda/blob/6e07978ccf388d77b75eedce9c3df04fbec4b0f3/distributions/eda-online-context-probe.eext)、[0.12.0](https://github.com/3054484885/eda/blob/3464e734ae3ebed5da11863abea3eb464594c100/distributions/eda-online-context-probe.eext)、[0.11.0](https://github.com/3054484885/eda/blob/d7dd22c26e799b58d60f3af5e7707f9a1cf94654/distributions/eda-online-context-probe.eext)、 [0.10.0](https://github.com/3054484885/eda/blob/771a8f0c898a368e2a7fbc6799677fc6c8c0894e/distributions/eda-online-context-probe.eext)、[0.9.0](https://github.com/3054484885/eda/blob/0039fa2cb38feafff021911abf082bcfa4ca3b6a/distributions/eda-online-context-probe.eext) 或 [0.8.0](https://github.com/3054484885/eda/blob/bb829db818d5c4329dda36383ccb34d4595de22b/distributions/eda-online-context-probe.eext)，不要混用两种版本的回执。旧版按对应阶段记录判读。0.26.0 本机已完成真实在线导入与同标签重载，独立会话和 LIMENGPC 待实测。

- 只做人工查看无需安装 Skill。代理可按需查阅[器件、引脚和焊盘核对步骤](../../.agents/skills/jlceda-check-bindings/SKILL.md)。本地 CLI 对照需要真实输入。
- 可直接查询[原理图当前页核对](https://github.com/3054484885/eda/blob/bb829db818d5c4329dda36383ccb34d4595de22b/docs/progress/2026-12-27-M4.1-BROWSER-SCH-PAGE.json)、[PCB 原文核对与已知限制](https://github.com/3054484885/eda/blob/bb829db818d5c4329dda36383ccb34d4595de22b/docs/progress/2026-12-27-M4.1-BROWSER-PCB-NETLIST.json)和[回放性能及输入摘要](https://github.com/3054484885/eda/blob/bb829db818d5c4329dda36383ccb34d4595de22b/docs/progress/2026-12-27-M4.1-N2-REPLAY-PERF.json)。完整回放另需私有工程和宿主回执。

原理图上点「AI 在线上下文 → 核对当前页器件并绑定原理图网表摘要（只读）」。只枚举当前页普通元件。多单元按 UID 分组，每个图元的脚和来源引用单列。拿到对应原始文本后，用 `--require-sch-enet` 检查。看到未观测器件或缺号时，请保留原回执。仅凭页面结果不能判定遗漏来自其他页还是来源冲突。

在普通 PCB 页选择一个来源器件后，使用「AI 在线上下文 → 核对选中器件焊盘与网名（只读）」。也可以不选器件，点「批量核对器件焊盘与网名（只读）」。批量菜单核对的是当前 PCB 接口返回的器件，最多 256 件、4096 个焊盘。复制不到完整 JSON 时不做批量结论。如需排除跨副本错配，点「批量核对焊盘并绑定 PCB 网表摘要（只读）」。仅当另有同一接口的原始文本时，按说明用 --require-pcb-enet 严格对照。该菜单本身不保存网表。标有「含私有网表原文」的入口会在消息窗口显示原文，不触发下载。所有 PCB 入口只供测试。原理图菜单和 PCB 菜单分别显示，未取得回执不能把模拟结果当成在线实测。

在 [0.10.0 对照记录](../progress/2026-12-27-M4.1-N1-BROWSER-BINDINGS.md)中可查阅嵌套编号的回放范围。核对 PCB 时，先看未报告的两类关联数，再看库标识与工程标识相等的次数。相等也不证明库身份稳定。

安装前在无配置 PowerShell 中核对 D 盘实际文件，示例使用 D 盘根目录。

```powershell
$file = Get-Item -LiteralPath 'D:\eda-online-context-probe.eext'
if ($file.Length -ne 31229 -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne '6d35f8e1787c9e9190e179008be005d3d37ffbbd7a8572d8bb71528ed653870d') {
    throw '与指定提交的扩展不同，停止导入'
}
```

浏览器批量对照的[五轮计时和验证范围](../progress/2026-12-27-M4.1-BROWSER-BOARD-PERF.md)与上面的完整回放分开统计。只试用菜单时，在本机保留一个确认过摘要的包即可，旧版本按对应提交取回。

## 只复核手册与资料库时

可先查[订购型号与 BOM 差异](../progress/2026-12-27-M4.1-N1-ORDER-IDENTITY.md)。私有库的本次增量为三份来源网页与三份关联摘录。固定输入的查询命令见[核对步骤](../../.agents/skills/jlceda-check-bindings/SKILL.md)。网页会变化，重新访问取得的不同字节应作为新观察保留。

在 LIMENGPC 上只看结论可直接打开[手册错配记录](../progress/2026-12-27-M4.1-N1-RA6E2-QFN48.md)和[资料库检查计时](../progress/2026-12-27-M4.1-N1-VISIBILITY-PERF.md)。无需同步整个知识库。需要开发验证时，在本次提交的 D 盘开发树根目录用无配置 PowerShell 和已有依赖运行合成测试。

```powershell
. ./scripts/project-env.ps1
python -m unittest discover -s tests -p test_ra6e2_qfn48.py -v
python -m unittest discover -s tests -p test_verification_scope.py -v
```

复算 U1 的 49 脚原厂旁证时，仅在持有固定封存原件的机器上使用 `--cad`。按[瑞萨原厂旁证记录](../progress/2026-12-29-M4.1-N1-RENESAS-EPAD-49.md)核对 X0162054 ZIP 摘要。在已启用的 D 盘 Python 虚拟环境内按需安装 `olefile`，现有 PDF 核对仍使用 `PyMuPDF`。参数中的 D 盘路径对应本机已有原件，封存目录包含 `pcb-reader`。

```powershell
. ./scripts/project-env.ps1
python -m pip install --constraint requirements-evidence.constraints.txt --only-binary=:all: olefile
python scripts/ra6e2_qfn48.py D:/private/RA6E2.pdf --sealed-run D:/private/m41-placement-live --cad D:/private/X0162054.zip
```

CLI 在标准输出的 `manufacturer_cad` 保留每个脚和焊盘在原厂流内的偏移、摘要及 L/M/N 的各轴差异。缺少可选依赖会返回 `cad-olefile-required`。完整结果含私有桌面回执数据，只供本地核对，GitHub 保留摘要。复算保持 `instance_pin_pad_authority=unknown` 与 `common_revision=unknown`。

真实对照另需原始 ENET 和经核对的两份本地 PDF，按[核对步骤](../../.agents/skills/jlceda-check-bindings/SKILL.md)分别运行。若只运行手册对照，无需建库。已有私有库的开发机升级后需要重建可丢弃的索引，不能用空目录冒充原库。在同一终端把 `$store` 指向实际 D 盘知识库目录，确认当前工作树的脚本版本，执行以下命令。请勿混用外层旧版入口。

```powershell
if (!$store -or !(Test-Path -LiteralPath "$store/records" -PathType Container) -or
    (Resolve-Path -LiteralPath $store).Drive.Name -ne 'D' -or
    !(Get-ChildItem -LiteralPath "$store/records" -File -Filter '*.json' | Select-Object -First 1)) {
    throw '需要已有记录的 D 盘私有库'
}
python scripts/kb.py --root $store index
if ($LASTEXITCODE) { throw '词法索引重建失败' }
python scripts/evidence_base.py --root $store index
if ($LASTEXITCODE) { throw '证据索引重建失败' }
python scripts/evidence_base.py --root $store doctor
if ($LASTEXITCODE) { throw '资料库检查失败' }
```

## 最小继承入口

接续 [E5 双网表清单核对](../eda/native-e5-endpoint-readback-v1.md#核对双网表导出前后的工程清单)时，LIMENGPC 或其他代理可先用 GitHub 版本运行合成测试。使用 D 盘工作树、无 profile PowerShell 和已安装的适配器依赖。查询阶段记录可运行 `git log -1 -- docs/progress/*-M4.1-N1B-4E-E5-PAIR-CENSUS.json`。无需复制桌面运行目录或缓存。

```powershell
. ./scripts/project-env.ps1
Set-Location adapters/jlceda
npm run build
if ($LASTEXITCODE -ne 0) { throw '适配器编译失败' }
node --test test/pair-census.test.mjs test/paired-netlists.test.mjs test/owned-page-read.test.mjs test/scoped-capture-pin-launcher.test.mjs
```

OpenBattery 1.9.3 的 [Altium 与历史网表核对](../progress/2026-12-26-M4.1-N1B-4E-E6-ALTIUM.md)可直接复用[固定目录清单](evidence/m41-openbattery-source-revision.json)。在 D 盘开发树根目录使用无 profile PowerShell 7。没有本地上游对象时，可只查看节点报告或运行最后一行合成测试。真实重算时将 `$repo` 指向已有的 [OpenBattery 上游 Git 仓库](https://github.com/swingstate/openbattery-hub/tree/318d573ba75edd138b06d12b327720457bddc678/hardware/source)，需包含该提交、目录树、Altium ZIP 和两份 ENET 对象。程序不联网、不检出、不解压到磁盘。

```powershell
. ./scripts/project-env.ps1
$repo = '.runtime/m41-a1-20261226/upstream-tree.git'
$raw = python -B scripts/altium_export_audit.py $repo
if ($LASTEXITCODE -ne 0) { throw '缺少固定提交、对象或匹配的导出记录' }
$a = $raw | ConvertFrom-Json -AsHashtable
$a.summary
$a.components['gge124c013cfc851acc'].pins['3'] | ConvertTo-Json -Depth 5
$a.components.Values | Where-Object {
    $_.schematic -and $_.pcb -and $_.schematic.designator -cne $_.pcb.designator
} | ForEach-Object { "$($_.schematic.designator) -> $($_.pcb.designator)" }
[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($raw)))
python -B -m unittest discover -s tests -p test_altium_export_audit.py -v
```

只消费该固定版本的 UTF-8 文本导出。行号按 CRLF 从 1 计数，PCB 首行的单独 CR 分隔 Board 设置，原理图 OWNERINDEX 以头部之后的首条记录为 0。原理图核对器件、位号、当前模型、可见的 Origin Footprint、脚号与脚名。原理图网名来自 ENET，未从 SchDoc 自动求解导线。PCB 按实例、编号、图层和坐标保留各焊盘，网络 ID 0 有效，缺 NET 的 `null` 与 ENET 空串分别保留。退出 0 表示同侧所列字段完成核对，跨侧差异按 UID 和编号留在 JSON，`a1` 仍为 `blocked`。

双网表回放见[节点记录](../progress/2026-12-26-M4.1-N1B-4E-E5-PAIRED-REPLAY.md)。异机拉取对应提交后，在 D 盘开发树用无 profile PowerShell 查询[公开统计](evidence/m41-native-e5-paired-replay.json)。无需复制四套宿主目录。只有原机持有完整私有证据时才运行[双网表命令](../eda/native-e5-endpoint-readback-v1.md#双网表回放)。

```powershell
. ./scripts/project-env.ps1
$audit = Get-Content -Raw docs/development/evidence/m41-native-e5-paired-replay.json | ConvertFrom-Json
$audit.runs | Select-Object mode,stored_fields,coordinator_sha256
$audit.validation
$audit.summary.by_relation
```

最新归档核对见[阶段记录](../progress/2026-12-26-M4.1-N1B-4E-E6-ARCHIVE-TREE.md)和[回放说明](../eda/native-e5-endpoint-readback-v1.md)。在 D 盘仓库根用无 profile PowerShell 查询。LIMENGPC 和后续代理只需拉取该提交即可查看公开统计并运行内存合成测试，私有桌面回放仍依赖原始证据。

```powershell
. ./scripts/project-env.ps1
$archive = Get-Content -Raw docs/development/evidence/m41-native-e5-archive-tree.json | ConvertFrom-Json
$archive.runs | Select-Object sample,matched_documents,ordered_body_matches,matched_rows_sha256
$archive.runs.differences | Select-Object doc_type,source_records,archive_records,axis_field_diagnostic
python -m unittest discover -s tests -p test_native_e5_archive.py -v
```

宿主树与封存目录的逐项核对见[阶段记录](../progress/2026-12-26-M4.1-N1B-4E-E6-PROJECT-TREE.md)、[两份回执摘要](evidence/m41-native-e5-tree.json)及[只读回放](../eda/native-e5-endpoint-readback-v1.md)。在同一次提交的仓库根执行下列查询。无私有工程的机器可以查询分母和提示，构建后可执行合成测试。

```powershell
. ./scripts/project-env.ps1
$tree = Get-Content -Raw docs/development/evidence/m41-native-e5-tree.json | ConvertFrom-Json
$tree.runs | Select-Object sample,matched_documents,manifest_hint_discrepancies,matched_rows_sha256
node --test adapters/jlceda/test/source-tree-bindings.test.mjs
```

OpenBattery 1.9.3 的最新来源核对见[修订判定](../progress/2026-12-26-M4.1-N1B-4E-E6-SOURCE-REVISION.md)和[可查询清单](evidence/m41-openbattery-source-revision.json)。从清单的 `repository` 和 `source.commit` 取回固定的[上游目录](https://github.com/swingstate/openbattery-hub/tree/318d573ba75edd138b06d12b327720457bddc678/hardware/source)。`files` 中有 5 项属于该子目录，另 3 项是独立参考。对比时保留文件原名、大小写和换行。清单中的 `implementation_commit` 固定校验代码，阶段记录随本次文档提交发布。

在已加载项目环境的无 profile PowerShell 中查询。最后一条仅在本机已有上游 Git 对象和单独的五文件快照时执行。`$repo` 指向上游本地仓库，`$snapshot` 直接指向五文件目录。两个路径都必须在 D 盘。仅重新下载的内容只能用于复现目录摘要。

```powershell
$audit = Get-Content -Raw docs/development/evidence/m41-openbattery-source-revision.json | ConvertFrom-Json
$audit.files | Select-Object path, compared, sha256
$audit.comparisons | ForEach-Object { $_.schematic, $_.pcb } | Select-Object historical_git_blob, shared_pins, pin_differences, component_property_differences
python scripts/verify_git_snapshot.py --repository $repo --commit $audit.source.commit --subdirectory hardware/source --snapshot $snapshot
```

私有回执先核对 `receipt_sha256`，再对 `host_observation.editor.handshake.payload.pair` 的 `schematic.raw_enet` 与 `pcb_raw` 分别按原样 UTF-8 计算 `host_sha256`，按 `historical_git_blob` 找对应历史文件。对每侧使用 `verify_jlceda_enet_v2.normalize_source` 后交给 `compare_jlceda_enet_v2.compare_reports`。原始字节、成员、属性和宿主修订分别判定。缺私有回执时不能重放桌面结果。

截至 2026-12-26，来源审计从[五个 E5 子节点索引](evidence/m41-e5-wire-publication.json)取得 `branch` 和 `implementation_commit`，按下文命令固定版本。逐项核对 `git rev-parse "HEAD:<report 路径>"` 与 `report_blob`。阅读[线段复核结论](../progress/2026-12-26-M4.1-N1B-4E-E6-WIRE-REVIEW.md)及[回放说明](../eda/native-e5-endpoint-readback-v1.md)。本机私有 E5 运行无法从 GitHub 恢复。以下旧回执用于追溯扩展包和早期运行。

[OpenBattery 与网页探针交接回执](evidence/m41-openbattery-e5-publication.json) 记录首次运行和公开包摘要。按[首次 E6 判定](../progress/2026-12-26-M4.1-N1B-4E-E6-OPENBATTERY.md)区分实测与未知。LIMENGPC 尚未连接。

前置条件：已有 Git、Node.js 22 或更新版本、Python，以及可用的仓库访问凭据；全套回归还需已安装的 Visual Studio C++ 工具链与 CMake。使用无 profile PowerShell，所有项目路径放 D:。无需复制旧工作树、旧构建或 node_modules，也不改全局 HOME、Git 配置及应用配置。

历史节点见[扩展界面发布回执](evidence/m41-eext-intake-ui-publication.json)、[界面报告](../progress/2026-12-24-M4.1-N1B-4E-EEXT-INTAKE-UI.md)、[E5 逐记录与端点回执](evidence/m41-e5-record-endpoint-publication.json)与[生产生命周期回执](evidence/m41-e5-production-lifecycle-publication.json)。在不存在的目录克隆并固定到被测试的提交。分支可因后续元数据提交前进。

```powershell
$publishedBranch = '<阶段报告中的已发布分支>'
$publishedCommit = '<经远端确认的完整提交SHA>'
git clone --filter=blob:none --single-branch --branch $publishedBranch https://github.com/3054484885/eda.git D:/eda-work
if ($LASTEXITCODE -ne 0) { throw '克隆失败，停止后续操作' }
Set-Location D:/eda-work
git merge-base --is-ancestor $publishedCommit HEAD
if ($LASTEXITCODE -ne 0) { throw '发布提交不在取得的分支历史中，停止继承' }
git switch --detach $publishedCommit
if ($LASTEXITCODE -ne 0) { throw '无法固定发布版本，停止继承' }
if ((git rev-parse HEAD) -ne $publishedCommit) { throw '提交不匹配，停止继承' }
. ./scripts/project-env.ps1
```

仓库需要认证时使用现有 Git 凭据；不要把 token 写进 URL、报告或命令文件。`D:/eda-work` 只是新机器示例目录，不应覆盖现有工程。已有干净克隆可 `git fetch origin` 后切到已确认提交；有未提交修改先保留并整合，不能 `reset --hard` 丢弃。

新代理依次读取 `AGENTS.md`、`.agents/team.json`、自己角色文件、M4.1 总规划、[4E 执行计划](../architecture/m4.1-n1b-4e-execution-plan.md) 和该提交最新阶段 JSON。存储/提取/来源行为还须读取 `docs/knowledge/README.md` 与 `architecture.md`。项目自有的 [jlceda-check-bindings](../../.agents/skills/jlceda-check-bindings/SKILL.md) 随仓库拉取。其余本地技能被忽略，不随克隆恢复；需要技能时按其来源清单重新取得 D: 上的项目副本，不能从未知内容执行安装指令。

## 重建与验证

在同一个已加载项目环境的无 profile PowerShell 中执行；每一步非零退出立即停止。已有环境直接复用，不重复安装：

```powershell
python -m venv .venv
if ($LASTEXITCODE -ne 0) { throw '虚拟环境创建失败' }
./.venv/Scripts/python.exe -m pip install -r requirements.txt -c requirements-evidence.constraints.txt
if ($LASTEXITCODE -ne 0) { throw 'Python 依赖安装失败' }
npm.cmd --prefix adapters/jlceda ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw '适配器依赖安装失败' }
foreach ($kernel in @('range', 'change', 'power', 'rail', 'endpoint', 'pcb-transform')) {
    & "./core/$kernel/build.ps1"
    if ($LASTEXITCODE -ne 0) { throw "原生内核构建失败：$kernel" }
}
npm.cmd --prefix adapters/jlceda run build:e5-job-runner
if ($LASTEXITCODE -ne 0) { throw 'E5 包装器构建失败' }
npm.cmd --prefix adapters/jlceda run build
if ($LASTEXITCODE -ne 0) { throw '适配器构建失败' }
$expectedRunnerSha = node --input-type=module -e "import { E5_JOB_RUNNER_SHA256 } from './adapters/jlceda/build/owned-e5-job-launcher.js'; console.log(E5_JOB_RUNNER_SHA256)"
if ($LASTEXITCODE -ne 0) { throw '无法读取已审查包装器身份' }
$actualRunnerSha = (Get-FileHash -LiteralPath adapters/jlceda/build/e5_job_runner.exe -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualRunnerSha -cne $expectedRunnerSha) { throw '本机构建与已审查包装器 SHA 不符；保留构建证据并停止，不覆盖身份常量' }
npm.cmd --prefix adapters/jlceda run test:e5-job-runner
if ($LASTEXITCODE -ne 0) { throw 'E5 包装器行为检查失败' }
npm.cmd --prefix adapters/jlceda test
if ($LASTEXITCODE -ne 0) { throw '适配器回归失败' }
./.venv/Scripts/python.exe -m unittest discover -s tests -v
if ($LASTEXITCODE -ne 0) { throw 'Python 回归失败' }
./.venv/Scripts/python.exe scripts/stage_feedback.py check
if ($LASTEXITCODE -ne 0) { throw '阶段反馈校验失败' }
```

六个原生内核的路径与顺序来自 [现有 CI](../../.github/workflows/stage-feedback.yml)。必须在 `npm test` **之前**完成内核及 E5 包装器准备：`source-module.test.mjs` 实际调用 endpoint 可执行文件，Windows 的 `owned-e5-job-launcher.test.mjs` 实际调用 `build/e5_job_runner.exe`；仅运行 TypeScript 构建不会产生它们。当前 CI 尚未包含 E5 包装器构建/身份检查步骤，因此不能把上述补全流程说成已由 CI 验证。

`build-e5-job-runner.ps1` 使用本机已安装 Visual Studio 并输出实际 SHA；编译器、Windows SDK 版本和构建路径变化可能改变输出。使用前记录本机工具链版本与构建输出，并与当前源码导出的 `E5_JOB_RUNNER_SHA256` 比较。当前 launcher **没有环境变量覆盖 SHA 的接口**；不能设置一个环境变量、自动改源码常量或复用旧机器 SHA 来宣称适配成功。不同则保留差异并 `blocked`，经专门构建身份审查后再改版本合同。包装器检查不是 EDA 冷重开或工程验证；上述仅为待运行继承入口，没有声称干净机或 limengpc 已验证。

## 私有证据恢复与历史回放

- 新的实际生产链入口见 [E5 协调器合同](../eda/owned-e5-coordinator-v1.md)，保存态消费见 [v2 合同](../eda/e5-candidate-lifecycle-v2.md)。完成上方构建及 SHA 检查后，在同一 D: 环境运行 `node adapters/jlceda/build/owned-e5-coordinator-cli.js D:/eda-private/request.json`。请求必须按合同固定实际 source/runtime/runner 路径与摘要，输出目录必须全新；私有运行时不随 GitHub 提供，不从公开示例编造有效请求。该命令即使退出 0，也只意味着 `candidate-chain-observed`，工程门禁仍为 blocked。
- 对协调器实际产物，以全新输出文件重新消费：`python scripts/build_e5_candidate_receipt.py --writer D:/eda-private/run/writer/supervisor-result.json --writer-final-inventory D:/eda-private/run/writer/final-project-inventory.json --seal D:/eda-private/run/saved-snapshot/snapshot-seal.json --reader D:/eda-private/run/reader/supervisor-result.json --output D:/eda-private/new-lifecycle-v2.json`。路径换成实际 D: 记录；它重新读取工程字节，不能用仅检查 checksum 的 `--verify` 替代。
- `knowledge/objects`、`knowledge/records` 是权威字节和版本关系，不能手改、去重删除或靠公开摘要重造。已有 `evidence_base.py backup/restore` 是唯一恢复入口；不另建一套存储。
- 如已有经核对的 D: 私有备份，先读知识手册，然后运行 `python scripts/evidence_base.py restore D:/eda-private/backup.zip D:/eda-private/restored`，目标必须为全新目录；随后以 `--root D:/eda-private/restored` 运行 `index`、`doctor`。示例路径需换为实际文件。索引是缓存，可以重建。
- 完整 EPRJ3 必须保留 manifest 的兄弟源目录并通过 `snapshot-project` 导入；只从 GitHub 获取清单或阶段 JSON 无法恢复电路。
- 已保存宿主运行可按 [限定页回放入口](scoped-host-export-replay.md) 审计。`scripts/verify_scoped_paired_export.py` 要求实际运行目录、独立固定的 `--expected-run-id` 与 `--expected-engine-sha256`；缺原件即记录 `blocked`，不能拼接不同运行或伪造回执。历史一致性不等于权威修订绑定、新鲜进程回读或 A1 放行。
- 真正重跑宿主还需 D: 上已核对身份的私有隔离运行时、完整源快照及对应参数。它们不随克隆提供；缺失时停在离线验证，不创建迁移目标或盲重试。

## 子节点结束时只清理可恢复产物

本轮新增两个只读回查入口：

- `python scripts/compare_jlceda_archive_records.py D:/eda-private/run/reader/project-archive.epro2 D:/eda-private/run/saved-snapshot/project --output D:/eda-private/new-record-comparison.json`，精确语义与预算见 [逐记录比较合同](../eda/archive-record-comparison-v1.md)。退出 0 也可能为 `blocked`，须读取报告状态与覆盖范围；不做 CRDT 最终化或工程归一化通过。
- `node adapters/jlceda/build/native-e5-endpoint-readback-cli.js D:/eda-private/run '<实际唯一 primitive ID JSON 数组>'`，见 [native 来源端点合同](../eda/native-e5-endpoint-readback-v1.md)。固定消费已完成的 native coordinator 运行，仅 CreateNew 写一份 `native-endpoint-readback.json`；已有该文件时用库函数只读重算，不能删除原结果后冒充首次运行。RA6E2 冻结适配器不支持其它工程，缺原件或换语料须明确 unsupported。

以上均在已加载项目环境的无 profile PowerShell 中运行，不启动 EDA。69 条来源脚网声明一致不能替代物理 pin-pad、完整边界身份、修订权威或 DRC。详细实际分母与未解项见 [阶段反馈](../progress/2026-12-24-M4.1-N1B-4E-E5-RECORD-ENDPOINT.md)。本轮保留唯一完整私有比较报告，删除了 8550 字节可复算中间摘要，没有创建第二份完整报告。

OpenBattery 后续入口必须是官方授权的真实扩展上下文：现成社区连接器仅提供团队 New Project 导入，不能当成本地 EPRJ3 intake。旧 native 导入的退出 95 与 `mutation_state=unknown` 保留；没有公开 per-run env/config 开关可赋予调用者扩展权限。不得修改 vendor 或内部权限表、伪造 extensionUuid，也不能把另一扩展获权当成 native CLI 获权。自有 [来源扩展](../../adapters/jlceda/eext-intake/README.md) 已构建；[隔离 UI](../eda/owned-extension-ui-v1.md) 已实际打开扩展管理器。只有用户在官方 UI 安装并开启外部交互后，才能观察该扩展的实际调用；当前尚无安装、授权或来源导入成功证据。

克隆后的当前包在 `distributions/eda-source-intake/eda-source-intake.eext`，其摘要和源码见同目录说明；无需复制旧 `.runtime` 构建缓存。重新构建只需已有适配器 TS 依赖与 Python，在项目环境下运行 `node adapters/jlceda/eext-intake/build.mjs`。保留一个当前分发包，旧包按 Git 提交取回。真实运行还需私有固定运行时和完整来源对象，公开包不附带这些材料。

本轮 [真实来源候选消费说明](../eda/real-module-candidate-replay-v1.md)提供无需新业务代码的已有 `enet_module_store.py import/resolve/query` 入口。原始 OpenBattery 双器件候选与 native ENET 子图已在本机私有知识库验证；新代理须从私有导入回执取得准确候选记录 ID，根目录为实际 `knowledge` 目录，不能把工作区父目录当成库根。两次已完成恢复只覆盖各自三个 ENET 消费记录，不是完整 EPRJ3 或 LIMENGPC 验收。安装确认未收到时不得自行安装 `.eext`，也不靠反复重发确认问题代替研发进展。

当前候选实验的 [发布回执](evidence/m41-source-candidate-replay-publication.json)区分 `publication_commit`（实验协议/记录）与 `source_implementation_commit`（未改动的业务实现）。取得后者可运行原有消费链；要继承本轮具体分母、未知与下一实验入口，应同时读取已确认的文档提交。最新元数据提交可能继续前进，不能把分支 HEAD 误称为原实验实现身份。

| 内容 | 留存与清理规则 |
| --- | --- |
| 已发布源码、合同、合成测试、阶段 JSON/Markdown | 留在 GitHub；本机仅保留一个当前开发克隆，历史版本按提交查询，避免复制多份目录。确认远端 SHA 后才可评估移除无改动旧 worktree。 |
| `adapters/jlceda/build`、明确的一次性构建目录、node_modules、编译中间文件 | 可从锁定依赖和源码重建；任务结束且无进程/证据引用后按精确路径清理。旧目录不能仅凭名字判断为垃圾。 |
| `.runtime/cache`、`.runtime/tmp`、Python 缓存 | 仅清理本节点自己产生、已释放的条目；不递归删除整个 `.runtime`，其中可能保存唯一真实运行证据。 |
| 一次性合成测试/恢复副本 | 核对可公开摘要、失败证据及必要原件已留存后，删除本节点专属副本；不删除测试引用的唯一输入。 |
| 原始 PDF/EDA、不可变 objects/records、唯一宿主原始回执、失败日志、私有备份 | 不因已上传阶段摘要而删除。只有现有备份完成实际恢复及 doctor、逐项核对后才评估冗余副本；保留至少一份可恢复的私有证据及其必要关联。 |
| 其他分支/worktree、既有未提交修改 | 根代理先核对 `git worktree list`、`git status`、相对远端的提交与公开范围；本子节点不越权删除或回滚。 |

E5 包装器由 Visual Studio 生成，`build/e5_job_runner.exe` 与 `build/e5_job_runner.obj` 均定位在适配器的构建目录。复跑现有验证时保留核对过 SHA-256 的 EXE，OBJ 只供编译。打开网页探针或直接运行分发核对器时，按本页从固定 GitHub 提交取所需文件即可，开发依赖按锁定清单恢复。

禁止 `git clean -fdx` 或对项目根、`knowledge`、`.runtime`、`backups` 批量递归删除：被忽略不代表可删除。Windows 清理必须先解析并检查绝对路径确实位于明确的 D: 任务目录，使用原生 PowerShell `-LiteralPath`，不跨 shell 拼接删除。结束记录写清实际删除路径/数量、保留原因和验证结果；未执行清理不能写成已清理。

阶段发布由根代理逐文件及待推提交历史检查，使用明确路径暂存，提交/推送后核对 GitHub 远端 SHA；配置了 CI 不代表 CI 已通过。不能 `git add .` 把意外构建、私有工程或原始运行数据混入公开提交。GitHub 查询入口是版本化阶段 JSON 及生成的 Markdown，不需要每个子节点复制整个项目。
