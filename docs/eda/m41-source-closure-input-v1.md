# M4.1 N1/N2 来源闭包输入合同 v1

日期：2026-12-15。状态：`planned`。

## 目的

本合同定义 N1/N2 使用的 machine-readable source-closure input。它把完整 EPRJ3 sibling snapshot、原理图 primitive locator、Device/Symbol/Footprint 依赖、PCB 跨源佐证、ENET 导出范围和未决阻塞统一绑定起来。它是候选派生和后续依赖解析的输入，不是工程验证结果，也不授权 EDA 写入。

现有 `M4.1-A1.4-FOOTPRINT-AUDIT` 与 `M4.1-A1.4-COVERAGE-AUDIT` 只能作为 `evidence_refs` 指向的审查记录。它们没有被拼接或复制成闭包事实；闭包输入必须由原始快照和导出证据重新构造。

## 核对修订覆盖的文件

`compileWitnessedPageClosure` 仅供可信集成程序调用。传入清单路径、完整文件集合、另存的 ENET 路径和字节、板、页、器件 ID、运行上下文、修订来源及独立核验接口。入口从原件重算清单、快照、绑定及导出。原件版本冲突时先停止，禁止修改旧快照以凑齐条件。

严格入口比较各文件的原始清单记录与主 `DOCHEAD`，也覆盖仿真父组、仿真图页和未分配 PCB。`version`、`updateTime`、`editVersion` 若出现，值须为字符串或有限数字。双方均未声明时允许省略，数值 `3` 和字符串 `"3"` 仍可等值比较。清单已声明而文件遗漏、字段类型错误或值不符时，返回文件位置与字段，在调用独立核验接口前停止。普通只读观察仍可用于定位差异。字段一致只通过版本预检，排除文件仍保留原有电气范围限制。

`AuthorityVerifier.verify` 必须按证据 ID 从独立来源取得同一次运行的修订和文件信息。成功回执包含 `inventory_sha256` 和覆盖该 ID 的完整 `artifacts`。顺序可以不同，类型、路径、字节数、摘要及所有绑定字段须逐项相等。测试替身、转述输入或自填 `verified` 都不能作真实核验。普通 CLI 尚无可信接口，保留两项修订阻断。

成功时查看 `coverage.revision_receipt` 中的运行、来源、ENET 路径、数量和声明摘要。此回执仅供追溯。N2 需要从原件独立重算 `observed_closure_id`，不能复制待核对的 ID。修订成立也不能改变 `emitted-only` 或解除其他阻断。

没有私有原件时可在已安装依赖的 D 盘开发树中运行合成回归。真实样本差异见 GitHub 的 `M4.1-N1-REVISION-FILES`。

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
if ($LASTEXITCODE) { throw '编译失败' }
node --test adapters/jlceda/test/independent-revision-witness*.test.mjs adapters/jlceda/test/source-closure*.test.mjs adapters/jlceda/test/scoped-multiunit-source.test.mjs
if ($LASTEXITCODE) { throw '修订或来源回归失败' }
```

## 核对仿真页同位号

仅在 D 盘开发树中对完整封存副本运行。输出放在工程目录外，已有文件会拒绝覆盖。只查结论时在 GitHub 搜索 `M4.1-N1-SIM-SCOPE`。

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
if ($LASTEXITCODE) { throw '编译失败' }
$manifest = Resolve-Path '.runtime/e5-owned-lineage-d2368d65fb6c/intake-snapshot/project/RA6E2.eprj3'
$out = Join-Path $PWD '.runtime/m41-simulation-scope.json'
node adapters/jlceda/build/source-project-cli.js --manifest "$manifest" --analysis simulation-scope --output "$out"
if ($LASTEXITCODE) { throw '审计失败或文件已存在' }
Get-FileHash -LiteralPath $out
```

`jlceda-simulation-scope-audit` v1 是单独的审计结果。先核对 inventory 中的路径、字节数和 SHA-256，再查 documents 中的父组、文档头和 META 原始行。manifest_version 和 header_version 分开保留。unparsed_rows 列出主文档外未解释的非空行，unparsed_atoms 记录主文档内未解释的图元、孤立属性及删除行。wire_lines 只统计活动 WIRE。行号从 1 起。

components 包含全部活动 COMPONENT，含无位号的图框。按属性行区分缺失、空白、非法、重复和已观察。每个 same_designator 数字对应 page_matches 中的 index 字段，不能直接用作该数组下标。由 page_uuid 在 pages 查文件，再按原始行复核各项 Device 和 Unique ID。重复位号声明可产生多个文本命中，最多比较 100000 对，超限拒绝。没有命中或没有 WIRE 均不能证明断开。此命令不运行仿真，不合并器件，不将结果送入网表或候选包，保留 simulation-files-unmapped。

## 复算 Protel2 与 ENET 原始网表

使用已封存的原始网表和独立给定的 ENET 工程 UUID。两个输入路径指向 D 盘上的对应原件。

```powershell
. .\scripts\project-env.ps1
python scripts/compare_jlceda_enet_v2.py --protel2 $protelPath --enet $enetPath --expected-project $projectUuid
```

当前识别嘉立创专业版样本的 `PROTEL NETLIST 2.0`。组件区读取成对字段及独立的 `*` 与 `]` 终止行，要求唯一位号和 Unique ID。网络区的网名去掉一个末尾分隔空格，端点读取首项位号和脚号，描述与电气类型不参与比较。ENET 的原始对象键提供 UID，冗余 Unique ID 和 Pin Number 如有声明须一致。原始编号保留前导零。报表记录两个字节摘要、按位号比对的 UID、按位号和脚号比对的具名端点，以及 ENET 空网端点。差异和空网样例限各 12 条，附原始行号或 JSON 指针。

标准输出的 `jlceda-protel2-enet-comparison` v1 使用 `candidate-checked`（退出 0）表示已观测组件 UID 和具名端点均相符，`blocked`（退出 3）表示有差异或没有具名端点。文件不可读、漂移、工程不符或格式无效时退出 1。范围始终为 `emitted-only`，修订权威为 `unknown`，ENET 的空网保持 NC 意图未知。Protel2 原件不提供独立项目身份。这份诊断不参与闭包升级。

## 顶层合同

```json
{
  "schema_version": 1,
  "kind": "m41-source-closure-input",
  "closure_id": "sha256:...",
  "source_project": {
    "snapshot_id": "...",
    "root_sha256": "...",
    "revision": "...",
    "project_uuid": "...",
    "manifest_locator": "..."
  },
  "scope": {
    "inventory_state": "complete|partial|unknown",
    "electrical_state": "emitted-only|design-wide|unknown",
    "pages": [],
    "boards": [],
    "pcbs": [],
    "simulations": [],
    "exports": []
  },
  "primitives": [],
  "logical_components": [],
  "dependencies": [],
  "relations": [],
  "coverage": {},
  "blockers": [],
  "evidence_refs": [],
  "status": "candidate|blocked"
}
```

所有 ID、SHA-256、修订和 locator 都必须来自同一声明的 source snapshot 或被明确绑定的同修订导出。`closure_id` 是该输入的派生身份，不能替代任何来源哈希。

A1.2 独立修订校验器对单页见证至少要求四类工件：`manifest`、`schematic-page`、`pcb-page`、`enet`。缺少任一类，返回 `required-artifact:<kind>` 为 `unknown`，并阻断校验，即使现有工件的修订权威已通过。四类必需工件须使用不同的规范相对路径，大小写变体视为同一路径。来源文件仍须按原始拼写匹配快照清单，ENET 路径须独立于快照清单中的全部文件。可选的范围声明可引用既有工件路径。以上检查验证提交行与文件路径，闭包仍须核对范围内的每一页、每个 PCB 及其导出。

## 关键对象

### `source_project`

`root_sha256` 必须绑定完整工程目录清单，不能只绑定 `.eprj3` manifest。`manifest_locator` 只能定位清单证据，不能证明电气覆盖。完整工程包含 sibling source directories；复制或验证时必须保留原理图、PCB、仿真、panel 和配置文件。

### `scope`

`inventory_state=complete` 只表示 sibling 文件清单覆盖边界完整，不表示电气内容完整。`electrical_state=emitted-only` 表示只对列出的 page/export 负责；`design-wide` 只有在同一 project/revision 下有全页、层次和隐藏网络覆盖见证时才允许；缺证据必须为 `unknown`。空数组不是“没有页面/网络”，而是未提供该范围。

`pages`、`boards`、`pcbs`、`simulations` 和 `exports` 每项至少包含 `uuid` 或明确的 source locator、`state`、`source_hash`/`export_hash`（适用时）和 `evidence_refs`。导出项必须声明 `page_uuid`、导出范围、生成修订和内容摘要。一个 emitted ENET 不能代表整个 EPRJ3。

### `primitives`

每个纳入 primitive 必须包含：

- `primitive_id`、`logical_component_id`、`designator`、`part_id`；
- `source_locator`：工程相对路径、页 UUID、atom/block/record 定位、字段路径和 source hash；
- `identity`：Unique ID、parent ID、Device、Symbol、Footprint 的原始值；
- `pins`：每个脚的原始 pin ID、名称、端点/几何 locator 和状态；
- `state`：`observed|unresolved|conflict|unsupported`。

缺少 Footprint locator、缺少脚、同一逻辑多单元半选、无法绑定 page/revision 或只有 ENET 属性而没有 source locator 时，该 primitive 不能为 `observed` 闭合，必须产生 blocker。

同一板卡和图页上的多单元器件可额外记录 `pin_basis=device-symbol-part`。此时 `device_symbol` 指向 DEVICE META 的 `/attributes/Symbol`，`source_part` 指向该 SYMBOL 内的 PART。每条 PIN、脚号与脚名都保存自己的原子定位。程序按完整单元集合核对同页 Unique ID、Designator、Device、PART 和物理脚号。缺单元、重复编号、跨 PART 属性或歧义声明均不能补出模板脚。模板脚的 `net=null`，`intentional_nc=unknown`。

逻辑分组成立只允许该组为 `candidate`。实例缺少直接 Symbol 时，`identity.symbol` 仍为 `missing`，单元仍为 `unresolved`。模板不证明实际几何位置、封装继承、PCB 对应关系或同修订。N2 对新分组逐项核对投影和 device-symbol 关系，旧版冲突记录仍可只读回放。边界端点若只有一条身份未决记录，`boundary-locator.unresolved_identity` 可保留该原理图记录及其冲突原因，不能替代端点映射。

N2 对直接脚和模板脚采用同一项检查。每个实例的 Device、Unique ID、位号和 Symbol 状态须与独立投影相符。按 PIN 原子 ID 一一核对定位、脚号、脚名及各属性出处，来源脚保持 `net=null` 和 `intentional_nc=unknown`，网名由导出证据单独提供。即使输入已标为 `blocked`，删脚、重复脚、改写定位或伪造 NC 也会停止观察。旧版缺脚记录仅在多单元冲突、实例缺 Symbol 且同时记录该实例的缺脚阻断和该组的身份歧义时保留只读兼容。

### `logical_components`

逻辑器件必须显式列出完整 primitive 集合和选择依据。不能只列 U1 的一个单元来代表四单元器件。`primitive_ids` 不完整、重复或与 source candidate 不一致时，状态为 `conflict`，候选派生拒绝。

### `dependencies`

每条依赖必须声明 `kind`（`device|symbol|footprint|model3d|pin|pad|pin-pad|revision|namespace`）、source identity、locator、resolution、目标 namespace 和证据。允许状态为 `observed|resolved|ambiguous|absent|unsupported|unknown|conflict`。`absent` 只有在对应 namespace inventory 完整且查询边界正确时才可使用；未返回、无权限和覆盖不足均为 `unknown`。

### `relations`

关系至少覆盖：`primitive-device`、`device-symbol`、`device-footprint`、`pin-net`、`pin-pad`、`schematic-pcb`、`source-export`。每条关系带 `from_id`、`to_id`、`state`、`evidence_refs` 和必要的 `source_locator`。PCB 派生 footprint ID 只能标为跨源佐证，不能未经关系证明替代源库 Footprint UUID。

## 闭包门禁

以下任一项成立，输入必须为 `blocked`，不得交给迁移写入：

1. 完整工程 snapshot、project UUID 或 revision 缺失/不一致；
2. 任一纳入 primitive 没有可回到原始 source 文件的 locator；
3. Device/Symbol/Footprint/3D-model/pin/pad/pin-pad 的必要关系为 `unknown`、`ambiguous`、`conflict` 或覆盖未证明；
4. ENET page/export 与 source page/project/revision 无同源绑定；
5. `electrical_state` 只有 emitted-only，却声称 design-wide；
6. 空 net 被解释为人工 NC，或缺失脚被隐式补全；
7. PCB 佐证与原理图身份冲突，或板内派生 footprint ID 未保留其派生性质；
8. 任何清单截断、未加载页、隐藏层次块和未解析成员没有显式列入 `coverage`/`blockers`。

`status=candidate` 只允许在所有必需输入存在且没有 blocker 时使用；它仍不等于 `reviewed`、`engineering_verified` 或 `validated`。本合同不包含 DRC/ERC、保存关闭重开、制造能力或电气功能验收。

## 与论文及既有合同的边界

- DocEDA 对本合同的落点是把文本/版面/器件/脚/网/拓扑/locator 分开表示并回链来源；不表示复现其抽取模型。
- Hardware Descriptions 对本合同的落点是厂商/格式适配器与公共依赖字段分离，并保留版本、结构和冲突；不表示完成跨格式解析。
- MuaLLM、BEIR、Lost in the Middle 属于后续候选检索、qrels 和证据编排评测；本合同不产生检索准确率或长上下文效果结论。
- 既有 `module-evidence-packet-v1` 继续作为 candidate-only 包合同；本合同是其上游 source-closure input，不新建第二份模块包。

## N1/N2 当前落点

RA6E2 当前已经有完整 sibling inventory、U1/H2 的部分 source locator 和 PCB 跨源观察，但 ENET 只覆盖 Schematic1/P1 emitted 范围，Footprint/pin-pad 闭包与全工程覆盖仍未证明。因此可构造的输入必须是 `status=blocked`、`scope.electrical_state=emitted-only`，并保留这些 blocker；不能由现有报告摘要直接生成 `candidate` 或 `validated` 输入。

## 全页核对与继承

在 D 盘的无配置 PowerShell 中从仓库根目录执行。LIMENGPC 和其他代理可先用公开的三页、两板合成工程验证归属与歧义处理。已安装锁定依赖时跳过 `npm ci`。

```powershell
. ./scripts/project-env.ps1
Push-Location adapters/jlceda
try {
    if (!(Test-Path node_modules/.bin/tsc.cmd)) { npm ci --ignore-scripts }
    npm run build
    if ($LASTEXITCODE) { throw '编译失败' }
    node --test test/enet-page-census.test.mjs test/source-closure-input.test.mjs test/source-netlist.test.mjs test/source-closure-topology-adapter.test.mjs
} finally { Pop-Location }
```

只有持有本次私有 E5 完整捕获和独立 ENET 解析记录的机器才能重算 RA6E2。首次生成时输出路径须不存在。已有保存结果时直接执行回放，保留旧证据。

```powershell
$run = (Resolve-Path .runtime/e5-owned-lineage-d2368d65fb6c).Path
$reader = Join-Path $run reader
$hostInfo = Get-Content -Raw -Encoding UTF8 "$reader/launch.json" | ConvertFrom-Json
$n1 = "$pwd/.runtime/m41-pages-n1.json"
if (!(Test-Path -LiteralPath $n1)) {
    node adapters/jlceda/build/source-closure-input-cli.js --manifest "$reader/input/project/RA6E2.eprj3" `
        --project-uuid $hostInfo.project_uuid --board $hostInfo.board_uuid --page $hostInfo.page_uuid `
        --enet "$reader/project-netlist.enet" --enet-profile observed-v2 --unique-id gge42 --unique-id gge7 --output $n1
    if ($LASTEXITCODE) { throw '来源核对失败' }
}
$raw = node adapters/jlceda/bench/replay-source-closure.mjs $run $n1 .runtime/real-enet-candidate-persistence/resolve.json
if ($LASTEXITCODE) { throw '回放不一致' }
$record = $raw | ConvertFrom-Json
$record.page_check.census.summary
$record.page_check.tree_summary
$record.result.status
```

- CLI 默认保留 `strict-v1`。显式 `observed-v2` 需要原始 ENET。快照 ID 纳入网表的父目录名、文件名、长度和字节摘要。`--snapshot-id`、`--revision` 仅核对已有证据。快照 ID、文件清单摘要及 E5 保存标识各有用途，均不能证明同修订。
- `scope` 保留板、父原理图、文件及头部定位，排除项保留原因。`coverage.page_census` 记录所有绑定页、活动页、选中器件归属、冲突数与完整普查的规范 JSON 摘要。唯一定位允许同时有封装冲突。空网不推断 NC。未定位、层次结构、隐藏网络和导出范围各自保留未知状态。
- 新回放从同一次只读捕获核对宿主工程树，重新生成 N1，并按规范化闭包 ID 比对。适配器要求调用方传入重新计算的 ID。独立性依赖这个读取过程，单独传递字符串没有来源认证作用。仅两份已登记文件摘要完全匹配的历史输入走原有受阻回放。新输入删除普查字段后无法按旧记录回放。
- 本次预期 `blocked`。CLI 退出成功只表示完成核对。原件、完整 JSON 和运行日志留在 D 盘。换机按 GitHub 中的阶段编号和文件摘要查询，无须复制构建目录。

### 核对同板多单元与 PCB 身份

在上面的捕获与构建环境中，用 `observed-v2-pcb` 生成独立的来源记录。它按原始属性检查所选的每个逻辑器件，保留旧 `observed-v2` 供历史复算。不要将旧记录、当前记录和模块参考实验的参数混用。

```powershell
$pcbInput = "$pwd/.runtime/m41-pcb-identity-n1.json"
if (!(Test-Path -LiteralPath $pcbInput)) {
    node adapters/jlceda/build/source-closure-input-cli.js --manifest "$reader/input/project/RA6E2.eprj3" `
        --project-uuid $hostInfo.project_uuid --board $hostInfo.board_uuid --page $hostInfo.page_uuid `
        --enet "$reader/project-netlist.enet" --enet-profile observed-v2-pcb --unique-id gge42 --unique-id gge7 --output $pcbInput
    if ($LASTEXITCODE) { throw '同板身份核对失败' }
}
$raw = node adapters/jlceda/bench/replay-source-closure.mjs $run $pcbInput .runtime/real-enet-candidate-persistence/resolve.json
if ($LASTEXITCODE) { throw '同板身份回放不一致' }
$record = $raw | ConvertFrom-Json
$record.pcb_identity.groups
$record.result.blockers | Group-Object code | Select-Object Count, Name
```

1. 先核对活动页和完整分件集合。在同板全部已绑定页面和唯一 PCB 上，原始 UID 与位号声明指向的实例集合必须完全一致，重复声明和冲突都保留。核对 PCB 的 META 板号、标题、父级与清单。其他板、仿真和未分板文件不能提供佐证。
2. 直接 Device、两份文件内各自唯一的 DEVICE/META、导出身份和 PCB 封装必须一致。显式 Symbol 和 Footprint 参与核对，缺失的原理图直接属性仍缺失。PCB 与 ENET 任一报告通道时要求两者文字一致。通道不能单独确定单元集合。
3. 逐个逻辑器件核对全部引脚、唯一编号焊盘、PAD_NET 局部引用和非空原始网名。每个成功的 `schematic-pcb` 关系只到 `identity-candidate`，保留两侧行号、摘要、ENET 指针和 matches。该证据没有独立验证物理脚位或工程修订。原有 correspondence 普查仍按单实例统计。
4. N2 从 E5 重算同一版本闭包并核对 ID，再按导出指针在原生回读中逐条注销已匹配的记录。该固定样本须恰有 69 个不同指针，U1 四单元 49 脚，H2 一个单元 20 脚。实际网表、焊盘和定位都参与比较。N1 剩余 16 项阻断，N2 另有一条阻断说明，候选为空。N2 文件摘要按 UTF-8 正文去末尾换行计算，私有文件不随交接上传。

### 复测一次完整回放

在 D 盘开发树根目录按上节加载环境、编译并确认原件可用。以下命令只输出耗时，需持有同一组私有文件。在 PWAY 上前后使用同一版本的 Node 和 Python，停止并行测试。每次启动一个新进程，计时覆盖启动、来源读盘、两次生命周期核对、候选判定和标准输出收集。计时后核对冻结正文，任一差异均中止。两次预热仅排除系统首次读入的影响，不能视为硬件冷启动结果。

```powershell
@'
const fs = require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
const args=['adapters/jlceda/bench/replay-source-closure.mjs','.runtime/e5-owned-lineage-d2368d65fb6c','.runtime/m41-pages-n1.json','.runtime/real-enet-candidate-persistence/resolve.json'];
const expected=fs.readFileSync('.runtime/m41-pages-n2.json','utf8').replace(/\r?\n$/,'');
const results=[];
for(let i=-2;i<11;i++){
 const t=performance.now();
 const got=cp.execFileSync(process.execPath,args,{maxBuffer:16*1024*1024,encoding:'utf8'});
 const ms=performance.now()-t;
 assert.ok(got.replace(/\r?\n$/,'')===expected);
 if(i>=0)results.push(+ms.toFixed(2));
}
console.log(process.version,results,results.toSorted((a,b)=>a-b)[5]);
'@ | node -
if ($LASTEXITCODE) { throw '回放失败或与冻结记录不同' }
```

本次只在同一次调用内复用已解析的工程对象。输入仍由清单和原始文件构建，禁止将外部提供的解析对象作为证据。文件大小仍有上限，读取时多取一个字节检测增长。实际计时与限制见[完整回放记录](../progress/2026-12-27-M4.1-N2-REPLAY-PERF.md)。

### N2 联合核对单元引脚与网络边界

N2 逐单元对照原理图投影的直接 Footprint。声明值、来源路径、页、文件摘要和定位必须一致。独立 ATTR 使用 `/value`，内嵌属性使用同一图元同一行的 `/attrs/Footprint`。双方都明确缺失时，仅允许带有该单元缺失阻断且实例未解决的 blocked 观察。若出现 `source-footprint-mismatch`，停止派生并回查原件。禁止从 DEVICE 声明、PCB、通道标识或导出属性补写。

在持有原始捕获的 D 盘开发树中用无配置 PowerShell 运行。仅从 GitHub 取回源码时可执行前三行合成测试。后续两项需要私有原件及原始路径绑定，缺失时停止，不改写历史回执。不要将标准输出中的工程数据上传。

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
node --test adapters/jlceda/test/topology-unit-pins.test.mjs
if ($LASTEXITCODE) { throw '反例验证失败' }
$raw = node adapters/jlceda/bench/replay-source-closure.mjs .runtime/e5-owned-lineage-d2368d65fb6c `
  .runtime/m41-pages-n1.json .runtime/real-enet-candidate-persistence/resolve.json `
  --unit-pair .runtime/m41-unit-pins-live
if ($LASTEXITCODE) { throw '联合回放失败' }
($raw | ConvertFrom-Json).unit_pair.summary
node adapters/jlceda/bench/replay-online-unit-pins.mjs
if ($LASTEXITCODE) { throw '扩展模拟回放失败' }
```

`--unit-pair` 限定本次 RA6E2 样本。核对既有全页派生正文摘要、保存清单、捕获身份及宿主原始回执摘要后，按单元图元 ID、UID 和脚号逐项消费。同号焊盘全部保留。152 个网络端点对应 154 条同号焊盘关联，另有 21 脚在所选拓扑之外。C1 的 1 脚保留仅导出状态，原始 Device 为空。CLI 成功只说明回放一致。

三个带配对路径的入口在一次 native 生命周期验证内生成端点投影和配对结论。先读取配对副本及侧车，固定其首次字节。随后执行原生前置验证、两项投影、两份原生清单复读、后置验证及正常退出确认。最后复读配对副本和侧车，校验独立进程及保存清单身份后才产生输出。两次原生验证均从磁盘重读，配对对象保留自己的回执。运行期间证据变化会阻断输出。[完整回放对照](../progress/2026-12-28-M4.1-N2-SHARED-PAIR-REPLAY.md)

最后一项读取分发目录的 0.13.0 包，用桌面观测值模拟网页宿主、工程树和板页环境。它检查两条回执及其拒绝路径，在同一模拟实例中切换文档，逐项比对两步菜单和严格 CLI 摘要，并复算 0.11.0 与 0.12.0 合成回执。真实网页安装、长文本复制、账号权限、同修订和物理映射仍须另外取证。

## 按记录回读封存模块

LIMENGPC 或其他代理只需结论时，在 GitHub 的 `docs/progress` 查询 `M4.1-N2-REPLAY-STORE`。无需下载工程、运行时和知识库。公开仓库可单独运行拒绝测试。下面的第二条 Python 命令需要已有的 D 盘私有库，在无配置 PowerShell 中从开发树根目录执行。

```powershell
. .\scripts\project-env.ps1
python -m unittest discover -s tests -p test_module_replay_store.py -v
if ($LASTEXITCODE) { throw '拒绝测试失败' }
$store = 'D:/eda agent/knowledge'
$id = '9c4141167d4083ad4e70a5b36069d94eface9adae9aafeb988ffca554d811cc3'
if (!(Test-Path -LiteralPath "$store/records/$id.json" -PathType Leaf)) { throw '缺少私有记录' }
python scripts/module_replay_store.py --root $store resolve --record $id
if ($LASTEXITCODE) { throw '不能确认记录与当前来源一致' }
```

默认只打印摘要。该记录对应 U1 与 H2 的 5 个单元、69 脚和 152 个网络端点。核对 `state=blocked`、`candidate=null`、`scope=emitted-only` 与 18 条阻断提示。原网表候选仍在上游，工程修订未知，物理映射未验证。新记录沿 E5 回读、原候选、规范化报告追溯至原始 ENET。记录类型为 `pipeline-run`，不进入检索。

只有需要原文时才添加 `--emit replay` 或 `--emit reference`。两者各返回一行带 LF 的私有字节，后者可作为[逐单元核对](../../adapters/jlceda/eext-online-probe/README.md#逐单元核对来源记录)的第三行。第一行摘要计入 LF，基准摘要去掉最后一个 LF。不要经 PowerShell 文本管道转换或将原文写入公开日志。

**仅封存同一份历史样本。** 已有记录时优先直接回读。要复核生成过程，先按上节构建适配器并准备已核对的原件与私有父记录。下面用子进程按字节传递基准，重复封存应返回相同记录 ID。脚本拒绝其他样本、字节差异和已被取代的来源。

```powershell
@'
import json, subprocess, sys
args = ['node', 'adapters/jlceda/bench/replay-source-closure.mjs',
        '.runtime/e5-owned-lineage-d2368d65fb6c', '.runtime/m41-pages-n1.json',
        '.runtime/real-enet-candidate-persistence/resolve.json', '--module-reference',
        '.runtime/m41-unit-pins-live']
ref = subprocess.run(args, capture_output=True, check=True).stdout
cli = [sys.executable, 'scripts/module_replay_store.py', '--root', sys.argv[1]]
result = subprocess.run(cli + ['freeze', '--replay', '.runtime/m41-n2-crosscheck.json'],
                        input=ref, capture_output=True, check=True)
if json.loads(result.stdout)['record_id'] != sys.argv[2]:
    raise SystemExit('unexpected record')
raw = subprocess.run(cli + ['resolve', '--record', sys.argv[2], '--emit', 'reference'],
                     capture_output=True, check=True).stdout
if raw != ref:
    raise SystemExit('reference mismatch')
print('same bytes, blocked')
'@ | python - $store $id
if ($LASTEXITCODE) { throw '封存或回读核对失败' }
```

恢复私有备份后按[恢复说明](../development/m41-recovery-and-cleanup.md)重建索引并检查资料库，再按 ID 读取。只恢复这五条记录可以回读派生结果。重新计算仍需完整来源目录与宿主回执。基准和扩展模拟共用桌面采样，不能据此认定真实在线工程也已通过。

## N1 命名保存节点原件清单

在同一已授权测试工程中按 A 首开、A 独立重开、B 首开、B 独立重开顺序采集。每槽保留原生 EPRO2、同期 ENET、IPC-D-356A 和 typed-pad JSON。独立修订见证随私有原件保存。

在 no-profile PowerShell 加载 `scripts/project-env.ps1`。运行 `python scripts/epro2_source.py --native-saved-node-control`，按槽位顺序传入四组 EPRO2、ENET。用 `--pcb-evidence` 传入四组 IPC、typed-pad。传入 `--expected-project`、`--expected-page`、`--expected-pcb` 和可选的 `--native-slot-manifest` 清单路径。

默认按原始归档成员清单严格比较。原生回放可显式选择 `--observation-v1`，增加 `normalized_repeat_equal`。该比较按文档类型和 UUID 排列独立文档，保留同键出现顺序、文档内记录顺序、完整壳与负载、数字值精度，以及墓碑和历史。仅比较副本忽略有效的 16 位小写十六进制 `DOCHEAD.client` 值，保留字段是否存在。其余 ZIP 成员仍要求清单完全相同，原始文件摘要与清单复读继续校验。该选项还允许受支持的二对二重复焊盘组通过唯一几何匹配逐对核对网络。单例数 `unique_pairs` 的含义不变，新字段 `matched_entity_pairs` 记录实际参与网络比较的实体对。歧义、重复图元身份、重复组未知网络、网络冲突和 IPC 正文变化仍按原始诊断阻断。该结果限于观察一致性，独立同修订权威和 N1 验收条件继续单独核验。

清单为最多 16 KiB 的严格 UTF-8 JSON。根对象包含 `schema_version`（整数 1）、`project_id`、`page_id`、`pcb_id` 和 `slots`。三个上下文 ID 须与命令行一致。槽位固定为 `a-first`、`a-reopen`、`b-first`、`b-reopen`。每槽包含 `node_id` 和 `artifacts`。同节点首开与重开 ID 相同，A 与 B 不同。每槽的工件键固定为 `archive`、`enet`、`ipc`、`typed-pads`，对应值为包含正整数字节数 `bytes` 及小写 SHA-256 `sha256` 的对象。CLI 校验显式传入的原件，清单无需包含路径。

核对通过时报告附带清单字节数与摘要。节点 ID 由调用方声明，`revision_authority` 保持 `unknown`。节点归属、跨文件同修订、设计覆盖及工程验收仍需独立证据。
