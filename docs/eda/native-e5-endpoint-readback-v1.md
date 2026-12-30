# Native E5 来源端点回读合同 v1

## 重复运行固定回放时预热 Python 依赖

在同一台 Windows 机器反复运行 E5 回放时，可一次预热已有 D 盘 `.runtime/pycache`。下面命令编译已安装的 Python 依赖，使用加载时校对源码哈希的字节码格式，跳过项目源码。后续用同一 Python、同一工作树的 `project-env.ps1` 运行回放。前置及后置核验仍各自读取证据和 Schema。没有缓存也可运行，旧缓存可删除后由相同命令重建。LIMENGPC 应使用自己安装的 Python 本地生成，查询 GitHub 报告无需生成缓存。[固定 RA6E2 对照结果](../progress/2026-12-28-M4.1-N2-DEPENDENCY-BYTECODE.json)

```powershell
. ./scripts/project-env.ps1
@'
import hashlib, json, os, py_compile, re, stat, sys
from datetime import datetime
from pathlib import Path
from jsonschema import Draft202012Validator, FormatChecker

cache = Path(sys.pycache_prefix).resolve()
project = cache.parents[1]
count = 0
for module in tuple(sys.modules.values()):
    origin = getattr(getattr(module, '__spec__', None), 'origin', None)
    if isinstance(origin, str) and origin.endswith('.py'):
        source = Path(origin).resolve()
        if source.is_file() and not source.is_relative_to(project):
            py_compile.compile(str(source), doraise=True,
                               invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH)
            count += 1
print(f'Compiled {count} dependency modules.')
'@ | python -P -B -
if ($LASTEXITCODE) { throw 'Python 依赖预热失败' }
```

## 按选区追溯边界脚的封装声明

在持有完整 E5 捕获的 D 盘工作树运行。使用无配置文件的 PowerShell 7.3 或更高版本，按下文构建适配器。原始输出含私有工程信息，仅在内存中筛选。

```powershell
. ./scripts/project-env.ps1
$run=(Resolve-Path .runtime/e5-owned-lineage-d2368d65fb6c).Path
$ids='["e1135","e1173","e1286","e1348","e7442"]'
$cli='adapters/jlceda/build/native-e5-coverage-cli.js'
$raw=node $cli $run --boundary-claims $ids
if ($LASTEXITCODE) {throw '边界查询失败'}
$raw | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(r.summary); for(const n of r.nets){const c=n.external.filter(p=>p.footprint_state==='instance-vs-device'); if(c.length)console.log(n.raw_name,c.length,n.external.length)} for(const k of ['nets','components','templates'])console.log(k,require('crypto').createHash('sha256').update(JSON.stringify(r[k])).digest('hex'))"
if ($LASTEXITCODE) { throw '边界统计失败' }
```

输入为活动页实例 ID 的完整选区。单个多单元器件必须选全。选择为空、重复、身份或脚覆盖不完整、跨页无法唯一定位时拒绝输出。按原始网名取同时含选中脚和外部脚的网。空串不建网，纯空白边界网名拒绝，未推断 NC。内部网、单端网、未连接脚和未触及网不在本视图内。

- `nets[].selected` 保留选中一侧的端点，`external` 逐脚关联 UID、原编号、导出指针、来源定位、焊盘和 PAD_NET。以 UID 查询 `components` 中的原理图、PCB 和器件属性出处。封装按文件绑定及 UUID 查 `templates`。
- `page_link` 为 exact 需要外部脚在活动页映射成功、全页普查唯一定位且实例和引脚均指向同一来源，否则保留 unresolved，`footprint_state` 表示封装声明关系，`pin.state` 表示实例焊盘与导出网名的核对结果。三个维度单独读取。缺少来源定位的端点仍计入外部脚分母。
- `device_pad_id` 只在声明冲突、来源脚明确、实例焊盘和引用唯一且另一模板有可读焊盘时比较局部 ID。absent 表示在该 PCB 文件器件声明的模板中未见该 ID。same-number 只表示该 ID 及编号相同。其余情况保留歧义、编号差异或未知。未执行替换，未模拟宿主重映射。所有结果均保持 blocked。

固定 RA6E2 选区的摘要和分母见[节点记录](../progress/2026-12-27-M4.1-N1-BOUNDARY-CLAIMS.md)。异机仅有 Git 仓库时可用 `node --test adapters/jlceda/test/source-coverage.test.mjs` 跑构建后的合成测试，无法据此重放私有工程。

## 核对选中单元的焊盘声明

在持有完整 E5 记录的 D 盘开发树中使用无配置 PowerShell 7.3 以上版本。按上文构建，保留完整的多单元器件。以下命令仅显示分母、差异、单元及 rows 摘要。

```powershell
. ./scripts/project-env.ps1
$run=(Resolve-Path .runtime/e5-owned-lineage-d2368d65fb6c).Path
$ids='["e1135","e1173","e1286","e1348","e7442"]'
$raw=node adapters/jlceda/build/native-e5-coverage-cli.js $run --selected-claims $ids
if ($LASTEXITCODE) {throw 'Selected claims failed'}
$raw | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(r.summary);for(const c of r.rows)console.log(c.uid,c.footprint_state,c.issues,c.primitives.map(p=>[p.part_id,p.pins.length]));console.log(require('crypto').createHash('sha256').update(JSON.stringify(r.rows)).digest('hex'))"
```

按 `rows[].primitives[].pins[]` 查原始脚号、名称、ENET 指针、模板焊盘和 PAD_NET。位号、UID、Device、板清单或 PCB 与导出封装不一致时，查看 `issues` 和 `designator_owners`，不要采用候选配对。原理图跨页归属不唯一或单元缺失时停止。声明比较限定在选中的导出脚，未统计模板额外焊盘。

`equal` 只计唯一同号模板焊盘及对应声明的非空网名完全一致。保留不同、空白、缺失、冲突、歧义和布局未解析状态。另查 `footprint_state` 与每个单元的直接属性。不能用相同网名、器件模板或 ENET 给缺失字段赋值，也不能由空网名推断 NC。旧端点回执已含逐脚候选，可按 ENET 指针交叉核对。本命令另查同板位号占用及局部焊盘 ID 反向冲突，不会更新原回执。

## 双网表回放

在原机的 D 盘工作树使用无 profile PowerShell，按本页说明构建适配器。下面逐份回放 OpenBattery 的四次历史观测。只读原生保存回执及另一次顺序读取的网表，标准输出包含私有来源，请勿上传。

```powershell
. ./scripts/project-env.ps1
$base = (Resolve-Path .runtime/m41-a1-20261226).Path
$nativeRun = Join-Path $base openbattery-e5
foreach ($name in 'openbattery-paired','openbattery-paired-check','openbattery-file-diag','openbattery-file-check') {
  $pairedRun = Join-Path $base $name
  $raw = node adapters/jlceda/build/native-e5-coverage-cli.js $nativeRun --paired-run $pairedRun
  if ($LASTEXITCODE -ne 0) { throw "回放失败 $name" }
  $raw | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(r.stored_fields,r.engineering_gate);for(const k of ['membership_changes','endpoint_changes'])console.log(k,r.netlists[k].length,require('crypto').createHash('sha256').update(JSON.stringify(r.netlists[k])).digest('hex'))"
  if ($LASTEXITCODE -ne 0) { throw "摘要计算失败 $name" }
}
```

将输出与[脱敏统计](../development/evidence/m41-native-e5-paired-replay.json)核对。另用 RA6E2 的原生目录替换第一参数时，四次均应返回非零且标准输出为空。回放核验原始路径、保存清单与副本、进程和窗口记录、原始响应、页与 PCB 归属及焊盘声明。各次 projectId 单独核对后，仅排除这个字段比较原理图 ENET 全文的解析结果。输出 engineering_gate 保持 blocked。命令成功只表示回放一致。

stored_fields 标识原回执保存的范围。digests-only 仅有两份摘要与非原子标志。counts-and-differences 增加正向计数和差异等字段。reverse-pins 另含反向缺脚和同名差异明细。旧格式仅接纳公开表中四个已知协调回执的原始字节摘要，并逐字段复算。新回执要求完整 endpoint-changes 结构。两项差集均为本次重新计算，原件未改写。摘要按原数组次序的紧凑 UTF-8 JSON 计算，不加换行。

membership_changes 按非空网名分组，endpoint_changes 按 UID 和原脚号各记一次，仅包含网名不同且至少一侧非空的端点。null 表示该侧缺少键，空串表示显式空名。same-members 和 different-members 比较该端点两侧所在网的全部成员，无法确定设计意图。重复实体焊盘单列数量。两侧同名但位号冲突的 12 个脚保留在 differences 的 identity_conflict 中，不计入 48 个端点。即使全部文件一致，仍无法推定共同修订、生产者身份、物理映射或连通性。

## 多单元原理图引脚回放

在已有封存回执的 D 盘开发树，用无配置 PowerShell 运行以下命令。只查结果时在 GitHub 搜索 `M4.1-N1-UNIT-PINS`，无需下载工程或构建目录。

```powershell
. ./scripts/project-env.ps1
npm --prefix adapters/jlceda run build
if ($LASTEXITCODE) {throw '适配器构建失败'}
$nativeRun=(Resolve-Path .runtime/e5-owned-lineage-d2368d65fb6c).Path
$paired=(Resolve-Path .runtime/m41-unit-pins-live).Path
$raw=node adapters/jlceda/build/native-e5-coverage-cli.js $nativeRun --paired-run $paired
if ($LASTEXITCODE) {throw '回放失败'}
$r=$raw | ConvertFrom-Json
$units=$r.bindings.unit_pins
if ($r.paired.mode -ne 'source-unit-pins-readonly' -or !$units.summary) {throw '缺少单元读数'}
$units.summary
$units.parts | Where-Object designator -in 'U1','H2' | Select-Object designator,subpart_name,direct_symbol_relation,@{n='pins';e={$_.pins.Count}}
$units.parts.pins | Where-Object { $_.no_connected -or $_.instance_nc.Count -or $_.pads.Count -ne 1 } |
  Select-Object primitive_id,number,name,no_connected,schematic_net,pcb_net,instance_nc,pads
```

需要重新采样时沿用下文封存副本、隔离运行时和全新输出目录。只用四参数只读入口，单参数会启动写入流程。

```powershell
node adapters/jlceda/build/owned-e5-coordinator-cli.js --sealed-unit-pins $requestFile $pcbDocumentUuid $savedInventorySha256
```

每侧最多 512 个单元或器件，每单元最多 256 脚，合计最多 2048 脚和 4096 条同号焊盘关联。完整图元 ID 识别单元，UID 下的脚号并集核对原理图 ENET。分别查看 missing、unmatched_nc、unmatched_templates 及 identity_conflicts。missing_from_host 只计原理图 ENET 有、宿主未返回的唯一编号。missing_from_schematic、missing_from_pcb 和 without_pad 按宿主引脚实例计，不能反推整板范围。网名空串和缺记录的 null 分开。

宿主 Symbol UUID 只用于在同一页文件选择候选模板。按来源 partId 选 PART，保留宿主单元名差异。按完整实例脚 ID 查 NO_CONNECT，并与宿主标记和两侧网名分别核对。name_differences 只比较宿主与原理图 ENET，另查模板脚名和 PCB 的空名。不得补写直接 Symbol、认定物理映射或推断工程 NC。宿主依次采样，回放复核同次回执，不能证明同一修订或独立人工复核。

## 核对原理图名称字段

沿用上一节的构建和两份封存回执。仅接受多单元引脚模式。以下命令重新核对已有绑定，不启动 EDA。

```powershell
$nativeRun=(Resolve-Path .runtime/e5-owned-lineage-d2368d65fb6c).Path
$paired=(Resolve-Path .runtime/m41-unit-pins-live).Path
$raw=node adapters/jlceda/build/native-e5-coverage-cli.js $nativeRun --binding-names $paired
if ($LASTEXITCODE) {throw '名称回放失败'}
$n=($raw | ConvertFrom-Json).binding_names
if (!$n.summary) {throw '缺少名称读数'}
$n.summary
$n.device_name_declarations | Select-Object designator,@{n='line';e={$_.source.line}},@{n='footprint';e={$_.footprint.host_relation}}
```

按 `rows` 的工程文件、文档、图元和行定位 COMPONENT。分别检查 attrs 内的 DeviceName、SymbolName、FootprintName。每个字段只解析一次嵌套 JSON 字符串，最多 4096 个 UTF-8 字节。字段缺失为 missing，内层 uuid 为空串为 empty。重复键、格式错误、缺 uuid 和超限均为 invalid。当前仅把 32 位小写十六进制 uuid 记为 explicit。对照编号缺失或格式不符时，关系为 unknown。

分别查看 host_relation、direct_relation 和 enet_relation。仅按 DeviceName 的编号在同一文件查 DEVICE，结果单列在 device_name_declarations。其封装与宿主的差异不计入名称字段的 host_different。名称吻合不能填补直接声明，也不能证明器件继承、修订或物理映射。

## 只读核对来源 PCB 的器件与焊盘位置

在有完整私有回执的 D 盘开发树中，使用无配置 PowerShell，按下节构建适配器后离线复算。无原件时可查[公开汇总](../progress/2026-12-27-M4.1-N1-PAD-PLACEMENT.json)，或运行下节的合成测试。

```powershell
. ./scripts/project-env.ps1
$nativeRun=(Resolve-Path .runtime/e5-owned-lineage-d2368d65fb6c).Path
$paired=(Resolve-Path .runtime/m41-placement-live).Path
$raw=node adapters/jlceda/build/native-e5-coverage-cli.js $nativeRun --paired-run $paired
if ($LASTEXITCODE) {throw '回放失败'}
$r=$raw | ConvertFrom-Json
if ($r.paired.mode -ne 'source-placement-readonly' -or !$r.bindings.placement_summary) {throw '缺少位置读数'}
$r.bindings.placement_summary
$r.bindings.pcb | Where-Object designator -in 'U1','H2','H4' | ForEach-Object {
  $_.designator
  $_.placement.pads | Group-Object state | Select-Object Name,Count
}
```

需要重新采样时，只能沿用下文封存副本、隔离运行时和全新输出目录的约束。保留只读参数，单参数命令会进入写入流程。

```powershell
node adapters/jlceda/build/owned-e5-coordinator-cli.js --sealed-placement $requestFile $pcbDocumentUuid $savedInventorySha256
if ($LASTEXITCODE) {throw '保留失败记录并停止'}
```

本模式在 PCB 网表导出前后两次读取器件锚点、角度、层和[关联焊盘](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_primitivecomponent.getallpinsbyprimitiveid.html)。只接受两次相同的投影。按完整 ID 关联首轮所属器件、编号、网名和 PAD_NET，保留同号不同 ID。每侧最多 512 个实例，PCB 最多 4096 个关联焊盘，另受原帧预算约束。来源缺封装时模板保持 null。只用 `--paired-run` 回放位置模式，`--binding-declarations` 保持限定在 `--sealed-bindings`。

逐行查 `bindings.pcb[].placement`。source 是来源器件位置，host 是宿主读数，relation 严格比较四个数，JSON 负零按零处理。pads 中 declaration 保留 PAD_NET 定位，template 存原始模板中心、角度、层、偏移及定位。数值缺失或不支持时输出 null。exact_templates 的分母是读到的关联焊盘，不能证明模板中没有其他焊盘。不得用网名或编号单独恢复位置。

本次样本的离线复算方法如下。按模板定位核对文件摘要，在同一 FOOTPRINT 文档取唯一 CANVAS 原点。仅对有直接模板、顶层放置、整直角的样本，计算 `器件来源锚点 + R(器件来源角度) × (模板中心 − 原点)`，其中正 90° 将 (x,y) 变为 (−y,x)。按十进制比较两轴最大绝对差。另测忽略原点以及旋转前加、减模板偏移的对照组。0.05 mil 只用于描述这批读数在 0.1 mil 网格上的差值分布。未验证吸附规则、底层镜像、任意角度、铜形、物理针序或共同修订，不把这种计算当作工程准入条件。

## 核对桌面来源实例的器件与封装标识

在持有封存工程和原始运行证据的 D 盘工作树中用无配置 PowerShell，按下文构建适配器。优先离线复核。仅输出统计，完整回执含私有库标识。

```powershell
. ./scripts/project-env.ps1
$nativeRun=(Resolve-Path .runtime/e5-owned-lineage-d2368d65fb6c).Path
$paired=(Resolve-Path .runtime/m41-livebind-final).Path
$raw=node adapters/jlceda/build/native-e5-coverage-cli.js $nativeRun --paired-run $paired
if ($LASTEXITCODE) {throw '回放失败'}
$r=$raw | ConvertFrom-Json
if ($r.stored_fields -ne 'source-bindings') {throw '回执类型不匹配'}
$r.bindings.summary
```

沿用上面的两个目录，进一步核对同一文件内的器件库声明。只接受已封存的来源实例回执。缺件、模式不符或摘要不符时停止。无需重新打开 EDA。

```powershell
$raw=node adapters/jlceda/build/native-e5-coverage-cli.js $nativeRun --binding-declarations $paired
if ($LASTEXITCODE) {throw '库声明回放失败'}
$d=($raw | ConvertFrom-Json).binding_declarations
if ($d.inheritance -ne 'not-applied' -or $d.engineering_gate -ne 'blocked') {throw '状态不符'}
$d.summary
$d.shared_documents | Group-Object { $_.schematic.document_type } | Select-Object Name,Count
```

按 schematic 或 pcb 原顺序和 source 定位实例。仅凭直接且明确的 Device 查同一文件内唯一有效的 DEVICE META。symbol 和 footprint 的 source 指向待查字段，只有 explicit 才有可用编号。target 为该编号对应的同文件文档，wrong-type 和 not-found 单列。host_relation、direct_relation 和 enet_relation 分别比较库声明与宿主、实例直接属性和导出值的编号文本。同号仍需检查 target 和版本。direct_unresolved_host_equal 仅统计缺少明确直接值且库声明与宿主同号的项，不计入已解决项。

shared_documents 只比较两文件共有编号的嵌入库文档。核对 same_type、version_relation 和 same_id_order 后，按 differences 的双侧行号查原件。按原始 ID 比对类型、删除状态与解析后的数据，fields 列出变化的顶层键，单侧缺记录用 null 行号。没有比较外壳、票据或原始字节。不要自动翻转纵坐标、认定几何等价或据此接受共同修订。

版本仅比较安全整数或不超过 256 个 UTF-16 代码单元且非空白、无 ASCII 控制字符的字符串。其他显式值标记为 version_state=unsupported，缺失和不支持均不判相等。原件按定位回查。

如需在已批准的隔离环境重新采样，沿用下节封存清单、请求和全新输出目录约束，单独执行以下只读命令。保留模式参数，单参数入口会启动另一条写入流程。

```powershell
node adapters/jlceda/build/owned-e5-coordinator-cli.js --sealed-bindings $requestFile $pcbDocumentUuid $savedInventorySha256
if ($LASTEXITCODE) {throw '保留失败记录并停止'}
```

PCB 在获取网表前后各读一次器件。原理图在导出网表后连续读取两次 part。每侧检查文档、标签、图元、UID、位号和关联值，仅覆盖返回并关联到该侧网表的实例。两侧独立统计，不能证明跨板配对、原子快照或全部层次页覆盖。一般双网表模式仍按原有规则拒绝来源缺项。

- 每个原理图单元比较 Device、Symbol、Footprint，每个 PCB 器件比较 Device、Footprint。按图元区分多单元。每项分别保留 host、direct、exported。宿主未返回引用时记 null，直接属性缺值与显式 null 分开。PCB Device 支持嵌套的 `host.uuid.uuid`，只取对象编号，不按名称推断。
- `equal-uuid` 只表示编号文本相同。库标识另存，不参与这个相等判断。本例两次独立运行的 PCB 库标识等于各自副本的工程标识，不能作跨工程稳定键。直接属性未解的数量独立统计，宿主与网表一致也不回填来源。输出保持 `engineering_gate=blocked`。
- 回放重新核对原始帧、输入、同次副本的标识以及历史原理图 ENET 除 projectId 以外的内容。无私有材料时，在已构建的 D 盘开发树执行 `node --test adapters/jlceda/test/paired-netlists.test.mjs` 复核合成样例。

## 核对双网表导出前后的工程清单

在上面的环境中复用 `$base` 和 `$nativeRun`。以下两次均读取 OpenBattery 封存件的独立副本。仅在持有原件的机器执行。

```powershell
foreach ($name in 'openbattery-census-stable','openbattery-census-repeat') {
  $raw = node adapters/jlceda/build/native-e5-coverage-cli.js $nativeRun --paired-run (Join-Path $base $name)
  if ($LASTEXITCODE -ne 0) { throw "清单回放失败 $name" }
  $raw | node -e "const x=JSON.parse(require('fs').readFileSync(0,'utf8')).netlists.census; console.log(x.summary,x.board_ids,require('crypto').createHash('sha256').update(JSON.stringify(x)).digest('hex'))"
  if ($LASTEXITCODE -ne 0) { throw '清单摘要失败' }
}
```

两次 census 的紧凑 JSON 摘要均为 `cdeae6542087705330b45b6013c3ef76d6209e086c4b06d06deee115cf9b4200`。原始数据位于各次 pcb-reader/probe-result.json 的 `/host_observation/editor/handshake/payload/pair/census`，前后帧分别为 before、after。全新实验依照下节独立副本约束，使用新输出目录并指定以下模式。

```powershell
node adapters/jlceda/build/owned-e5-coordinator-cli.js --sealed-census $requestFile $pcbDocumentUuid $savedInventorySha256
if ($LASTEXITCODE -ne 0) { throw '保留原始失败记录，停止本次实验' }
```

在 PCB ENET 前、原理图 ENET 后，分别读工程树、[板](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_board.getallboardsinfo.html)、[图页](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_schematic.getallschematicpagesinfo.html)和 [PCB](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_pcb.getallpcbsinfo.html)。每组上限 512 KiB，总帧上限 5 MiB，画布一致性等待上限 10 秒，整次握手上限 30 秒。板按名称与清单唯一绑定，板列表单独返回的 uuid 与 zIndex 必须逐项核对，未返回时记 null。工程树的 board_identity 保留原值。图页按 UUID 比对，包括父级与标题栏字段。仅容许清单项目重排。

RA6E2 在板列表和工程树返回不同标题栏字段，未分配 PCB 的父板字段也有缺失。该回执不合格。OpenBattery 两次清单一致，但 pcb_count 提示仍与 profile 不符。DMT 清单描述工程内容，不能证明导出器读取了哪些页、共同修订、物理脚位对应或 DRC。

## 回放桌面实例引脚

复用上面的环境和 `$base`、`$nativeRun`。下面两次来自同一封存件，使用独立目录和新进程。命令只回放本机私有证据，完整输出不能公开。缺少原件时可运行合成测试，不能据此复现真实宿主结果。

```powershell
foreach ($name in 'openbattery-instance','openbattery-instance-check') {
  $raw = node adapters/jlceda/build/native-e5-coverage-cli.js $nativeRun --paired-run (Join-Path $base $name)
  if ($LASTEXITCODE -ne 0) { throw "实例回放失败 $name" }
  $raw | node -e "const x=JSON.parse(require('fs').readFileSync(0,'utf8')).netlists.instance_pins;console.log(x.summary,require('crypto').createHash('sha256').update(JSON.stringify(x)).digest('hex'));for(const c of x.parts)if(c.designator==='U6')console.table(c.pins.map(p=>[p.number,p.no_connected,p.schematic_net,p.pcb_net,p.physical_pad_count]))"
  if ($LASTEXITCODE -ne 0) { throw "缺少实例信息 $name" }
}
```

两份 `instance_pins` 的紧凑 UTF-8 JSON 摘要均为 `946eadb387e86314934b4a9d663819fee389bb880d35f4c681a9b1ddb8a307a9`。每个元件保留原理图定位信息，脚按图元 ID 排序。查询时按工程、板、页、UID 与图元 ID 复核身份，位号仅供显示。模板使用该实例绑定的符号子部件，核对完整的元件图元 ID、短横线、局部引脚 ID 拼接值和原脚号。这个规则只在本次 4.1.128 样本观察到。不同图元的同号脚各自留存，共用同一逻辑网表声明。实例名与导出名分别记录。

若另做实测，遵守下文的桌面封存和独立副本要求，指定全新的输出目录。模式参数必填，禁止省略后直接传请求文件，那会进入保存流程。

```powershell
. ./scripts/project-env.ps1
node adapters/jlceda/build/owned-e5-coordinator-cli.js --sealed-instance-pins $requestFile $pcbDocumentUuid $savedInventorySha256
if ($LASTEXITCODE -ne 0) { throw '保留失败帧与进程证据，停止本次实验' }
```

顺序读取 PCB 及原理图普通元件。每次调用 getAllPins 后复查上下文，最后等待画布稳定再读原理图 ENET。单页最多 512 个普通元件，每件 256 脚，总量 2048 脚，仍受 5 MiB 帧限制。仅接纳元件 UID 唯一、子部件明确、原理图实例与 ENET 可全量核对的样本。多单元共用 UID、脚号漂移、超限或字段缺失则阻断。非连接标记读到 undefined 时记 null，不能当作 false，字段被删除则拒绝回放。true 也不证明设计意图。两次宿主均未提供板 UUID，保留清单绑定方式。不可据此推断完整导出范围、共同修订、换脚依据、实体连通或 DRC。

## 核对同次导出的 EPRO2

在原工作树中使用无 profile PowerShell，先构建适配器。将下节的两个原始运行目录分别解析成 `$run`。此选项复用工程树检查、两次生命周期核对以及前后文件清单校验，不访问 EDA 或生成解压副本。

```powershell
. ./scripts/project-env.ps1
$raw = node adapters/jlceda/build/native-e5-coverage-cli.js $run --archive-tree
if ($LASTEXITCODE -ne 0) { throw '归档或运行证据不可绑定' }
$report = $raw | ConvertFrom-Json -Depth 100
$a = $report.archive_comparison
$a.documents | Select-Object doc_type,host_pointer,head_line,meta_line,archive,ordered_body_payloads_equal
$a.default_sheet
$raw | node -e "const a=JSON.parse(require('fs').readFileSync(0,'utf8')).archive_comparison; console.log(require('crypto').createHash('sha256').update(JSON.stringify([a.boards,a.documents])).digest('hex'))"
```

最后一行应匹配[公开统计](../development/evidence/m41-native-e5-archive-tree.json)的 `matched_rows_sha256`。摘要覆盖原顺序板和文档数组的紧凑 UTF-8 JSON。不要上传原始输出。仿真文件的 host_pointer 为 null，按封存清单和归档匹配。BOARD 的 UUID 是归档中的实际记录，宿主树关联方式仍以 board_identity 为准。CONFIG.defaultSheet 只与清单 default_sheet 比对，另记录同 UUID 的文档类型。下节提示 default_sheet-not-in-profile 只表示未命中 profile.sheets。RA6E2 命中 DEVICE，OpenBattery 值为空，两者业务含义均保留 unknown。

内部传输使用 v1 `native-e5-archive-request` 单行 JSON，包含工程名、默认值、板、文档及长度。其后按顺序传递原始归档和各文档文件的字节。头部上限 1 MiB，单份设计文件及解压后的 EPRU 各限 8 MiB，二进制输入合计上限 32 MiB，归档仍受原始 reader 786432 字节上限约束。只支持根目录单个 EPRU、project2.json 和可选 IMAGE/ 目录项。Python 返回 v1 `native-e5-archive-comparison`。TS 核对身份、摘要和数量，失败时 CLI 返回非零与 blocked。子进程所用入口固定，不从文档读取命令或打开路径。

设计文件的 DOCHEAD 与 META 行号从 1 开始，archive 中为解压后成员行号。校验双方 META 并拒绝改名、改父级等修改记录。仅含整数 updateTime 的单条 META_MODIFY 单列，不充当修订。嵌入库仅统计类别并检查控制行，另对默认值所指 DEVICE 检查身份，不验证库正文。RA6E2 的一个嵌入 SYMBOL 有 ticket 为 null 的 PART，不能据此放宽设计文档的票据检查。

记录总数含 DOCHEAD。有序正文比较排除 DOCHEAD，分别按类型和解析后的 payload、完整 shell 和 payload 比较。unmatched 两项给出按类型和内容计数后各侧的余量，不判定图元增删。axis_field_diagnostic 仅检查唯一同类型同 ID 行的 y、startY、endY、dotY1、dotY2 顶层数值，反号按字段计数。精确数字词法、行 ID、历史与指针另见[逐记录工具](archive-record-comparison-v1.md)。不进行坐标变换、日志重放或工程等价判定。返回候选仍须看 engineering_gate、revision_authority 与 enet_page_scope。

## 单独核对宿主工程树

在已构建适配器的原工作树，用无 profile PowerShell 只读重算。入口只接收现有运行根目录，向标准输出写一份本地报告，原始报告包含路径与文档身份，不要公开。

```powershell
. ./scripts/project-env.ps1
foreach ($dir in '.runtime/e5-owned-lineage-d2368d65fb6c','.runtime/m41-a1-20261226/openbattery-e5') {
  $run = (Resolve-Path -LiteralPath $dir -ErrorAction Stop).Path
  $result = node adapters/jlceda/build/native-e5-coverage-cli.js $run --project-tree | ConvertFrom-Json -Depth 100
  if ($LASTEXITCODE -ne 0) { throw '工程树校验失败' }
  $result.summary
  $result.manifest_hint_discrepancies
  $result.documents | Select-Object doc_type,uuid,board,parent,path,head_line,meta_line,host_pointer
  $result.outside_tree | Select-Object doc_type,uuid,path,reason
}
```

入口复用下述完整回执、原始帧和封存目录复核。只支持本次两份样本所用的文件夹格式和宿主树形态。以清单名称核对宿主工程名称及显示名。对每个板名只允许一个清单 UUID，再逐个消费 SCH、页、PCB 和拼板的唯一 UUID，检查名称、所属板、父级及源文件 DOCHEAD 与 META。宿主未提供板 UUID 时保留清单关联依据。未分板 PCB 只核对身份，仿真文件单列。缺漏、额外文档、身份矛盾或不支持的树节点和 profile 类别均拒绝。顶层 pcb_count 和 default_sheet 与 profile 的差异原样保留为提示，两者的业务含义尚未证实。

host_pointer 相对 reader/probe-result.json 中解析后的 host_observation.editor.handshake.frame.reply.json，行号从 1 开始。公开[统计与摘要](../development/evidence/m41-native-e5-tree.json)不含完整行。用同提交的 Node.js 返回值 r，按原顺序取 JSON.stringify([r.boards,r.documents]) 及 JSON.stringify(r.outside_tree) 的 UTF-8 SHA-256，分别对照 matched_rows_sha256 和 outside_tree_sha256。不要经过 PowerShell 重排再计算。工程树成员关系无法证明 ENET 导出覆盖、仿真与层次范围或共同修订。

## 选中端点回读

状态：来源声明候选。工程门禁始终 blocked，不授权目标写入、不替代 A1 修订权威。仅消费已经完成的 native E5 运行，不启动 EDA。

固定输入为规范 D 盘 native run root 与显式 primitive ID 数组（1–512 个唯一非空 ID，单个最多 128 字符）。不接受 caller verified、外部拓扑、边界裁剪、伪造生命周期或任意 Python/JS。库函数只读；CLI 把一份结果以 CreateNew 写入该 run root 的 `native-endpoint-readback.json`，拒绝覆盖。

先固定读取 coordinator、writer/reader launch/lifecycle/probe/job/supervisor、writer final inventory、saved snapshot seal、reader archive request，以及实际 EPRO2/ENET 字节。用固定仓库 Python `build_e5_candidate_receipt.build_v2` pure 函数重新核对既有生命周期，不落第二份 v2 文件。Python 子进程继承 D 盘项目环境，不安装依赖；代码与导入路径固定，不插值数据。v2 candidate 只说明其已实现的字段/字节关系一致，不能认证生产者或 OS 修订权威。

另外核对 native Job raw stdout 与 parsed receipt、host receipt 摘要、run/PID/process creation、snapshot/root、reader project ID 与路径、engine、session/renderer/invocation 关联。将原始 renderer `frame.reply.json` 严格解析后，只允许 main process 对两件工件补入实际 SHA-256，再与 normalized payload 完整比较；分别复算文件/base64/bytes/digest。替换 ENET、跨 run 混配、漏改/伪改 frame 都拒绝。自洽伪造仍不构成认证，输出保留 `producer_authenticated=false`。

从同一 sealed project 的实际字节调用 `observeProjectReadOnly`、`projectScopedMultiunitEndpoints`。RA6E2 保留原有冻结清单与多单元定位器。OpenBattery 1.9.3 仅接受冻结清单 SHA-256 `b9abe8c76295043fb144d541829c020a641b37d10ccc54644ccf0f811133b496` 与指定板、原理图、PCB 和 R1/LED1 两个实例。其他样本不支持。

OpenBattery 的 `touched_net_comparison` 以板及唯一实例 ID 关联 SCH 和 PCB。沿每个 ENET 端点核对实例、引脚来源、同号唯一模板焊盘与 PAD_NET，反查触及网络上多出的 PCB 声明。外部端点只作参照，不归入模块。相等仍为来源声明候选。实例 Footprint 缺失时保留 unknown，单独对照设备 META 与网表声明，不推断继承。

在仓库根加载项目环境、构建适配器后，可在原机只读重算本轮私有运行。该入口不会再次启动 EDA 或覆盖首次结果。

```powershell
. ./scripts/project-env.ps1
node --input-type=module -e "import {resolve} from 'node:path';import {observeNativeE5EndpointReadback as read} from './adapters/jlceda/build/native-e5-endpoint-readback.js';const r=await read(resolve('.runtime/m41-a1-20261226/openbattery-e5'),['e1599','e1651']);console.log(r.pin_pad_net_candidates.summary,r.touched_net_comparison.state,r.blockers)"
```

输出保留全部选中脚、全部触及网络及所有外部端点，不接受调用方提供或删减边界。逐条记录 source PIN、footprint PAD、PCB PAD_NET、ENET locator、号码/名称/网络与比较状态；没有数据不能算相等、NC 或 0。另列所有 unresolved external endpoints、实例 Footprint/META 继承候选、未出现或未解释的 pinMap/pinSwap/pinSwapInfo，以及 immutable revision、设计全覆盖、物理 pin-pad 和 DRC blocker。

当前真实样本的目标分母不是硬编码成功条件：选择 U1 四单元与 H2 时，现有投影预计产生 5 primitives / 2 logical components / 69 pins / 8 internal nets / 32 boundary nets / 83 external endpoint references，其中 GND 的 C1/gge23/1 来源身份未解。所有计数从此次输入重算；候选即使 69 声明一致，完整边界、封装继承、物理映射和 A1 均未通过。

完成前重新读取全部固定侧车、ENET/EPRO2、writer 保存态与 sealed/reader 三份完整清单；任一变化拒绝。原始数据仍是数据，不执行其中命令。论文关联限于 DocEDA 的分层来源和 Hardware Descriptions 的声明/物理语义分离，本节点没有模型准确率、DRC 或制造验收结论。

每次回放在一个临时 Python 子进程中分别运行两次生命周期核验。Node 在捕获固定输入后发起第一次，在完成观测、侧车回读和清单重枚举后发起第二次。每次从磁盘重新读取源文件与 schema。两次回执须完全相同，第二次之后等待子进程正常退出，再完成最后一次 Node 侧车回读。每阶段限制 30 秒和 1 MiB 响应。异常、额外输出、超时或退出未确认均终止回放。回执仍只说明封存来源的一致性观察。

## 全页与同板声明覆盖回放

从同一运行重算覆盖分母时使用以下只读入口。它不接受选区或外部报告，只向标准输出写一份 JSON。请在已构建适配器的仓库根目录使用无 profile PowerShell。原件仅在私有运行目录，克隆仓库后可用 `node --test adapters/jlceda/test/source-coverage.test.mjs` 验证合成反例。

```powershell
. ./scripts/project-env.ps1
$run = (Resolve-Path -LiteralPath '.runtime/m41-a1-20261226/openbattery-e5').Path
$json = node adapters/jlceda/build/native-e5-coverage-cli.js $run
if ($LASTEXITCODE -ne 0) { throw '来源回放失败' }
$report = $json | ConvertFrom-Json
$report.summary
$report.differences | Format-Table
$report.exported | ForEach-Object {
    $ref = $_.designator
    $_.pins | Where-Object state -eq 'conflict' |
        Select-Object @{n='器件';e={$ref}},number,net,@{n='PCB';e={$_.pcb.net}},pointer
}
```

沿用 native 工件与生命周期复核，分别统计当前上下文页全部活动图元、该次完整 ENET 的全部键与引脚、同板各页的 UID 组和该板已绑定 PCB 的 PAD_NET。其余文档只记录来源与比较范围。多单元原理图允许有证据的分组，PCB 按唯一实例保守配对。跨页重复 UID、位号或 Device 不一致、重号焊盘、空网名和缺失信息均不得推断相等。按 PCB 文档、器件实例和本地焊盘 ID 核对声明唯一性。同一焊盘收到多条声明时，相关引脚标为 `unresolved-pad-declaration`，原声明保留在未配对清单。不同实例可以引用同一个模板焊盘。每条 PCB 声明最多用一次，核对反向未配对项，漏项或重复消费时拒绝报告。

在 `exported[].pins[]` 中按 `state` 计数应与 ENET 引脚总数相符。带 PCB 定位的行数加 `unpaired_pcb_declarations` 行数应与 PCB 声明总数相符。异名对在单 PCB 且同一批配对行覆盖双方全部同名记录时，标为 `same-declared-endpoint-set`，原始冲突仍保留。此标记不授权合并、改名或换脚。未配对和空网名不会被默认为 NC。

分母随输入变化。退出码 0 表示完成回放，`engineering_gate` 仍为 `blocked`。完整导出字节不确定其页面范围。层次块、仿真、修订权威、物理映射和 DRC 须另取证。

### 按冲突回查同网引脚

沿用上面的环境和 `$run`。加上 `--conflicts` 后，CLI 仍先复核完整输入，只缩小输出范围。不要把结果或含私有路径的原始回执上传到公开仓库。

```powershell
$json = node adapters/jlceda/build/native-e5-coverage-cli.js $run --conflicts
if ($LASTEXITCODE -ne 0) { throw '冲突回放失败' }
$view = $json | ConvertFrom-Json
$view.differences | Format-Table
$view.pins | Select-Object designator,number,net,@{n='PCB';e={$_.pcb.net}},state,pointer
$view.instances | ForEach-Object {
    $ref = $_.designator
    $_.unpaired_declarations | Select-Object @{n='位号';e={$ref}},number,net,state,@{n='行';e={$_.source.line}}
}
```

`source-net-conflict-context` v1 只从 `different-or-incomplete` 异名对出发，保留对应 ENET 名下所有脚，包括未配对脚。单 PCB 时再保留这些脚所指非空板网上的其余已配对脚。只扩展一次，不沿器件推断导通。原理图实例、符号引脚、封装焊盘、板网声明和导出指针分别定位。多张或没有 PCB 时 `reverse_scope=requires-single-pcb`，`instances=null`。

单 PCB 下，`instances` 按 PCB 文档 UUID 与实例 ID 回查同一批板网上尚未配对的声明，并保留命中实例的**全部未配对声明**。其中 `touched_nets` 只列直接命中的网名。`pad_nets` 是该实例的声明总数，可能大于未配对数。`uid_group` 只描述已观察 UID 的分组，不能证明另一侧没有对应实体。不同位号、同位号或共享网名都不授权合并身份。

`summary` 与 `blockers` 沿用全量统计。空列表仅表示该筛选条件未命中，不消除空网名、重号、身份冲突、页面范围或修订疑问。此视图不做改名、换脚、开关状态、装配选项或物理连通性判定。

## 在独立桌面进程中核对封存 PCB

仅用于 D 盘已有的完整 E5 保存快照和通过身份校验的离线 4.1.128 环境。先按[异机继承说明](../development/m41-recovery-and-cleanup.md)构建适配器和 Job 包装器。关闭其他 EDA 进程，串行运行。单独准备一份私有 `owned-e5-coordinator-request` v1，`source_root` 指向已有 `saved-snapshot/project`，同级上层须有 `snapshot-seal.json`。`output_root` 为独立且尚不存在的 D 盘目录。沿用快照对应的 manifest 文件名、清单板 UUID、原理图页 UUID 及已审核的运行时路径和摘要。请求文件不得带 BOM。

从已确认的保存回执取清单 SHA-256，从工程绑定取 PCB 文档 UUID。**保留 --sealed-pcb 参数**。原有单参数入口会启动保存关闭流程。

```powershell
. ./scripts/project-env.ps1
node adapters/jlceda/build/owned-e5-coordinator-cli.js --sealed-pcb $requestFile $pcbDocumentUuid $savedInventorySha256
if ($LASTEXITCODE -ne 0) { throw '停止并复核本次回执，禁止自动重发' }
```

该入口只启动 `pcb-reader`。清单板、原理图页、PCB 文档和板名分别校验。渲染器参数 `board_uuid` 沿用 PCB 接口约定，值为 PCB 文档 UUID。先等待工程树并核对归属，再打开一次文档，确认活动标签、工程和 PCB。逐器件调用 `getAllPinsByPrimitiveId`，核对父 ID，保留焊盘图元 ID、编号及 `getState_Net()` 原值。无网络字段或读取失败则停止。空字符串原样计数。最多 4096 个器件、每器件 4096 个焊盘、合计 65536 个焊盘，回传帧上限 1 MiB，受总时间限制。

私有 `pcb-reader/probe-result.json` 的 `host_observation.editor.handshake.payload.pads` 保存明细。进程退出后复核完整文件，按器件 ID、唯一位号声明与封存 PCB 的活动记录核对。逐个检验观测到的 ID 组合规律，即宿主焊盘 ID 等于器件 ID 拼接局部焊盘 ID，并同时核对编号和原始网名。任一遗漏、多出、重用或冲突都会停止。组合规律只用于此次逐项比较，不作为通用厂商保证。每次运行的 `coordinator-result.json` 单独记录结果和工程门禁。

`pcb-readback-candidate` 只表示当前 PCB 范围内全部已解析声明与宿主返回值一一对应。读取不保存、不修改选区、不重新导出 ENET。先前 ENET 与本次回读分属不同运行，清单相同不能证明来自同一原子修订。

## 在独立桌面进程中读取封存 PCB 的 IPC-D-356A

沿用上节的 D 盘封存请求，同一工程的板 UUID 和所选 PCB 文档 UUID 分别固定。隔离进程打开对应 PCB，通过官方 `getIpcD356AFile()` 在两轮坐标读取前后取得原始 IPC 字节。坐标两轮针对最先回读到的组件和焊盘，范围由宿主返回值决定。每次采样前后核对当前工程、PCB 与标签。Job 退出和工程文件前后摘要由监督器另行确认。 [官方 IPC API](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_manufacturedata.getipcd356afile.html)

```powershell
. .\scripts\project-env.ps1
node adapters/jlceda/build/owned-e5-coordinator-cli.js --sealed-ipc $requestFile $pcbDocumentUuid $savedInventorySha256
python scripts/ipc_pad_capture.py --scoped-run D:/private/run/coordinator-result.json --expected-pcb $pcbDocumentUuid
```

监督器在 `coordinator-result.json` 给出两份 IPC 及焊盘摘要。原始 IPC 字节以 Base64 保留在同一运行的 `pcb-reader/probe-result.json`，上述 Python 命令直接读取两份运行文件并复算，无需解码出第二套本地文件。输出 `pcb-ipc-observed` 表示采集完成。后续 `blocked` 表示对照仍有缺项、地址歧义、网络差异等阻碍，按 `blockers` 回查。网名 `N/C` 保持未解析。坐标一致支持位置候选，独立修订与物理引脚映射仍待核对。

## 同一进程顺序读取两份网表

沿用上一节封存、进程和请求要求。每次新建输出目录，显式使用下列选项。旧的 `--sealed-pcb` 仍然只读焊盘。

```powershell
. ./scripts/project-env.ps1
node adapters/jlceda/build/owned-e5-coordinator-cli.js --sealed-netlists $requestFile $pcbDocumentUuid $savedInventorySha256
if ($LASTEXITCODE -ne 0) { throw '停止并核对原始回执，不自动重发' }
```

在同一进程的同一次调用里读取焊盘，核对活动 PCB 的项目、文档和标签，调用一次 `eda.pcb_Net.getNetlist('JLCEDA')`，复查上下文。随后打开清单指定原理图页，等待画布一致，再核对页面并调用一次 `eda.sch_Netlist.getNetlist('JLCEDA')`。结果保留在私有回执的 `host_observation.editor.handshake.payload.pair`，字段为 `pcb_raw` 和 `schematic.raw_enet`。每份上限 1 MiB，原理图还受 350000 个 UTF-16 代码单元限制，整个返回帧上限 5 MiB。

进程退出后复核封存件、输入、调用帧和两个 projectId。仅接受已支持的 ENET 2.0.0 结构。用封存 PCB 的图元 ID、唯一 ID、位号、器件和封装核对实体焊盘与 PCB 网表。所有焊盘的编号和网名都须对应，重号焊盘逐个核查。工程判定始终保持 blocked。

在 `coordinator-result.json` 中查询 `netlists.counts`，它按原理图网表引脚互斥计数。按器件 UID 和原样编号查找，另查位号、器件、封装与厂商料号差异。网名为空时保留原值，未提供的网名拒绝解析。每个非空网的成员为该份网表内所有 UID 和编号组成的有序集合，包含单侧器件。以下明细均按网表原始 JSON 指针回查，不能相加作错误总数。

- `differences` 记录非同名项，包括身份冲突、缺失、重号和空网名。
- `same_name_different_endpoints` 记录同名项中成员集合不同的引脚。
- `pcb_only_pins` 反查 PCB 独有编号，含 `pcb_only_uids` 所列独有器件。
- `membership_changes` 按非空网名排序，每个成员不同的网名列一次。它包括只在一侧出现的网和没有共同端点的同名网。每个成员以原始 UID 和编号定位。位号仅供显示，身份冲突另查 `differences`。同号多焊盘只计一个网表成员。

`schematic_count` 和 `pcb_count` 是该网名在两份导出中的成员总数。`schematic_only` 和 `pcb_only` 只列各自多出的成员。`source_pointer` 指向该侧原始 ENET 引脚，`peer_net` 记录对侧同 UID 同编号的网名，空串表示对侧显式空值，null 表示在对侧网表没有对应键。改名可能同时出现在两行，不能按行数推算设计错误数。以下命令只查已有回执，PowerShell 7.5 及以上可用。

```powershell
$result = Get-Content -LiteralPath $coordinatorResultFile -Raw -Encoding utf8 |
  ConvertFrom-Json -AsHashtable -DateKind String
if (!$result.netlists.Contains('membership_changes')) { throw '该回执未记录逐网差异，不能推断一致' }
$result.netlists.membership_changes |
  Where-Object { $_.net -cin @('VBUS', '$1N148', 'EXT_5V', '+5V') } |
  ConvertTo-Json -Depth 8
```

`$coordinatorResultFile` 是包含这个字段的私有协调回执路径。历史回执保持原样。异机只有公开检出时，构建后用 `node --test adapters/jlceda/test/paired-netlists.test.mjs adapters/jlceda/test/enet-v2.test.mjs` 检查合成样本和三引脚的 729 种分配组合。

`paired-netlists-candidate` 表示顺序观察成功。未知项包括原子修订、导出页范围、器件内部换脚、导通、DRC 和设计意图。旧运行的原始回执保持不变，离线复算结果另存。

## 对照原理图文本与文件接口

只在新的隔离副本上使用，沿用上文的请求、封存和进程要求。务必保留模式参数，单独传请求文件会进入保存流程。此命令仅用于桌面来源实验。浏览器探针不执行此流程。

```powershell
. ./scripts/project-env.ps1
node adapters/jlceda/build/owned-e5-coordinator-cli.js --sealed-netlist-file $requestFile $pcbDocumentUuid $savedInventorySha256
if ($LASTEXITCODE -ne 0) { throw '保留失败现场，检查 Job、进程和回执，不自动重发' }
```

完成上述双网表顺序读取后，再次等待画布一致、校验项目树与活动标签，同页调用一次 [getNetlistFile](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_manufacturedata.getnetlistfile.html)（参数为 `undefined, 'JLCEDA'`）。读取后复核画布及上下文。文件上限 1 MiB，整帧仍限 5 MiB。只保存原始字节的 Base64 和长度，不使用返回的文件名。无文件、超限、超时、身份漂移均停止，不退回文本模式。

私有 `pcb-reader/probe-result.json` 的 `host_observation.editor.handshake.payload.pair.schematic` 含 `raw_enet` 与 `netlist_file`。失败时查看 `pcb-reader/editor-observation.json` 的 `failed_invocation`（如有）。宿主退出后核对原始帧，协调器在独立副本中计算 SHA-256。校验规范 Base64、字节数、严格 UTF-8、唯一 JSON 键、ENET 版本及工程身份。用解析后的完整对象比较器件、引脚、网络、规则与其他字段。允许键顺序、空白和文件开头的 UTF-8 BOM 差异，按 JavaScript JSON 数值语义比较。内容变化则阻断，原始帧留在本机。

查询 `coordinator-result.json` 的 `netlists.netlist_file`。分别看 `byte_equal`、`components_equal` 和 `document_equal`。仅后两项通过且原有焊盘及生命周期检查通过才产生 `netlist-file-candidate`。比较同次响应时不得替换 projectId。跨副本的 projectId 由各自路径确定，先分别核对，再单独说明其余字段的对照结果。两个接口可能依赖同一画布，结果一致无法证明独立修订、完整页范围、引脚对应意图或 DRC。

## 封存原理图线段回查

在 D 盘仓库根目录使用无 profile PowerShell。按[异机恢复说明](../development/m41-recovery-and-cleanup.md)构建适配器和 `core/endpoint/build.ps1` 默认路径下的本地 C++ 内核。`$run` 指向同机原始 E5 运行根目录的规范绝对路径，须包含 writer、reader、saved-snapshot 和协调回执。此入口只读原始封存和 reader 导出的原理图 ENET，PCB 一侧来自封存的 PAD_NET，不会调用 EDA。

```powershell
. ./scripts/project-env.ps1
$raw = node adapters/jlceda/build/native-e5-coverage-cli.js $run --wire-trace
if ($LASTEXITCODE -ne 0) { throw '无法核验原始运行或线段，停止回查' }
$trace = $raw | ConvertFrom-Json -AsHashtable -DateKind String
$trace.trace_summary
$trace.pins | Where-Object { $_.exported.designator -eq 'U6' } |
  Select-Object point, contacts, pin_source, exported
```

示例使用 PowerShell 7.5 或更新版本。回执含私有路径和图元内容，仅保存到私有证据目录。用 `pins[].contacts[].group` 查找 `groups[].id`，再按 `geometric_components` 核对是否处在同一几何片段。分组 ID、原始 NET 声明和导出网名独立记录。不能通过编号后缀生成网名，也不能把交叉、同名或接触当成导通。

按原始实例和符号图元的复合键、完整来源定位器及原样引脚号关联。导出分母为 `mapped_pins`、`unsupported_export_pins`、`unresolved_export_pins` 三项之和。映射只表示身份匹配，几何是否支持看引脚的 state。页面分母为 `summary.pins` 加 `trace_summary.unsupported_page_pin_rows`。缺少实例 Symbol 且只能由器件元数据定位时保留 `geometry_gaps`，不补写实例。空网名、未观察到几何接触和 NO_CONNECT 分别查看。工程门禁保持 blocked。

## 按板核对 PCB 通道与原理图单元

沿用下节的只读环境与封存目录绝对路径。只在私有机器上查看完整 JSON。

```powershell
$json = node adapters/jlceda/build/native-e5-coverage-cli.js $run --layout-channels
if ($LASTEXITCODE) { throw '通道核对失败' }
$report = $json | ConvertFrom-Json -AsHashtable -DateKind String
foreach ($layout in $report.layouts) {
  $layout.path
  $layout.components | Group-Object -Property { $_.state } | Select-Object Name, Count
}
```

此检查检验两个样本中观察到的一种写法。将 PCB 的 Channel ID 原文与字符串 `$1` 加原理图 COMPONENT 的完整图元 ID 比较。其他前缀和层次路径的语义未知。用 matches 中的文件、页、行和图元 ID 回查 units，分别看 UID、位号和 Device 三个比较值。null 表示无法比较。同板同 UID 的图元数由 same_board_uid_units 给出，只有显式唯一声明参与计数。一个通道只命中 U1 的一个单元时，仍需回到完整的多单元记录。

无有效通道或重复声明为 unknown。未分板为 unassigned。同一 PCB 多件声称同一通道或同板多页同时命中为 ambiguous。没有字面命中为 unmatched，命中仅在其他板为 other-board-only。同板唯一命中时，三项中有明确差异为 conflict，缺证为 incomplete，全部相等为 same-board。跨板命中仍列在 matches 中。全部状态只用于定位，不会更改分板、补足直接封装、推断物理映射或证明共同修订。

## 对照封存中的多份 PCB

沿用上面的只读环境和 `$run`，以下示例用 PowerShell 7.5 或更新版本查看 RA6E2 的 H2。完整 JSON 含私有图元与路径。命令会校验封存、清单、板文件和宿主树，以回读页所属板的唯一 PCB 为参照，连同自身逐份比较。另一板和未归属 PCB 仅供对照，后者保留 `board=null`，不会加入原理图配对。

```powershell
$json = node adapters/jlceda/build/native-e5-coverage-cli.js $run --layouts
if ($LASTEXITCODE -ne 0) { throw '布局来源核对失败' }
$report = $json | ConvertFrom-Json -AsHashtable -DateKind String
foreach ($layout in $report.layouts) {
  $layout.path
  $h2 = $layout.components | Where-Object { $_.identifiers.designator.value -eq 'H2' }
  $h2.pads | Group-Object -Property { $_.net } | Select-Object Name, Count
  $h2.pads | Where-Object { $_.fields -contains 'defaultPad' } |
    ForEach-Object { $_.delta | ConvertTo-Json -Depth 10 }
}
```

- 先查 `reference`、`source_tree.summary` 和各布局的 `unmatched_reference`。双侧 Unique ID 唯一且位号与 Device 都精确相同才列为身份候选。仅有一份 PCB 时只有自比。
- `relation` 单列实例封装与 DEVICE 声明的关系。两边都能定位封装且 DEVICE 都声明参照封装时，同一封装 ID 记为 `direct`。不同 ID 还需唯一 META 的 source 严格符合参照 ID、竖线和非空上下文，才记为 `derived`。这两个状态都不保证焊盘字段一致。
- 按局部焊盘 ID 查看 `pads`。双方各有一条 PAD_NET 且原样编号一致时，`declaration_net` 比较原始网名。另看 `net`，它还要求双方声明各自精确指向对应模板焊盘。双侧显式空串为 `blank`，单侧空串为 `one-blank`，缺声明或身份未解保留 `unknown`。空值不代表 NC。
- `fields` 列出 PAD 数据有差别的顶层字段，空数组表示数据一致，null 表示无法比较。`delta` 只保留有变化的字段，分别查看 `reference` 和 `observed`，缺失的键不会填默认值。用两侧来源文件、摘要、文档 UUID 和行号回查。这里不推断导通、厂商映射或共同修订。

## 对照缺少直接 Symbol 声明的引脚坐标

沿用上面的只读环境与 `$run`。输出包含私有图元和路径。先看 `direct` 及 `geometry_gaps` 核对原有分母，再查同页 DEVICE 元数据能否定位唯一的符号和对应 PART。只有实例缺少直接 Symbol 时才会进入这项对照。显式空值和重复声明都不触发替代。无法解析的实例另列在 `unresolved`，导出定位或计数矛盾会使命令失败。

```powershell
$json = node adapters/jlceda/build/native-e5-coverage-cli.js $run --canvas-comparison
if ($LASTEXITCODE -ne 0) { throw '原始证据或定位核对失败' }
$comparison = $json | ConvertFrom-Json -AsHashtable -DateKind String
$comparison.direct
foreach ($side in @($comparison.raw, $comparison.relative)) {
  $side.summary
  $side.pins | Where-Object { $_.exported.designator -eq 'U1' } |
    Group-Object -Property { $_.state } | Select-Object Name, Count
}
```

`sources` 保留实例、Device 声明、META 字段、符号、PART 与 CANVAS 行。按实例与 PIN 的复合键 `id` 比较两组结果。`raw` 直接使用模板的局部坐标。`relative` 先逐轴减去符号 CANVAS 原点，两组再由同一 C++ 内核按方向和旋转变换。原点缺失、重复、与引脚轴不一致或差值越界时，保留原因，不计算该相对坐标。两组均不取整。完全相同的请求只计算一次，`reused_control` 标明是否复用。每组的请求、响应摘要单列，顶层 `kernel` 记录直接声明基线。

用 `contacts[].hits` 区分端点、线段内部和零长点。同一引脚可能接触同一组的多个端点。`selected_interpretation` 始终为空。命中更多只能为复核提供线索，不能据此补写实例、推断导通或放行迁移。

## 区分隐藏文字与无网名导线

按上文准备 D 盘环境、适配器、端点内核和原始 E5 运行根目录。以下命令只读封存记录。详细 JSON 含私有路径和图元，按需查看，不随 GitHub 发布。

```powershell
. .\scripts\project-env.ps1
$json = node adapters/jlceda/build/native-e5-coverage-cli.js $run --wire-claims
if ($LASTEXITCODE -ne 0) { throw '导线与来源回放失败' }
$r = $json | ConvertFrom-Json -Depth 90
$r.summary
$r.unnamed | Select-Object id,line,source_state,candidate,state
$r.grid_control.pins | Select-Object id,template_coordinates,relative_local,wire_label,comparison
```

按 `pages[].uuid`、路径和摘要查每页的 WIRE、成员 LINE 与原始 NET 属性行。只计有效载荷，未归组的线和未找到 WIRE 父级的 NET 分列。只在单个非空文本声明上逐字查 ENET。可见性来自 `valueVisible`，只表示属性值文字是否显示。重复、空白、无效声明都不参与命名。跨页同名不合并线组，`declared_pages` 仅列出现同名声明的页。

`unnamed` 仅核对活动页缺 NET 和显式空串两类，分别保留 null 与空串。用直接符号和减 CANVAS 原点的候选坐标分别查几何接触。至少两个端点、逐脚唯一命中该组、导出名称相同且所有导出指针集合完全相符时才显示候选。零长度线的共点脚仍各自计数。没有用编号后缀补名，也没有证明同组线段连通、所有引脚已观察、隐藏网络或层次块已完整导出。

`grid_control` 单独检查仅因模板局部坐标非整数而被排除的脚。每轴与最近整数的距离须同时不超过 1e-12 和 4 × Number.EPSILON × 坐标绝对值。先对局部坐标取最近整数，再减原点。实例、画布原点和导线保持原值。保留原始小数、严格拒绝原因和试验结果，无可试验脚时为 null。这是敏感性对照，结果不进入 `unnamed` 或准入依据。没有制造公差或工程签核含义。

## 核对归档前后的引脚与导线

复用上面的内核、运行目录和 PowerShell 环境。命令只读取原有证据。标准输出含私有标识和定位信息，禁止公开。

```powershell
$raw = node adapters/jlceda/build/native-e5-coverage-cli.js $run --archive-geometry
if ($LASTEXITCODE -ne 0) { throw '归档或几何输入不支持，停止比较' }
$report = $raw | ConvertFrom-Json -AsHashtable -DateKind String
$report.geometry_comparison
$report.source_geometry
$report.unresolved_symbol_components.Count
$report.archive_comparison.page_comparison.documents |
  ForEach-Object { [pscustomobject]$_ } |
  Select-Object doc_type, body_rows, marked_rows, flips, nested_flips, tombstones
```

该入口在 `--archive-tree` 核验之后，只检查 reader 绑定页与同一源文件内嵌的 SYMBOL。按文档类型、UUID 和行 ID 配对，核对原始壳、票据及正文。DOCHEAD 只允许 client 值不同。正文计数含 META，按未变、移除 up 标志、双侧删除记录三类拆分。另计顺序变化。每个文档的 rows 元组依次为原 ID、类型、源文件行号、EPRU 行号、是否为删除记录。行号从 1 开始。旧记录的修改顺序和删除历史不作推演。

只有行内明确写有 `yAxisDirection=up` 且归档缺少该键时，才检查该图元指定的每个纵坐标是否精确反号。POLY 按数组下标逐点检查。零值保留原数字文本，ATTR 的 null 必须仍为 null。其他字段按解析值和数字原文比较。非整数或越界字段保留原文和不支持原因。行缺失、重复、改组、旋转变化或不认识的转换均拒绝回放。

两次 C++20 计算共享源侧可解析的实例和符号选择。第二次按定位器读取归档的坐标、方向、旋转与线组。分别核验响应，检查 differing_pin_ids 和 wire_geometry_equal。退出码 0 只表示观察结束。引脚分母需连同同次 `--wire-trace` 的缺口一起读，模板 PIN 数、实例引脚数和接触次数各自独立。结果不能判定换脚、网络成员、物理导通、导出页范围或共同修订。

[公开摘要](../development/evidence/m41-native-e5-archive-geometry.json)里的 page_comparison_sha256 对原始 CLI JSON 经 Node 解析后对 `archive_comparison.page_comparison` 执行 `JSON.stringify`，再计算 UTF-8 字节摘要，不加换行。内核请求与响应各自取传输字节摘要。

## 核对清单内全部设计文档

在同一已加载项目环境的终端中使用上文的私有 E5 运行根目录。输出含原始 ID 和行号，仅供本地回查。

```powershell
$raw = node adapters/jlceda/build/native-e5-coverage-cli.js $run --archive-design
if ($LASTEXITCODE -ne 0) { throw '设计文档配对或计数核验失败' }
$audit = ($raw | ConvertFrom-Json -AsHashtable -DateKind String).archive_comparison.design_audit
$audit | ForEach-Object {
  [pscustomobject]@{ Kind=$_.doc_type; Rows=$_.non_placeholder_rows; Changed=$_.placeholders.changed
    SourceOnly=$_.placeholders.source_only; ArchiveOnly=$_.placeholders.archive_only
    Revision=$_.head.revision_authority }
}
$audit | Where-Object { $_.doc_type -eq 'PCB' } | ForEach-Object { $_.placeholders.groups }
```

按原顺序对照 `archive_comparison.documents`。每项核对 DOCHEAD 除 client 以外的字段。检查 version 是否等于 updateTime 的十进制文本，缺值或类型不适用时返回 null。仅记录 revision 键存在性。时间、客户端差异和内容摘要均不授予修订权威。

原理图页查看 `page_and_symbols` 的主页面和内嵌符号计数，沿用纵坐标核验。符号按所在文件计次，跨页不去重。本模式不构造几何请求。其余设计文档的 `non_placeholder_rows` 含 META 与双侧删除标志，按 ID 配对核对类型、票据、载荷与数字原文。顺序变化单列。`raw_pair_differences` 含所有同 ID、原始行不同的记录，依次列出 ID、源行号、归档行号和分类。仅补末尾竖线记作 added-terminator，其他记作 other。变化计数有交集，不相加。

PCB 的 `placeholders.changes` 按 ID 列明票据、dataType、max 和行号。单侧出现只表示观察到的集合差，不推断删除历史。每侧正文行数等于非占位行数加 unchanged、changed 与该侧独有的占位行数。按 dataType 分组，记录 max 合计、同类型存活的规范 e 数字 ID 数及最大后缀。无此类 ID 时跨度关系为 null。合计相等不能抵消单行差异，编号规律不外推为格式保证。

[公开摘要](../development/evidence/m41-native-e5-archive-design.json)的 design_audit_sha256 取 Node 解析后 `JSON.stringify(archive_comparison.design_audit)` 的 UTF-8 字节，不加换行。归档内其他辅助库、层次闭包、ENET 实际导出页集与同修订仍需独立证据。

## 逐脚核对 ENET 与原理图页

沿用上文的私有运行根目录和已构建的适配器。在本地查询未定位的脚、封装声明冲突和源行。输出含工程身份及网络名，请勿公开上传。

```powershell
$raw = node adapters/jlceda/build/native-e5-coverage-cli.js $run --page-census
if ($LASTEXITCODE -ne 0) { throw '未取得完整的逐页对照' }
$r = $raw | ConvertFrom-Json -AsHashtable -DateKind String
$r.summary
$r.pages | ForEach-Object { $_ }
$r.pins | Where-Object { !$_.page -or $_.footprint_conflict } |
  ForEach-Object { @($_.uid, $_.number, $_.state, $_.pointer, $_.source.pin.line) -join ' ' }
```

按原始 UID 查所有普通原理图页。同页多单元须分割完整脚集，每个导出指针只对应一个源脚。位号、Device、Symbol、脚号字符串与脚名必须一致。脚号保留前导零，空网络保留原值，NC 意图未知。组件冲突会使该组全部脚保留为 unresolved。跨页重复为 multiple-pages，无键匹配为 no-source-key。三者均不给页定位。格式或绑定不支持时命令直接失败。

可定位脚分为活动页 active-page、同板其他页 same-board、其他板 other-board。页上的 without_key 和 without_export 分别计无 UID 的图元和有键但本次未导出的图元。它们不能证明该页被排除。沿 components 的 candidates 查组件及封装声明，沿 pins 的 source 查组件和符号引脚行。footprint_conflict 单列，false 也可能是缺少声明。exact_pins 仅统计逻辑脚定位，不能证明封装、换脚意图、网络连通或导出器实际读取范围。

另可复查[两板三页标记实验](../progress/2026-12-23-M4.1-N1B-4E-E2-REAL-BOARD-SCOPE.md)。使用 v3 清单的 D 盘规范绝对路径。清单同级须有完整 project 目录及三份独立回执目录，每项 receiptFile 为一层目录加 `/supervisor-result.json`，目录名限字母、数字、下划线、连字符。旧版默认输出仍可单独使用。

```powershell
$raw = node adapters/jlceda/enet-scope-experiment.mjs $coldManifest --page-census
if ($LASTEXITCODE -ne 0) { throw '标记或工程字节未通过核对' }
$census = ($raw | ConvertFrom-Json -AsHashtable -DateKind String).page_census
$census.pairs
$census.reports | ForEach-Object { $_.summary }
```

观察值 active-board 仅指三组标记。pairs 的左右下标从 0 开始，比较 UID、脚号、脚名、原始网名四元组。两次同板导出均有 179 个相同四元组，原始 ENET 摘要不同。另一板 6 个四元组与前两次均无交集。[脱敏摘要](../development/evidence/m41-enet-page-census.json)的 rows_sha256 对单次报告的 `JSON.stringify([r.pages,r.components,r.pins])` 计算 UTF-8 摘要，不加换行。每次单独计数，不能合并成一次全工程回读。

性能复核使用第一页标记导出。在同一 Node 进程中预读工程和 ENET，比较三页逐页调用 projectWithExportGraph 与一次 projectPagesWithExportGraph。按页还原图和投影，先深比较相等，再预热 5 对，交替先后顺序测量 32 对。计时不含文件读取、宿主操作或归属统计。

## 按网络标识查脚与线段

沿用原生 E5 的 D 盘目录和构建步骤。只在本机读取完整报告。

```powershell
$json = node adapters/jlceda/build/native-e5-coverage-cli.js $run --label-contacts
if ($LASTEXITCODE -ne 0) { throw '网络标识或来源核对失败' }
$r = $json | ConvertFrom-Json
$r.label_summary
$r.label_wires | Where-Object { $_.labels.Count -gt 1 }
```

`symbol_pages` 按文件、页 UUID 和板分开。按实例的 Symbol、同文件唯一 SYMBOL/META 数字 docType 和匹配 PART 识别普通元件 2、复用块 17、网络标识 18、网络端口 19、图纸 20、无电气符号 21、短接 22。只有实例未声明 Symbol 才允许采用同文件唯一 DEVICE/META 的 Symbol 候选。保留实例原始 claims。仅当器件指向同一符号时单列器件名和全局名。PIN.display 与 NET 属性的 valueVisible 独立。

活动页按 `label_wires[].id` 查同页 `pages[].wires`。用 labels 和 endpoints 的 id 精确查 `pins[].pin.id`，回读 component_source、pin_source、contacts 的 hits、exported 的 pointer 和 net。一个标识触及同组两段只比较一次。两个标识共享一组时分别列出，统计普通脚需按脚 id 去重。多组命中、未知值或未匹配导出保留 unknown。无接触的脚仍在 pins，未定位的导出另见 unresolved_export_pins。没有按文字或位号跨组补端点。

`unmapped_pin_location_candidates` 单列一种可追溯的未映射脚。参与实例须在封存全页普查中只有一个来源，保留唯一空字符串 Device 声明，并具有明确的 UID、位号和原始 Symbol。整个实例的原始脚号和脚名须与同一 ENET 逐项精确对应。只有活动页直接符号的单个导线端点命中且同组唯一具名 NET 与 ENET 原字符串一致时才列出。候选给出原始空 Device、模板 PIN、脚号、脚名、WIRE、NET、LINE 及 ENET 定位。出现不支持坐标、NC、重复声明、冲突 Pin Type 或单点多线时省略该脚。WIRE 和 LINE 的定位须来自同一活动页原件。`unresolved_export_pins` 中同一指针仍保持 `source_pin=null`，工程门禁、修订和电气覆盖沿用原状态。

仅对活动页回放严格坐标与器件画布候选。未套用取整对照，未推断模板继承、层次路径、导通和物理映射。找不到 17 或 19 不能排除层次网络。完整 JSON 含私有定位，跨机交接只查 GitHub 脱敏统计。

## 复核五处封装声明

沿用上述原生 E5 运行目录和构建步骤。每次只读一份回执。完整报告包含工程信息，只在本机查看。

```powershell
$raw = node adapters/jlceda/build/native-e5-coverage-cli.js $run --footprint-claims
if ($LASTEXITCODE -ne 0) { throw '运行证据或源文件绑定失败' }
$raw | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(r.summary);for(const k of ['rows','templates'])console.log(k,require('crypto').createHash('sha256').update(JSON.stringify(r[k])).digest('hex'))"
```

将两项摘要与[公开统计](../development/evidence/m41-native-e5-footprint-claims.json)的 rows_sha256、templates_sha256 核对。每个 ENET 组件一行，pointer 指向该组件，export_footprint 取自其 props.Footprint。schematic 与 layout 保留实例标识声明和各自 DEVICE/META 的 attributes.Footprint。page_candidates 列出跨页候选。行内文件路径、摘要、文档、行号与字段可回查原文。

仅在活动页精确匹配、同板唯一 PCB、两侧各一实例且 UID、位号、Device 均对应时分类。两实例与导出一致且 PCB 实例模板存在，再核对两处器件元数据。五处显式值全同记 all-explicit-agree，两处元数据同为另一个值记 instance-vs-device，其余 unresolved。only_missing_schematic 仅统计其余四处一致且只缺原理图实例声明的组件，仍属 unresolved。仅对已分类行的同号唯一焊盘和唯一精确 PAD_NET 比较非空原始网名。空白记 blank，未知保留 unresolved。声明相等无权证明连通、换脚意图或物理映射。

按 comparison 的 schematic_binding 或 pcb_binding 和 instance 或 device 对应 templates 的 binding 与 uuid。每份文件内每个模板只记录一次。ordered_pad_sha256 计算存活 PAD 在文件顺序下 `JSON.stringify(pads.map(a=>[a.id,a.data]))` 的 UTF-8 SHA-256。它受记录顺序、字段顺序与非几何字段影响。缺模板或无存活 PAD 时摘要为 null，比较为 unknown。尺寸与方向沿用文件字段，未换算物理单位。没有选择优先级或修改工程。

RA6E2 的 14 个冲突中有 10 个实例标题为 R0402，4 个为 C0402，器件引用均为 C0402。即使同名，后 4 个的矩形宽高字段也分别为 25.5906 × 23.622 与 31.106 × 21.26。两份回执分别有 18 和 54 个组件仅缺原理图实例声明。OpenBattery 的 61 个组件均未满足五处比对条件。继续依照[宿主证据接口](../architecture/m4.1-n1b-4e-host-evidence-interface.md)核对独立修订、选用依据与范围。
