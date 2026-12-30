# 在线原理图与 PCB 只读探针

在无 profile PowerShell 中从仓库根加载 `scripts/project-env.ps1`，执行 `node adapters/jlceda/eext-online-probe/build.mjs`。产物固定为 `.runtime/eext-online-probe/eda-online-context-probe.eext`；ZIP 使用现有打包器，编译中间文件在结束后清除。

在[专业版在线编辑器](https://pro.lceda.cn/editor)按[官方扩展指南](https://prodocs.lceda.cn/cn/api/user-guide/using-extension.html)导入[当前候选包 0.26.0](../../../distributions/eda-online-context-probe.eext)，打开有权读取的测试工程原理图或 PCB。在「AI 在线上下文」中按需选择命令。当前候选包和核对器的 SHA-256 见[发布记录](../../../docs/progress/2026-12-30-M4.1-N1-MODEL-PADS-026.md)。

本机 V4.1.148 已实测 0.25.0 的 P1 源码摘要、属性摘要、同次私有回执及一次菜单跨 PCB1 后恢复 P1。 [现场回读记录](../../../docs/progress/2026-12-30-M4.1-N1-LIVE-EEXT-025.md)

1. 在编辑器打开「高级 → 扩展管理器 → 导入」。这是官方指南的 V3 路径，也是 [Run API Gateway V2 文章](https://mp.weixin.qq.com/s/UudLqAQkZVPnwnU0jYSi9Q)推荐的扩展入口。官方指南另列出旧版路径「设置 → 扩展 → 扩展管理器」。V4.1.148 的专业网页版已实测识别该入口和 0.23.0 分发包。
2. 选择上面的候选包，从「已安装」核对「AI 在线上下文核对」。包的 [`engines.eda` 声明](https://prodocs.lceda.cn/cn/api/guide/extension-json.html)为 `~3.2.0`。V4.1.148 导入后可直接调用探针菜单，外部交互权限保持默认禁用。其他宿主版本按实际导入提示与命令回执判断。 [网页现场记录](../../../docs/progress/2026-12-30-M4.1-N1-LIVE-EEXT-023.md)
3. 未显示顶部菜单时从「高级」进入。打开测试原理图，先运行「核对当前工程与图页」。记录编辑器版本、导入结果、扩展启用状态，以及该菜单是否返回正确工程和图页的摘要，然后再核对属性。

## 核对选中器件的 3D 模型关联

在获准的 PCB 中只选择一个器件，然后点「AI 在线上下文 → 核对选中器件的 3D 模型关联与焊盘（只读）」。菜单重复读取当前工程、PCB、标签、选中实例、焊盘以及关联模型。`model_3d` 保留宿主返回的 `library_uuid`、`uuid` 和 `name`。例如 `uuid|libraryUuid` 后缀须与单独返回的库标识一致，保留整个原始标识。`model_3d: null` 表示接口返回 `undefined`，`api-unavailable` 表示缺少接口。旧焊盘菜单不读取此字段。 [官方 PCB 模型状态接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.ipcb_primitivecomponent.getstate_model3d.html)

私有 JSON 回执只留 D 盘。`node $file --input-file $receipt` 校验结构。已有相应原始 PCB ENET 的 `{receipt, enet}` JSON 时加 `--compare-enet`。新回执要求 ENET 的工程 ID 相同，并沿用 UID 和位号校验。`comparison.model_3d` 分列网表字段缺失、空串与已报告，以及模型原始标识相等、不同或未知。该核对没有同次网表摘要、模型源文件或修订见证，库权威仍为 `unknown`。调用者须确认 ENET 来自对应 PCB。CLI 无法独立确认导出侧或板归属。V4.1.148 的 0.26.0 真宿主复测涵盖 U1、H2、C1 单选、空选、多选、旧菜单和同标签重载。 [本机 0.26.0 菜单实测](../../../docs/progress/2026-12-30-M4.1-N1-LIVE-EEXT-026.md)

## 联合核对工程归档与原理图网表

在获准测试的原理图页选择「AI 在线上下文 → 核对工程归档与原理图网表（仅显示摘要）」。30 秒内顺序读取第一份 EPRO2、两次原理图 ENET、第二份 EPRO2。核对全过程的工程、图页、标签及可用的修改时间。ENET 原始字节须两次完全相同且工程标识相符。本地 CLI 分别核对两份 EPRO2 的 project2.json。若明示 uuid，必须与回执工程标识精确相同，包括同一份 ZIP 重复采样的情况。缺该字段的历史归档仍可进行内容核对，项目归属保留待证。需要宿主授予工程下载权限，每份归档上限 16 MiB，网表上限 1 MiB。[官方工程归档接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filemanager.getprojectfile.html)

`archive_byte_state` 同时报告两份归档字节是否相同。ZIP 容器时间戳也会改变归档摘要。要区分容器与内容变化，在获准本地处理原文的环境中选择「显示私有工程归档与原理图网表（仅供本地核对）」。0.22.0 至 0.26.0 每份归档上限 768 KiB，弹窗全文上限 4 MiB。0.20.0 和 0.21.0 的私有回执仍按各自原有 512 KiB 上限复算。菜单不调用保存文件接口。只把完整正文保存到 D 盘私有文件，使用 UTF-8，切勿把正文上传或贴入 GitHub。复制被截断时保留摘要并停止复算。

在 D 盘仓库根目录打开无配置 PowerShell，运行：

```powershell
. ./scripts/project-env.ps1
python scripts/epro2_source.py --browser-capture D:/private/archive-capture.json
```

CLI 在内存中校验两份归档及 ENET 的原始长度和摘要，检查 ZIP 成员字节，并查看两份 EPRU 是否各有唯一的原理图页头与当前页 ID 匹配。退出码 0 表示候选核对完成。成员增删或变化、图页缺失或歧义返回 3。输入损坏或与回执不符返回 1。输出只含计数、状态和摘要。修改时间、双采样及成员一致都只能记录本次观察。保存修订和 ENET 全页覆盖保留未验证。

若两份归档成员相符且当前页唯一，`page_uid_observation` 对 ENET 2.0.0 的器件键做直接 UID 普查。归档按 SCH_PAGE 顺序列出页面，`active` 标活动页。对于每页，分列组件总数、未见直接 UID、直接 UID 冲突及仅归档有的键。一个 UID 多单元同页时按一个键计。跨页重复、一个组件上多条可疑 UID 或 UID 属性的父图元无法定位时归入 `ambiguous`。只在另一页命中归入 `other_page`，没在普通页找到归入 `not_located`。该普查仅检查 UID 键，保留仿真、层次、隐藏网和导出端点范围未知。

只有 `page_uid_observation.state=exact-uid-key-census` 才有上述统计。普通图页 UUID 被另一种文档复用、页内图元 ID 重复（含同 ID 删除记录及等价数组 ID）、不支持的控制记录、无效载荷或导出 UID 格式无效时，CLI 给出相应的普查状态。发现 COMPONENT 载荷内嵌 UID 时停止普查，保留内嵌与 ATTR 的来源区别。唯一 ID 的独立空载荷记录不计作活动图元。归档字节核对的退出码仍按上一段判读。

异机仅复算归档回执时，从同一提交取以下文件，在 D 盘保留 `scripts/` 层级并执行上面的命令。Python 使用标准库。

- [project-env.ps1](../../../scripts/project-env.ps1)
- [epro2_source.py](../../../scripts/epro2_source.py)
- [bounded_io.py](../../../scripts/bounded_io.py)
- [audit_jlceda_archive_body.py](../../../scripts/audit_jlceda_archive_body.py)
- [compare_jlceda_archive_records.py](../../../scripts/compare_jlceda_archive_records.py)

## 核对两个只读保存节点的内容

在已获准的测试工程中，选取两个已存在且在同一原理图页或同一 PCB 有已知内容差异的节点。通过「文件 → 版本控制」或「工作区 → 工程 → 版本」在新窗口只读打开。独立记录编辑器版本、已知差异、工程与页标识及界面显示的节点身份。采集前后观察版本标记，注意节点名称可修改。官方 V4.1.126 记录了节点标签回到主分支的修复，版本标记与实际导出仍各需核对。[官方版本控制](https://prodocs.lceda.cn/cn/project/file-version-control/#节点) · [官方更新记录](https://prodocs.lceda.cn/cn/faq/update-record/#v4-1-126)

在同一原理图页用「显示私有工程归档与原理图网表」采样，分别将两个节点首次打开和新会话重开所得的四份完整原文留在 D 盘。按 A 首次、A 重开、B 首次、B 重开的顺序传入，工程、原理图页和 PCB 的预期标识须事前单独确认。参数示例中的路径和标识供替换。

```powershell
. ./scripts/project-env.ps1
python scripts/epro2_source.py --browser-saved-node-control D:/private/a-first.json D:/private/a-reopen.json D:/private/b-first.json D:/private/b-reopen.json --expected-project project-id --expected-page schematic-page-id --expected-pcb pcb-id
```

报告逐份列出归档成员清单摘要、所选原理图和 PCB 有序正文载荷摘要及 ENET 原始摘要。两次同节点采样须有相同的归档成员和 ENET 字节，允许 ZIP 包装不同。两个节点间须在所选原理图或 PCB 发现有对象载荷的设计记录差异。工程元数据、DOCHEAD、记录外壳、ZIP 包装或 ENET 单独变化均不计入；仅空载荷删除记录有差异时报告 `no-selected-live-design-payload-difference`。所选文档有历史控制、无法解释的记录外壳、非对象的非空载荷或缺失和重复图元 ID 时报告 `unsupported-selected-design-records`。按 `node_a`、`node_b`、`between_nodes` 复核，再回到事先记录的差异。退出码 0 为内容对照候选，3 为对照受阻，1 为原件或身份校验失败。

相同原文会标记 `capture_bytes_equal`，四个文件名也不能证明四次独立操作。PCB 这里只核对归档中指定 UUID 的正文，活动 PCB 网表、焊盘及 IPC 须分别采样。报告保持 `revision_authority=unknown` 与 `fresh_readback=not-verified`，原件只读，不会生成归档副本。保存节点与完整工件的绑定继续走[独立核验接口](../../../docs/eda/m41-source-closure-input-v1.md#核对修订覆盖的文件)。

### 用原生原件对照

通过官方菜单取得 EPRO2 和原理图 ENET 后，可直接核对四对 D 盘原件。分别按 A 首次、A 重开、B 首次、B 重开传入独立文件。先保存当次窗口及节点上下文，`--expected-project` 填独立记录的 ENET 生产上下文标识，页和 PCB 则填所选归档内的文档 UUID。文件名不提供任何身份。

```powershell
. ./scripts/project-env.ps1
python scripts/epro2_source.py --native-saved-node-control D:/private/a.epro2 D:/private/a.enet D:/private/ar.epro2 D:/private/ar.enet D:/private/b.epro2 D:/private/b.enet D:/private/br.epro2 D:/private/br.enet --expected-project project-id --expected-page schematic-page-id --expected-pcb pcb-id
```

此入口接收最大 32 MiB 的 ZIP 容器、解析最大 8 MiB 的 EPRU 正文及最大 4 MiB 的 ENET。归档内通过 SCH_PAGE → SCH → BOARD 与 PCB → BOARD 核对同板声明。两组各自检查重开前后成员清单与 ENET 原始字节，允许 ZIP 重打包。两个节点间只有非 META 的实际对象载荷出现内容差异时才通过对照。只改标题、记录重排和空载荷删除均不计入。CLI 结束前逐件复读原件，标准输出只含摘要，不解包落盘。

同一次核对中 EPRU 字节完全一致时复用板链与正文摘要。ZIP 的完整成员校验、ENET 校验及八份原件的末次复读分别执行，下一次调用从磁盘重新读取。

可先用下面的命令检查一份直接导出原件的板链和正文。标准输出为 JSON，输入文件保持原样。

```powershell
. ./scripts/project-env.ps1
python scripts/epro2_source.py --inspect-saved-archive D:/private/project.epro2 --expected-project project-id --expected-page schematic-page-id --expected-pcb pcb-id
```

这两个原件入口识别 V4.1.148 样本中的分段格式。登记头与带唯一 META 的声明头相邻，两者内容相同且票据连续。原理图页和 PCB 另有一个 DOCHEAD 不含 ticket 的正文段，正文头仅 `client` 与声明头不同。PCB 正文内如果同一规范 `LAYER` 键恰有两条普通记录，则按该段的较大 ticket 投影，并在 `archive_projection` 留下两行的 ticket 与 SHA-256。其他重号、平票、删除、控制记录、跨类型 UUID 复用和不支持的分段仍拒绝。单件核对和四路中的分段归档要求 `project2.json` 声明工程 UUID。四路的历史单段归档可省略该字段，已有声明仍须与预期工程匹配。此分支只处理所选原理图、PCB 和归板链。 [官方格式规则](https://prodocs.easyeda.com/en/format/index/#add-change-delete-append-only-resolved-by-eventual-consistency)

每对原件的 `page_uid_observation` 按归档中的普通原理图页统计直接 UID。这里的 `active` 表示命令指定的图页。网表键按指定页、其他页、歧义、未定位分别计数，缺少直接 UID 的组件单列。同一图页重复出现的逻辑 UID 只计一个键，跨页同 UID 标记为歧义。内容一致时可复用归档的 UID 索引，每份 ENET 都独立匹配。若页记录无法解析，报告保留诊断状态。计数反映器件键声明，脚网、隐藏层次、导出范围及同修订仍需独立证据。

`candidate-checked` 仅表示所提交文件的内容对照成功。`archive_enet_binding=unverified`、`revision_authority=unknown` 和 `fresh_readback=not-verified` 仍待独立核验。需另保留真实节点身份、活动 PCB 的 IPC/焊盘回执及其同次绑定。旧 0.23.0 扩展和 768 KiB 私有回执仍可按上面的原方式核对。

每次采样另有原生 IPC 及完整 typed 焊盘 JSON 时，可加 `--pcb-evidence`。八个附加工件按同一槽顺序各传 IPC 和 typed JSON。所有 16 个输入路径必须各自独立。此选项要求四份归档的 `project2.json` 明示与 `--expected-project` 一致的 UUID。

```powershell
. ./scripts/project-env.ps1
python scripts/epro2_source.py --native-saved-node-control D:/private/a.epro2 D:/private/a.enet D:/private/ar.epro2 D:/private/ar.enet D:/private/b.epro2 D:/private/b.enet D:/private/br.epro2 D:/private/br.enet --pcb-evidence D:/private/a.ipc D:/private/a-pads.json D:/private/ar.ipc D:/private/ar-pads.json D:/private/b.ipc D:/private/b-pads.json D:/private/br.ipc D:/private/br-pads.json --expected-project project-id --expected-page schematic-page-id --expected-pcb pcb-id
```

`captures[].pcb_evidence` 复用独立 IPC/typed 焊盘对照报告。可解析的所选设计记录另有 `captures[].archive_pad_evidence`，按归档器件 ID 和 `PAD_NET` 的焊盘实体标识，核对 typed 的器件、位号、焊盘号与原始网名。两组来源的差异按槽阻断，报告只给差异计数、归档行摘要、票据与 typed 数组位置。同一调用遇到完全相同的 EPRU 正文可复用声明解析，各槽仍单独核对 typed 数据并保留原件摘要。

`captures[].enet_pad_evidence` 按 ENET 的器件 UID、原始脚号，与 typed 的 `uniqueId`、`padNumber` 核对。`01` 和 `1` 是不同的编号。位号用于确认匹配，不用于补写缺失 UID。重复器件 UID 的实体不参与配对。同号焊盘的每个实体均须参与网名检查，保留分组和原数组位置。空网和 `N/C` 均计为未解析。ENET 自带的 `Pin Number` 声明若与原始键不一致，按冲突处理。具名冲突、器件 UID 缺失或重复均可阻断整槽。

仅一侧出现的键进入 `scope_gaps`。其余检查无阻断时，子报告标为 `partial`。ENET 导出的逻辑键和活动 PCB 已观测的焊盘覆盖可能不同，归档中的图页 UID 普查仍由 `page_uid_observation` 单列。位置索引从 1 开始，报告给出最多 12 项诊断样本。相等的逻辑声明只能作为来源候选，物理映射、全设计覆盖和共同修订各按独立证据核验。

每个 `*-reopen` 槽须与对应首次槽匹配 IPC 非注释正文、typed 器件身份与排序后的焊盘记录。IPC 注释或 typed 信封变化仍单列原始字节差异。每槽对照阻断及重开差异均会影响四路退出状态，候选报告仍可能包含 IPC `partial` 和 `unresolved_nets`。所有原件在报告输出前复读。参数分组来自调用方，采样窗口与共同保存修订仍需要独立回执。

对单份原件发生的退出 1，四路 CLI 在标准错误输出 `capture_slot`、`artifact` 和 `phase`。`a-first`、`a-reopen`、`b-first`、`b-reopen` 依次对应四次采样，`archive`、`enet`、`ipc`、`typed-pads` 区分工件，`read`、`validate`、`reread` 分别指向读取、原件校验及结束前复读。缺件或文件访问失败只给出固定错误消息。参数组不完整或文件路径重复等全局错误没有单一路径位置。退出 3 的内容差异可查 `node_a`、`node_b` 和 `between_nodes`，单槽结果在 `captures`。

## 核对 IPC-D-356A 与 PCB 焊盘

在获准本地处理原文的 PCB 页选择「AI 在线上下文 → 显示私有 IPC-D-356A 与焊盘坐标（仅供本地核对）」。保持当前 PCB 不动。菜单在 30 秒内按 IPC 文件、焊盘两轮、IPC 文件的顺序读取，并在各轮检查浏览器、工程、当前 PCB、标签和可用修改时间。两轮焊盘记录必须相同。每份 IPC 限 512 KiB，最多 256 个器件及 4096 个焊盘，转义后的弹窗限 4 MiB。导出接口处于 Beta 预览，本菜单供测试工程使用。[官方 IPC 导出接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_manufacturedata.getipcd356afile.html) · [官方焊盘属性](https://prodocs.lceda.cn/cn/api/reference/pro-api.ipcb_primitivecomponentpad.html)

将完整弹窗 JSON 以 UTF-8 保存到 D 盘私有目录。内容有原始 IPC 字节的 Base64 和带摘要的 `pads_json` 字符串。复制截断时停止。菜单不会触发下载。请勿将原文提交到 GitHub 或发送给外部模型。在 D 盘仓库根使用无配置 PowerShell 运行以下命令。

```powershell
. ./scripts/project-env.ps1
python scripts/ipc_pad_capture.py --input D:/private/ipc-pad-capture.json
```

- 退出 0 的 `candidate-checked` 表示本次诊断通过。退出 3 查看 `blockers`。退出 1 表示输入或支持范围校验失败。输出包括输入摘要和计数。`comparison.address_samples` 分列两侧缺项和重复键，各取最先遇到的 12 个键，每键最多 12 个定位。`occurrences` 是该键的总记录数。`pad_rows` 为 `pads_json` 数组序号，`ipc_lines` 为第一份 IPC 的原文行号，两者均从 1 开始。具名冲突样本则同时给出两侧位置。输出只包含位置和计数，定位原值仍需本机原文。
- IPC 文本按固定列读取 CUST 0/1 的 317/327/367 坐标记录。比较两次非注释记录，换行或注释变化仍单列字节差异。拼板或多图像记录阻断单板推断，其他未解析的记录单列在 `ipc_coverage`。
- 对单图像的 IPC-D-356A，`ipc_coverage.board_edge_observations` 另列可解释的闭合 `BOARD_EDGE` 段。`389` 起始行的首组字段是绘制尺寸，其后是实际首点。紧邻 `089` 续行可省略未变的一轴。每段保留首末原文行、顶点数和原始 IPC 单位的中心线边界。`board_edge_units` 区分十分之一 mil 和微米。带提笔、步进、多图像的记录保留在原覆盖范围。闭合段要求不同的顶点与非零有向面积，自交和制造有效性仍需验证。最多返回前 12 段明细，存在更多段时另报 `board_edge_observation_count`。相对顶点摘要按首点作原点、原序逐点编码为 ASCII `x,y` 与结尾 LF，包含闭合点。同一轮廓换起点或遍历方向可能改变摘要。电气覆盖计数和阻断状态按原规则报告。 [公开 IPC 格式指南](https://web.pa.msu.edu/hep/atlas/l1calo/hub/hardware/components/circuit_board/ipc_356a_net_list.pdf#page=12)
- 按大小写敏感的「位号、焊盘号」逐对核对。仅单边存在、重复编号、具名网冲突分别报告；未知、空值与 IPC `N/C` 保留未解析。过孔及不带完整位号和焊盘号的记录不参加器件配对。位号别名需要另有来源证据。`ipc_net_aliases_declared=true` 表示第一份 IPC 有网名别名声明，本轮所有配对网名保留未解析。
- 在 `comparison.named_net_evidence` 查看唯一地址上的具名网证据。`no-named-pairs` 表示虽有唯一地址配对却没有任何可比较的具名网，`partial` 表示仍有未解析项。`named-conflict`、`no-unique-pairs` 和 `all-unique-pairs-agree` 分别表示存在具名冲突、没有唯一地址、全部唯一配对的具名网相同。`unresolved_reasons` 分列 IPC 别名声明、空值、`N/C` 字面量及 PCB 的 `null`、空值、`N/C`。多个原因可落在同一地址，计数可重叠。`unresolved_samples` 最多 12 项，保留焊盘行序号和 IPC 原文行号。按原生 typed 回执核对时，每个样本另带 `typed_locator`，指向 typed 原数组中的器件和焊盘，两级索引均从 1 开始。退出 0 也可能只支持位置，具名网、未配对地址、重复实体和保存修订分别核对。
- 坐标使用画布 mil 值，在至少三个不共线的唯一配对上检查四种轴符号和统一平移，每轴容许一个 IPC 量化单位。只有唯一拟合才给相对坐标候选。报告保留 `physical_mapping=not-verified`、`common_revision=unknown`、`design_wide_coverage=unverified`。正式物理脚焊盘确认仍需独立封装和保存修订证据。
- `comparison.repeat_positions` 对重复地址单独试算。先由唯一地址固定方向与公共平移区间，再对两侧各两个实体的组分别试正序和交叉配对。只有每组均有唯一候选，且所有组与标定仍共享一个非空平移区间时，才在至多 12 组样本中给出 `pad_row` 和首份 IPC 的 `ipc_line`。不支持的重复组大小、量化歧义、坐标冲突、非主图像、多图像或双读正文变化会阻止输出配对。重复地址仍会阻断正式对照。候选只用于定位几何实体。

### 核对独立导出的 IPC 和 typed 焊盘

在同一获准 PCB 页面保留原生 IPC-D-356A 文件和 EasyEDA Agent `pcb list --include-pads --window <window-id>` 的原始 v1 JSON。先通过只读上下文确认工程和 PCB。两份文件保存到 D 盘，再执行：

```powershell
. ./scripts/project-env.ps1
python scripts/ipc_pad_capture.py --ipc D:/private/board.ipc --typed-pads D:/private/board-pads.json --expected-project project-id --expected-pcb pcb-id
```

报告核对 typed 回执中的项目、PCB、标签、完整性和采样计数，并保留两份原件的 SHA-256。`typed_pad_locators` 将诊断中的 `pad_row` 映射回原始 `components`、`pads` 数组的 1 起始位置，`ipc_lines` 指向原始 IPC。重复装配地址会阻断唯一配对。退出码 0 为候选，3 为对照受阻，1 为输入拒绝。此入口分别读取两份原件，报告 `ipc_document_binding=unverified`、`common_revision=unknown`。 [IPC-D-356A 原生导出](https://prodocs.lceda.cn/cn/pcb/export-ipcd356a/)

### 核对 EPRO2 归档与 typed 焊盘

将同一个获准工程的原生 EPRO2 和所选 PCB 的原始 typed 焊盘 JSON 保存到 D 盘。事先记录工程、原理图页及 PCB 的标识。此入口沿用[原件核对](#用原生原件对照)的分段归档投影，并校验 typed 回执的 PCB 身份和采样范围。

```powershell
. ./scripts/project-env.ps1
python scripts/ipc_pad_capture.py --archive D:/private/project.epro2 --typed-pads D:/private/pcb-pads.json --expected-project PROJECT --expected-page PAGE --expected-pcb PCB
```

核对器按 PCB 器件 ID、焊盘编号，以及由器件前缀和本地焊盘 ID 拼接的标识，将归档 `PAD_NET` 与 typed 焊盘对账。报告分列具名一致、两边均空、单边缺项、网名未取得、未解析和冲突。两边均空仍保留连接状态未知，`N/C` 按未解析处理。`difference_samples` 记录可用的归档行摘要及 typed 数组位置。不同焊盘实体可以有相同的位号和焊盘编号，`duplicate_typed_addresses` 统计这类重复地址。IPC 唯一配对仍需单独核对。

退出码 0 表示来源和宿主记录的候选对照，3 表示对照受阻，1 表示输入拒绝。共同修订、物理脚焊盘映射和电气验证仍须有独立证据。这个入口读取的两份原件只留在本机 D 盘。

### 按需复取与公开样板回放

只采样时，从 GitHub 取一个已核对的 `.eext` 即可。从扩展私有回执复算 `--input` 时，从同一提交取以下标准库脚本，保留 `scripts/` 层级，按上例加载环境。分发的 `eda-online-check.mjs` 用于 ENET 等其他菜单。

- [project-env.ps1](../../../scripts/project-env.ps1)
- [ipc_pad_capture.py](../../../scripts/ipc_pad_capture.py)
- [ipc356_source.py](../../../scripts/ipc356_source.py)
- [epro2_source.py](../../../scripts/epro2_source.py)
- [bounded_io.py](../../../scripts/bounded_io.py)

运行 `--ipc`、`--scoped-run` 或 `--archive` 时，从同提交再取两个脚本。

- [compare_jlceda_archive_records.py](../../../scripts/compare_jlceda_archive_records.py)
- [audit_jlceda_archive_body.py](../../../scripts/audit_jlceda_archive_body.py)

开发者可在 D 盘工作树复跑 [固定 0.21.0 公开样板](../bench/replay-online-ipc-pads.mjs)。需要 Node.js 22+、Python 和 GitHub 原始文件网络。脚本从本地 Git 固定提交读取 0.21.0 发行包的原始字节。脚本在内存运行已发布的扩展代码和四条公开对照。结果覆盖同板配对、跨导出差异及双侧缺项定位。

```powershell
. ./scripts/project-env.ps1
node adapters/jlceda/bench/replay-online-ipc-pads.mjs
```

## 核对当前页属性图元

在获准读取的原理图中选择「AI 在线上下文 → 核对当前页属性图元与源码（仅显示摘要）」。保持当前页不动，菜单会清除跨页暂存。此菜单与下方私有属性菜单都在两次普通器件读取前后各调用一次 [sch_PrimitiveAttribute.getAll()](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_primitiveattribute.getall.html)。两轮属性按 ID 排序后必须完全相同。源码和网表也分别读两次。遇到下述允许范围之外的读数变化、页面身份变化、缺接口、属性为空、ID 重复或超过 30 秒时停止。

在 `attributes` 里看两侧总数。每个属性图元按 ID 配对，再逐项比较父图元、键和值。仅处理当前页的 ATTR，不合并模板。相同的空值只表示观察结果相同，不能证明来源身份。

- `match + mismatch + source_only = source_count`，将 `source_only` 换成 `host_only` 得到 `host_count`。
- `sample` 至多列出 12 个差异。源码行从 1 起，仅宿主有时行号为 null。缺记录、值为 null、空串、有文本分别记为 `absent`、`null_value`、`empty`、`text`。只有 ID 配对后才比较父图元、键和值。仅显示状态和行号。官方[值接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.isch_primitiveattribute.getstate_value.html)标为字符串，遇到 null 单独报告，缺方法或 undefined 拒绝。
- 源码使用下节的限制。属性模式还支持首行即 SCH_PAGE 且最后一个 ATTR 为完整 JSON、末尾无竖线的活动页文本。原样计算摘要。直接属性为 null 时 `fields` 单独统计，不从声明补写。没有模板的活动页无法逐脚追溯模板。

0.25.0 可比较实测的活动单页导出。首行须为固定外壳的 `SCH_PAGE DOCHEAD`，UUID 和 `editVersion` 经核对，`version` 等于本次 `updateTime` 的字符串。若两次只在该头的导出元数据中不同，其余记录和换行必须逐字一致。正文仍须通过唯一 ID 和严格 JSON 检查，活动单页记录外壳只接受 `type`、`id` 和可选整数 `ticket`。最后一条完整 `POLY` 可省略尾部分隔符，直接属性的 JSON null 单独计数。多段源码、正文变化、未知外壳字段和末行截断仍拒绝。

当上述导出元数据变化时，`source_sha256` 为第一次原文摘要，`source_readback.state=same-page-records`，`source_readback.repeat_sha256` 为第二次原文摘要。这里只核对当前活动页记录，仍保留修订未知。

**离线复算**需要另有同次私有原件。本摘要菜单只显示摘要。带 `source_readback` 的 v2 绑定使用下节的私有采样。复算旧版或双读逐字相同的 v1 绑定时，用同版[单文件核对器](#单文件核对)，标准输入按顺序为一行原理图私有回执和网表（1 MiB 内）、一行属性数组（2 MiB 内）、源码原始字节（2 MiB 内）。前两行各以 LF 或 CRLF 结束。每条属性只含 `id`、`parentId`、`key`、`value`，最多 32768 条。属性顺序可变，源码末尾不能增删换行。用菜单返回的两个摘要替换以下参数。

```text
node D:\eda-online-check.mjs --require-page-source <source_sha256> --attributes <attribute_binding_sha256>
```

绑定值取规范化图页回执（含网表摘要）、源码摘要和按 ID 排序的属性数组，以 LF 连接后计算 UTF-8 SHA-256。成功只表示能够复算，不能证明宿主身份、共同修订或批准迁移。在有封存原件的 D 盘开发树中加载项目环境并编译后，运行 `node adapters/jlceda/bench/replay-online-unit-pins.mjs --attributes` 可重现两组桌面数据模拟。该实验以活动页文本模拟属性接口返回值。

## 同次私有属性采样

仅在获准本地处理完整源码时选择「AI 在线上下文 → 显示当前页私有源码、属性与网表（仅供本地核对）」。0.18.0 起按上节规则双采样。保持页面不动，不要共享屏幕。扩展不保存文件、不操作剪贴板。不要上传原文、发给外部模型或放进命令行。

1. 单独记下窗口标题末尾的 64 位小写十六进制 `attribute_binding_sha256`。正文是同次回执、网表、源码和属性数组组成的 `page-attribute-capture`。将完整正文留在 D 盘私有目录，按 UTF-8 单行 JSON 保存，末尾可带一次 LF 或 CRLF。标题或正文被截断就停止。浏览器能否完整显示和复制尚待实测。
2. 正文按窗口转义后的 UTF-8 字节计，最多 4 MiB。核对器也按此规则复算，压缩转义字符不能绕过上限。按[单文件核对](#单文件核对)验证工具后，在无配置 PowerShell 中操作。摘要来自标题，不从待检查文件提取。

当 0.25.0 返回 `source_readback` 时，私有采样为 `schema_version=2`，沿用第一次源码原文，并把该声明加入标题绑定摘要。CLI 可复算标题绑定和第一份原文，第二次原文未附在包中。逐字相同的双读仍使用既有 v1。

```powershell
$binding = Read-Host '输入窗口标题末尾的摘要'
if ($binding -cnotmatch '\A[0-9a-f]{64}\z') { throw '标题摘要不完整' }
node $file --input-file 'D:\private\capture.json' --require-attribute-capture $binding --trace-pins
if ($LASTEXITCODE) { throw '核对失败，保留原件并停止' }
```

去掉 `--trace-pins` 只看摘要，改成 `--trace` 可定位单元。保留 `--trace-pins` 则一次返回摘要、单元和逐脚位置。没有模板时保留未解析状态。退出码 0 仍须检查差异，不能据此证明版本一致或批准写入。已有 0.17.0 三段输入继续使用上节的 `--attributes`。

## 对照当前页源码

打开获准读取的原理图，点「AI 在线上下文 → 核对当前页源码与器件绑定（仅显示摘要）」。这个菜单和两个属性菜单读取[当前文档源码](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filemanager.getdocumentsource.html)。执行期间不要编辑或切页。30 秒内前后各读一次源码和原理图网表，中间读两轮普通器件。仅在本次内存中核对，不保存或显示源码。执行本菜单会清除上一次跨页暂存。

看到 `page-source-summary` 后先看 `fields.footprint`。例如封存回放的 38 个单元中，15 个直接封装编号相同，23 个缺直接属性。即使 `summary.footprint` 中宿主与网表全部相同，仍须追查这 23 项。

- `fields` 按单元统计直接 ATTR 与宿主关联的对象 UUID。分别列出相同、不同、属性缺失、值为空、宿主未报告。仅比较对象编号，不能确认库或修订。未观察到的其他 COMPONENT 图元单列，不能据此认定缺件。
- `declarations` 从直接 Device 出发，查同文件 DEVICE META 的 attributes 和对应类型的文档。符号还须匹配子件 PART。按单元分别统计声明与宿主相同、不同、未解析、宿主未报告。`missing_direct_match` 是缺直接属性且声明与宿主一致的子集。`direct_conflict` 只数直接编号与声明编号明确不同的项，即使找不到文档也保留冲突。两项不可与主计数相加。
- 本次封存样本中，23 个缺直接封装的单元均能找到与宿主编号相同的声明。另有 14 个单元的直接封装和宿主一致，却与声明冲突。C1 的直接 Device 为空，无法循此路径确定声明。`inheritance=unknown`，不由编号一致推断继承。
- `issues` 展示前 12 项。单元按图元 ID 排序，序号和源码行号均从 1 起，缺属性时只有器件行。总数看 `issue_count`。另查 `summary` 中宿主与网表的差异。均为候选观察。
- 支持末段为唯一 SCH_PAGE 的有限逐行格式，前段可为 DEVICE、SYMBOL、FOOTPRINT、BLOB。UTF-8 最多 2 MiB、32768 行、每行最多 131072 个 UTF-16 码元。工程树与 META 同时提供原理图 ID 时必须相符。身份不明、页内出现未支持记录、原文变化或缺接口时停止。真实在线返回格式待验证。

### 核对未进入普通器件回执的图元

自 0.16.0 起，在同一摘要的 `unobserved` 中单列本页其他 COMPONENT。只取实例直接 Symbol 指向的符号文档，核实同一 PART 后按 META 的数值型 docType 分类。18 为网络标识，20 为图纸符号，2、17、19、21、22 归入其他已知类型。其余归入未解析。四项合计应等于 `unobserved_components`。分类不保证全工程覆盖。

1. 只对网络标识查看 `global_name`。实例 Global Net Name 缺属性、JSON null、空或纯空白、非空文本和其他无效值分别记为 absent、null_value、empty、text、invalid。重复的网名或 Name 属性及其内嵌写法都会使本次核对停止。
2. `direct_vs_device` 比较实例全局网名和器件声明，`direct_vs_name` 比较实例全局网名和实例 Name，`name_vs_device` 比较 Name 和器件声明。器件声明只取直接 Device 的 META.attributes，且其中 Symbol 须与实例直接 Symbol 相同。只有两侧都有非空文本才按原文比较。无法比较时保留 unknown。
3. `conflicts` 按图元计数，任一文本对不同即计一次。按 `sample` 回查前 12 个差异的原文行号，`truncated` 表示是否还有更多。样本不显示网名。`in_emitted_nets` 仅表示相应文本是否出现于本次原理图网表的网络集合，null 表示无法比较。

同一器件模板在不同实例上可能有不同名称。网表里同时出现两个名字也不能确定该标识究竟接到哪个端点。保留差异，不自动改名或连线。旧版回执不返回此分项，不要用零补齐。

### 在本地复算源码摘要

0.15.0 保留旧回执的版本识别，但对前置模板增加校验。0.14.0 接受过的源码若含重复文档 ID、同文档多个 META、同符号重名 PART、错误的目标类型或未支持的 DEVICE 记录，本版会拒绝。保留原件和失败记录。复现旧结果时按历史提交取回对应程序，旧结果不能作为新版通过证据。

仅在已有同页的[私有原理图单行输入](#同次读取的私有输入)、独立保存的同次源码及可信预期摘要时使用。摘要菜单不导出这些文件。先按[单文件核对](#单文件核对)校验程序。标准输入为一行含 receipt 和 enet 的 JSON（最多 1 MiB），一个 LF 或 CRLF，再接源码原始字节。保留源码 BOM 和末尾换行。以下示例用无配置 PowerShell 从 D 盘读取，环境变量中放预先核实的 64 位小写十六进制 SHA-256。

```powershell
node -e "const read=require('node:fs').readFileSync, line=read('D:/private/page.json'); const input=Buffer.concat([line,line.at(-1)===10?Buffer.alloc(0):Buffer.from('\n'),read('D:/private/P1.esch2')]); require('node:child_process').execFileSync(process.execPath,['D:/eda-online-check.mjs','--require-page-source',process.env.PAGE_SOURCE_SHA256],{input,stdio:['pipe','inherit','inherit']})"
if ($LASTEXITCODE) { throw '无法复算源码摘要' }
```

退出码 0 只表示完成核对。检查 `source_sha256`、`enet_sha256` 和统计是否与本次观察一致。摘要无法独立证明采集时间、宿主身份和共同修订。禁止把源码或私有网表放入公开报告。

### 逐单元定位

把上例中的 `process.env.PAGE_SOURCE_SHA256]` 换成 `process.env.PAGE_SOURCE_SHA256,'--trace']`。此时返回 `page-source-trace`。先核对上述两份摘要和规范化回执的 `canonical_receipt_sha256`。同一份输入中，`locators` 包含全部已观察单元，按图元 ID 排序，序号和行号从 1 起。行号仅对给定摘要的源码有效。输出留在本机。

1. 从 `page_line` 查页面，按 `component_line`、`designator_line`、`unique_id_line` 查单元身份。重复位号还须核对子件。
2. 对照 `attr_line` 和 `document_line` 查直接属性及其文档。由 `device.meta_line` 另查声明及 `declared_document_line`，用 `symbol.part_line` 验证该声明所属的具体子件。没有行号时查看相应状态，禁止回填。
3. `direct_conflict` 为 null 表示两端没有足够编号可比较。`host_vs_enet` 为 null 表示网表无该器件，字段为 unknown 表示该编号无法比较。两者都需要继续查证。定位结果保持 blocked。

### 逐脚定位

沿用逐单元定位的输入，把 `--trace` 换成 `--trace-pins`，即 `node D:/eda-online-check.mjs --require-page-source <源码SHA256> --trace-pins`。两个开关互斥。只有离线 CLI 增加这一模式，在线菜单不提供逐脚明细。

1. 在 `page-source-pin-trace` 中按 `unit_index` 联读 `pin_trace` 与 `locators`。先查符号来源。直接 Symbol 指向的子件记为 direct。仅当该属性不存在时，才可沿本单元直接 Device 的 META 声明定位，记为 declared。空值、缺文档或缺子件记为 unresolved。直接编号与声明冲突时记为 conflict。后两种情况不给出配对。
2. `pin_index` 从 1 起，按单元内回执引脚图元 ID 排序。仅在同一符号文档、同一 PART 内按“单元图元 ID + 连字符 + PIN 图元 ID”精确定位。当前格式要求 PART 在 PIN 前。重复的已观察图元 ID、重复属性和错挂子件的引脚属性会导致拒绝。
3. 按 `part_line`、`pin_line`、`number_line`、`name_line` 回查原文。行号从 1 起，缺行是 null。脚号和脚名分别按原文比较，空白或缺值为 unknown，01 与 1 不同。`extra_pins` 统计该子件未匹配的模板引脚数，未定位子件时为 null。

即使两项均为 match，仍须单独检查宿主符号 UUID、声明和网表。文本相同不能证明继承规则、独立脚与焊盘映射、NC、共同修订或完整覆盖。

## 两步核对原理图与 PCB

0.13.0 新增两个只读菜单。请在同一个在线编辑器窗口、同一测试工程操作，无需 Node、网关或复制网表。两次操作之间不要编辑工程。

1. 在原理图选「① 暂存当前页供 PCB 核对（仅内存，120 秒）」。见到 `page-staged` 后关闭提示。
2. 切到同板 PCB，选「② 核对暂存页与当前 PCB（仅显示摘要）」。须在暂存后 120 秒内完成。每侧最多等待 30 秒。
3. 先看 `state=candidate-checked`、`kind=page-board-summary`、`enets_checked=true` 和 `board_link=matching-observations`，再按[单文件核对](#单文件核对)解读差异。匹配数量不代表工程通过。空网不能当作 NC。

暂存包含私有实例、关联、网名和其他已解析属性，不保存原始网表字符串，不写文件或网络。第二步取用一次，失败也会消耗。其他本扩展菜单、新暂存、超时或重载都会让旧暂存失效。在 V4.1.148 的公开 P1 暂存成功，切至 PCB1 后第二步返回 `page-unavailable`。遇到该情况可做单侧排查，或在获准处理完整网表时使用[私有输入](#同次读取的私有输入)复核。 [现场记录](../../../docs/progress/2026-12-30-M4.1-N1-LIVE-PAGE-BOARD-REPLAY.md)

0.24.0 增加「一次核对当前页与同板 PCB（仅显示摘要）」。从有明确板归属的原理图页发起。扩展按已核对的板树选择唯一 PCB，可能打开并保留该 PCB 标签，采样结束后回读起始原理图焦点。候选摘要须有 `focus_restored=true`。错文档、错标签或修订标记变化时停止采样。无法确认焦点仍在本次预期范围时停止恢复。若宿主焦点调用已超时但尚未完成，`focus_restored` 为 null，调用结束前其他菜单返回 `busy`。命令只核对已观察的关系，保留 `common_revision=unknown` 与 `physical_mapping=not-run`。 [官方打开文档](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_editorcontrol.opendocument.html) [官方文档就绪接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_editorcontrol.waitfordocumentready.html)

就地路径每侧的原始网表和紧凑回执分别限 1 MiB。私有两行路径每侧含转义、回执及原文合计限 1 MiB。两条路径均能接受的相同输入才可对照摘要，忽略菜单额外的中文提示。摘要不含原文，不能回放或替代回执。

## 在浏览器就地核对

只看一侧时无需 Node、剪贴板或导出文件。在原理图选择「就地核对当前页与网表（仅显示摘要）」，在 PCB 选择「就地核对 PCB 与网表（仅显示摘要）」。每次只处理当前一侧，读取两次网表、两轮器件及五次上下文。不要在采样中切换页面。已在 V4.1.148 的公开 RA6E2 P1 与 PCB1 上各获得一份现场摘要，大数据量页面的显示范围仍需现场复查。

- 先看中文提示和 `summary`。原理图按 UID 汇总多单元器件的脚号，PCB 按焊盘实例分别统计。仅网表可见可能涉及其他页。空网、未报告、缺号分别保留。
- `positions.total` 统计本次可定位的待核项，包括关联未报告或 UUID 不同，同一实例可有多项。最多展示 12 项，先列缺件和脚或焊盘差异，再列关联。器件实例和所属端子分别按图元 ID 排序，从 0 编号。仅网表可见的器件或编号没有对应实例位置，另见汇总。禁止把下标套用到另一次采样。
- `candidate-checked` 表示本侧比较完成。返回值和弹窗仅有摘要、计数、位置与范围信息，不能作为跨侧输入。出现 `incomplete` 时停止判断。需要定位具体器件或跨侧差异时，按下文保留同次私有输入，再运行严格 CLI。两侧分别通过也不能认证共同修订。

## 其余只读菜单

1. 「核对当前工程与图页」只读取两组身份并分别报告读取工程、保存文件两个接口的可见性。兼容字段 project_export 仍表示两个接口同时可见。
2. 「读取工程摘要（仅内存）」调用一次 getProjectFile 请求 EPRO2，要求「工程管理 → 下载工程」权限。上下文菜单的 `read_project` 只检查接口是否存在，`host-error` 可由权限拒绝或其他宿主异常引起。仅对 1 字节至 16 MiB 的 Blob 计算 SHA-256。无需 saveFile。原理图、项目、标签或浏览器身份变化时丢弃结果。30 秒截止只限制等待，不能取消已发出的宿主请求。`digest-candidate` 只表示取得字节摘要。[官方工程导出权限](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filemanager.getprojectfile.html)

3. 「核对选中器件引脚（只读）」只读一个普通元件。5 秒内依次读取上下文、选择和引脚、上下文、选择和引脚、上下文。保持选中同一器件并等待对话框。切页、换选、属性变化、缺接口、图元 ID 重复或脚数不在 1 至 256 范围时丢弃候选。不会读工程文件、更新图元或改选择。成功状态为 `pins-candidate`。原脚号和脚名不做数值转换或修剪，字段最长 128 个 UTF-16 码元。相同编号按图元 ID 独立保留。空脚名可见，未报告的子部件和非连接标志记为 null。false 仅表示未标记，不能推断导通。

4. 「核对器件、符号、封装与引脚（只读）」在两次选中器件采样中同时核对三种来源关联。返回 `bindings-candidate` 时，顶层 `bindings` 包含 device、symbol、footprint。各项只保留 library_uuid、uuid 和可选显示名 name。标识限 1 到 128 个英文字母、数字、下划线或短横线。显示名未返回时为 null，空字符串保留。关联接口返回 undefined 时整项为 null，表示未取得该关联。接口缺失、异常、字段格式不符或两次值不同均不交付局部数据。此操作不查询目标器件库。

5. 「核对当前页器件并绑定原理图网表摘要（只读）」按[当前图页普通元件](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_primitivecomponent.getall.html)调用 `getAll('part',false)` 两轮，在前后各读取一次 [JLCEDA 原理图网表](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_netlist.getnetlist.html)，共核对五次上下文。两次原文相同且 projectId 匹配时，`page-candidate` 保留原文 UTF-8 长度、SHA-256 和分单元的关联与引脚。限 30 秒，1 至 256 个图元，每个 1 至 256 脚，合计最多 4096 脚。原文、转义后的回执各限 1 MiB。图元重复、UID 与位号冲突、同器件单元名重复或不明、同器件内出现重复脚号时整批停止。单图元允许未知单元名。只报告接口返回的范围，不能证明未加载页、层次块、隐藏网络或单元集合完整。

从 0.19.0 起，缺少 `sch_Netlist.getNetlist` 时使用 `sch_ManufactureData.getNetlistFile(undefined, 'JLCEDA')`。从 0.23.0 起，旧接口首读明确返回空字符串时也可切换。切换前重新核对工程和活动页。两次有效采样使用同一接口，回执 `schematic_netlist.api` 记录它。文件按严格 UTF-8 解码并保留开头的 BOM。旧接口报错或第二次读空时停止采样。0.18.0 及更早回执只接受旧接口标识。实际在线版本和权限需现场核对。 [官方网表文件接口](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_manufacturedata.getnetlistfile.html)

在普通 PCB 页单选一个器件，点「核对选中器件焊盘与网名（只读）」。扩展分别在两次单选前后共核对三次工程、文档、标签和当前 PCB。每次按所选图元 ID 重新读取器件并核对类型及 ID，再取库器件、封装和 1 至 256 个所属焊盘。总时限 5 秒。身份缺失、焊盘号为空、归属不符、重复图元 ID、前后变化均返回 incomplete。只读编辑器内存，接口处于 Beta 阶段，仅供测试。参见官方[菜单配置](https://prodocs.lceda.cn/cn/api/guide/extension-json.html)、[当前 PCB](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_pcb.getcurrentpcbinfo.html)、[单选查询](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_selectcontrol.getallselectedprimitives.html)、[按 ID 读取器件](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_primitivecomponent.get.html)及[器件焊盘](https://prodocs.lceda.cn/cn/api/reference/pro-api.ipcb_primitivecomponent.getallpins.html)。

从 0.10.0 起，PCB 单选、批量与带摘要批量均可读取 Device 的两种编号格式。字符串沿用原结构。若 `getState_Component()` 返回的 uuid 是描述对象，仅取其自身的 uuid 字符串，并在 `bindings.device` 增加 `uuid_path="uuid.uuid"`。只保留外层显示名。原理图和 PCB 封装不接受嵌套编号。两次采样的路径不同也会拒绝。此兼容处理源于[桌面隔离副本观察](../../../docs/progress/2026-12-27-M4.1-N1-HOST-BINDINGS.md)，真实在线版返回类型待核实。

0.10.0 至 0.26.0 的 PCB 单侧与联合对照成功时，CLI 在 `pcb_binding_observations` 分列嵌套编号数、器件和封装库标识各自与当前工程标识相等的次数、各自未报告数。计数按 PCB 器件，包含未配对项。两个库标识即使都与工程标识相等，仍保留 `library_authority=unknown`。未报告项不计作编号不同。历史 0.9.0 回执只接受原格式，仍可使用同版本回执复核。

成功返回 `pads-candidate`，含 `context.pcb_id`、`bindings.device`、`bindings.footprint` 与 `component.pads`。焊盘按图元 ID 排序，保留父器件 ID、原始编号和网名。同号焊盘分别保留。网名未报告记 null，空串原样保留。两者都不能解释为 NC。

在普通 PCB 页选择「批量核对器件焊盘与网名（只读）」，无需先选器件。扩展两次调用 [getAll](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_primitivecomponent.getall.html)，每轮逐个读取器件焊盘，并在开始、轮间、结束核对工程、标签、PCB 和可选的 [lastModifiedAt](https://prodocs.lceda.cn/cn/api/reference/pro-api.idmt_projectitem.html)。成功返回 `board-candidate`，`items` 按器件图元 ID 排序，每项含 component 和 bindings。未报告的修改时间记为 null。采样相同仍不能排除中间发生变动、接口漏项或导出修订不同。

批量模式限 30 秒、1 至 256 个器件，每件 1 至 256 个焊盘，合计最多 4096 个。转义后的紧凑 JSON 最多 1 MiB，需要 Blob。器件图元 ID、UID 或位号重复，读取异常、超限或两轮数据不一致时丢弃整批。实际对话框的显示和复制上限尚未验证，复制不完整时请只核对单个器件。

需要核对 PCB 网表原文时，选择「批量核对焊盘并绑定 PCB 网表摘要（只读）」。在两轮器件读取前后各调用一次 [PCB_Net.getNetlist](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_net.getnetlist.html)，格式为 JLCEDA，合计五次上下文检查。要求两次文本相同，projectId 等于当前工程，UTF-8 不超过 1 MiB。仅在解析时去掉一个开头的 BOM。回执 pcb_netlist 中保留接口、格式、样本次数、字节数与原文 SHA-256。此菜单不显示网表原文。普通批量菜单不调用网表接口，pcb_netlist 为 null。

所有菜单共用并发保护。摘要模式缺 Blob 或 Web Crypto、权限拒绝、超时、空文件和超限均返回 incomplete。扩展只接受 isClient() 严格返回 false。请勿在公开反馈中粘贴私有工程标识或完整回执。

## 同次读取的私有输入

默认用就地核对菜单，无需显示网表原文。仅在获准查看完整网表且剪贴板不向其他设备同步的环境中使用以下两个入口。不要把原文贴到终端命令、聊天、外部服务或 GitHub。

1. 在原理图点「显示原理图严格核对输入（含私有网表原文）」。在对应 PCB 点「显示 PCB 严格核对输入（含私有网表原文）」。两次操作之间不要编辑或切换工程。
2. 每个[消息窗口](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_dialog.showinformationmessage.html)应有一行 JSON，包含 `receipt` 与同次读取的 `enet` 字符串。两份按原理图在前、PCB 在后原样复制到 D 盘私有目录下同一个 UTF-8 文件，共两行。勿手工去转义、整理格式或重复导出。扩展不调用剪贴板、下载或网络接口。若无法完整复制，停止核对。
3. 可直接用下方单文件版。已有开发树时也可在无配置 PowerShell 中从根目录执行下列命令，依赖须已在 D 盘就绪。

```powershell
. .\scripts\project-env.ps1
node adapters/jlceda/node_modules/typescript/bin/tsc -p adapters/jlceda/tsconfig.json
if ($LASTEXITCODE) { throw '编译失败' }
node adapters/jlceda/build/browser-pins-cli.js --input-file 'D:\private\pair.jsonl' --require-page-board-lines
if ($LASTEXITCODE) { throw '联合核对失败，请保留原始输入' }
```

两行分别限 1 MiB，含转义和回执，换行使用 LF 或 CRLF，末行可带一次换行。仅核一侧时，将单行文件送入 `--require-sch-enet` 或 `--require-pcb-enet`。两个私有菜单沿用摘要菜单的双采样和身份检查，函数返回值不含原文。显示超限时整份拒绝。公开 P1 和 PCB1 已从两侧对话框取得完整消息并完成本地 CLI 复算。超过本次样本大小的窗口和手动复制仍需单独核验。

联合核对沿用下文的严格检查。须见退出码 0、`enets_checked=true` 和 `board_link=matching-observations`，再检查差异和缺件。旧版单独持有的同版回执和原文仍可按下文复核。不要跨版本拼接。

### 单文件核对

只下载同一提交的 [eda-online-check.mjs](../../../distributions/eda-online-check.mjs) 到 D 盘，已有 Node.js 22 以上版本即可用。仅查看摘要或复核已有输入无需安装扩展。已有完整输入文件时，把 `--input-file PATH` 放在核对模式之前。CLI 以只读方式打开普通文件，并沿用标准输入的字节上限和 UTF-8 校验。未给文件参数时读取标准输入。

```powershell
$file = 'D:\eda-online-check.mjs'
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne '82d179096a9957a1e69ae6167107045acfa016dfcddd0fc70b5726828c58d1c1') { throw '核对器与本版不符' }
node $file --input-file 'D:\private\pair.jsonl' --require-page-board-lines --summary
if ($LASTEXITCODE) { throw '停止核对，检查两份原始输入' }
```

摘要要求两行原文和双方板页归属观察一致。先查 page_only_components 和 board_only_components，再分别查 schematic 和 pcb 中相对各自网表的缺件。matched_units、matched_pins、without_pad、multiple_pads 和 extra_pads 只统计两侧已匹配器件。membership 独立统计两份网表的 UID 与位号交集。动态分类只列实际出现的类别。unknown、未运行与空串分别保留。退出 0 仍可能有差异。需要逐项位置时去掉 `--summary`，其他命令也可将开发版脚本路径替换成单文件。不要通过删除摘要选项绕过输入失败。

开发者可在加载项目环境后用 `npm --prefix adapters/jlceda test` 核验编译与发行字节。仅在发行路径不存在时运行 `node adapters/jlceda/build-online-check.mjs` 生成单文件，已有文件会拒绝覆盖。更新后同步核对 SHA-256。

### 用工程清单核对图页

两份回执可能同时漏页。若另有同一来源的文件夹格式 `.eprj3` 与预先固定的 SHA-256，沿用上面的单文件校验。用 `--manifest` 代替 `--summary`，输入为两行私有数据各带一个换行，再接清单原始字节。清单最多 1 MiB，保留 BOM、缩进及末尾换行。下例在无配置 PowerShell 7.4 以上运行，只在内存中拼接，先将摘要和路径换成已核对的输入。

```powershell
$expected = '替换为独立记录中的64位小写摘要'
if ($expected -cnotmatch '\A[0-9a-f]{64}\z') { throw '缺少预期摘要' }
node -e "const fs=require('node:fs'),p=fs.readFileSync(process.argv[1]);process.stdout.write(p);if(p.at(-1)!==10)process.stdout.write('\n');process.stdout.write(fs.readFileSync(process.argv[2]))" 'D:\private\pair.jsonl' 'D:\private\source.eprj3' |
  node $file --require-page-board-lines --manifest $expected
if ($LASTEXITCODE) { throw '清单核对失败，请保留原始输入' }
```

核对 `manifest.state=matching-declarations`、`sha256` 和 `board_pages`。仅支持显式空的 blockSymbols、当前板唯一原理图及唯一 PCB。按原理图 UUID 查图页集合，同名页分板处理。板名必须一致，回执有板 UUID 时也必须一致。另报其他原理图页、仿真页和未分板 PCB 数量。清单仅证明声明相符，未读取兄弟文件，未认证清单来源、宿主、共同修订或全设计电气覆盖。清单失败时不得降级为两行核对通过。没有普通器件的页仍不生成在线器件回执。

### 按位号核对模块边界

沿用上面的单文件校验和同一份私有输入。一次给出 2 至 256 个不同位号，区分大小写。位号会进入本机命令历史，结果也请保存在私有环境。LIMENGPC 仅查看既有结论时，在 GitHub 搜索 `M4.1-N2-BROWSER-MODULE` 即可。

```powershell
node $file --input-file 'D:\private\pair.jsonl' --require-page-board-lines --module U1 H2
if ($LASTEXITCODE) { throw '未取得模块结果，核对位号、板页关系和单元脚号集合' }
```

每个位号须在当前页、PCB 与两份网表中对应同一 UID。当前页所有已观测单元的脚号并集须与两份网表各自完全相符。两份导出都遗漏的单元仍无法发现。仅比较触及选区的具名网络，比较时保留所有导出成员，包括只见于网表的邻居。

- `summary` 中，双侧同名且成员相同的网络才可计入内部网、边界网或单端网。内部网至少有两个选中端点且没有外部端点。边界网上的选中脚记入 `boundary_pins`，外部脚记入 `external_endpoints`。两侧网名不同会按各自网名计入冲突，冲突数按网名计数。双空脚单列，不能推断 NC。
- `components` 的 board_index 和各单元 page_index 指向对应回执的 items。pins 与原单元引脚同序，pad_indices 指向该 PCB 器件的焊盘。单元 pin_indices 分别列出脚名差异及未连接标记与原理图、PCB 网表具名网之间的矛盾。焊盘未报告与焊盘空网分开。网表相符仍须查看这些差异。
- `nets` 保留两侧位置，缺侧为 null。net_index 对应该侧全部非空网名按 JavaScript 默认字符串排序后的下标。inside 和 outside 每项依次给出该侧 components 键和该器件 pinInfoMap 键各自排序后的下标。均从 0 开始，保留前导零。只在对应摘要的原始输入中查找，不跨侧比较位置编号。

返回 0 只表示生成了候选观察。结果限定在已导出的端点，保留 `engineering_gate=blocked`。不能据此推断完整单元集、共同修订、物理脚焊盘关系、宿主真实性或允许迁移。

### 复算来源工程库模板

有同一公开工程的 P1 私有属性采样、原始严格两行原理图/PCB 回执和工程库模板 JSON 时，可用下面的命令直接核对三份文件。输入位号须与模板文件覆盖的选区相同。标题绑定摘要来自 P1 原弹窗，另外两个 SHA-256 来自已固定的原件记录。

```powershell
node $file --input-file $capture --require-project-templates $binding $pair $pairSha $templates $templatesSha U1 H2
if ($LASTEXITCODE) { throw '核对失败，保留三份原件' }
```

两行原件须按原版规则完成双侧核对。私有属性回执版本若与两行原件不同，活动原理图回执除版本字段之外须逐项相等，原理图 ENET 原始摘要也须相同。输出分别记录两个版本。模板以工程、活动页、PCB、标签和实际实例关联对照。只接收原始采样形状与受限的同文件引用。两个 DOCHEAD 的文档类型、UUID 和除 `user` 外的元数据须一致。同一库、类型与 UUID 的多个模板必须字节相同。

`templates.components` 中的 UUID 与 SHA-256 用于定位模板正文。PART、PIN、脚号和脚名、PAD 的行号从各自原始模板的第 1 行起算。每个单元的 `source` 指向 P1 私有回执的活动页原文。`distinct_footprint_numbers_equal` 比较去重后的封装编号集合，PCB 焊盘实例仍逐项定位。结果保留直接来源缺项、工程准入受阻、物理映射未运行和修订未知。

### 逐单元核对来源记录

脚号并集相同也可能分错单元。有可追溯的来源记录及事先单独保存的摘要时，在两行私有输入后追加第三行来源 JSON。每行 UTF-8 至多 1 MiB，使用 LF 或 CRLF 分行。参数取第三行原始字节的 SHA-256 小写十六进制，排除行尾换行，保留行内空白。禁止从待测回执反推基准或在失败后重算摘要使结果通过。

```powershell
# 此摘要仅用于下述 RA6E2 封存样本
$sha = 'ccf66b0ae0411a7b4dc9e82a9522f49f3567b2f5ef0f1315d9fb379d6b83f41a'
node $file --input-file 'D:\private\three-lines.jsonl' --require-page-board-lines --binding-reference $sha U1 H2
if ($LASTEXITCODE) { throw '来源与观察不符或输入无效，停止核对' }
```

第三行固定为 `schema_version=1`、`kind=module-reference`、`engineering_verified=false`，另含 project_id、page_id、pcb_id、schematic_enet_sha256、pcb_enet_sha256、units 和 boards。仅纳入所选位号，分别使用原理图单元和 PCB 器件的 component 结构，不含 bindings。每项保留 primitive_id、unique_id、designator。单元另含 subpart_name 和 pins（primitive_id、number、name、no_connected），PCB 器件另含 pads（primitive_id、parent_id、number、net）。数组按各层图元 ID 对齐，字段不得增删。库关联差异另看模块输出。

拥有完整私有材料的开发者可在 D 盘仓库根加载项目环境并构建后，运行 `node adapters/jlceda/bench/replay-online-unit-pins.mjs --reference`。它调用 [来源回放](../bench/replay-source-closure.mjs) 的 `--module-reference` 分支，从冻结的来源定位与桌面观测生成第三行，仅在内存中传递。单独调用该分支会向标准输出写私有内容。它仅支持已复核的 RA6E2 输入，模拟浏览器也使用这次桌面采样。

`reference.state=matching-observations` 只表示上述字段相符。摘要不能认证提供者，仍须独立证明期望单元集、物理映射和修订。无私有输入时只查 GitHub 上的 M4.1-N2-MODULE-REFERENCE 记录。

### 同时核对清单和单元

需要把来源库与对象编号也钉住时，使用 schema_version=2 的严格基准和 --binding-reference。原理图单元的 bindings 必须含 device、symbol、footprint，PCB 器件必须含 device、footprint。每项只含 library_uuid、uuid，PCB 嵌套 Device 还保留 uuid_path=uuid.uuid。关联字段不得为空，也不能从模板、网表或第二份回执补齐。结果附 reference.bindings_checked=true、library_authority=unknown 和每个单元的库相等性、对象相等性及工程库比较。严格模式仍保持 engineering_gate=blocked。

schema_version=1 的旧 component-only 基准继续使用 --module-reference。旧基准不能隐藏库关联变化。严格基准示例摘要为 cda03135627ce72b0fdebe20df1f1f87c5ba85ac6a4477c25c5b6156c77f7f14。完整私有材料的开发者可在 D 盘仓库根运行 node adapters/jlceda/bench/replay-online-unit-pins.mjs --binding-reference 生成它。该命令只支持已复核的 RA6E2 输入，标准输出含私有字段，请留在本机。

两份基准都齐全时优先用此模式。先按上文核验单文件，再在无配置 PowerShell 7.4 以上运行。输入依次为原理图回执、PCB 回执、单元基准各一行，随后是原始清单。第三行摘要不含换行，清单摘要包含其自身全部字节。每段各限 1 MiB。示例摘要仅适用于 RA6E2 封存样本。

```powershell
$expected = 'a4b1f839d15161699fb45189b556bd2dc7ce4ab0a65726cb2833e0cefaf7222a'
$sha = 'ccf66b0ae0411a7b4dc9e82a9522f49f3567b2f5ef0f1315d9fb379d6b83f41a'
node -e "const fs=require('node:fs'),p=fs.readFileSync(process.argv[1]);process.stdout.write(p);if(p.at(-1)!==10)process.stdout.write('\n');process.stdout.write(fs.readFileSync(process.argv[2]))" 'D:\private\three-lines.jsonl' 'D:\private\source.eprj3' |
  node $file --require-page-board-lines --manifest $expected --binding-reference $sha U1 H2
if ($LASTEXITCODE) { throw '联合核对失败，保留输入并停止' }
```

同一对回执仅解析一次。结果保留逐单元报告并附加 `manifest`，同时查看 `matching-declarations` 和 `matching-observations`。如需整页统计可另取摘要。失败时不要拆成单项宣称通过。两项相符仍不证明来源独立、共同修订或物理脚焊盘映射。仅查记录时在 GitHub 搜索 `M4.1-N2-MANIFEST-REFERENCE`。

### 用同一份属性采样追踪模块引脚

需要把选中的引脚和焊盘追溯到源码时，使用同一提交的扩展和[单文件核对器](#单文件核对)。先取得[同次私有属性采样](#同次私有属性采样)和对应板的私有 PCB 回执，再准备上述模块基准和工程清单。缺少任何一项就停止本项核对。禁止将私有输入上传 GitHub 或发给外部模型。

输入顺序如下。前三项为 UTF-8 单行 JSON，以 LF 或 CRLF 分隔。清单保留原始字节。**第一行已包含原理图回执和网表，不再传第二份原理图。**

| 文件示例 | 内容 | 大小上限 |
| --- | --- | --- |
| capture.json | 私有采样窗口正文 | 4 MiB，含窗口转义 |
| pcb.json | PCB 回执与原始网表 | 1 MiB |
| reference.json | 逐单元基准，计算摘要时排除行尾换行 | 1 MiB |
| source.eprj3 | 原始工程清单，包含其自身换行及可能的 BOM | 1 MiB |

示例使用无配置 PowerShell 7.4 以上。在 D 盘准备四份原件即可，命令通过管道传递字节，无需另存拼接文件。清单和单元基准的预期摘要须从事先核实的记录获得。

```powershell
$file = 'D:\eda-online-check.mjs'
$binding = Read-Host '私有采样窗口标题末尾的摘要'
$expected = Read-Host '工程清单 SHA-256'
$sha = Read-Host '逐单元基准 SHA-256'
node -e "const read=require('node:fs').readFileSync; const files=process.argv.slice(1).map(p=>read(p)); files.forEach((b,i)=>{process.stdout.write(b);if(i<3&&b.at(-1)!==10)process.stdout.write('\n')})" 'D:\private\capture.json' 'D:\private\pcb.json' 'D:\private\reference.json' 'D:\private\source.eprj3' |
  node $file --require-page-board-lines --attribute-capture $binding --manifest $expected --binding-reference $sha U1 H2
if ($LASTEXITCODE) { throw '采样与模块联合核对失败，保留原件并停止' }
```

1. 同时检查 `manifest`、`reference` 及 `source_trace.attribute_binding_sha256`。核对 `source_trace.canonical_receipt_sha256` 与 `page_sha256` 相同，`source_trace.enet_sha256` 与 `schematic_enet_sha256` 相同。
2. 模块内每个单元的 `page_index` 从 0 开始，直接在 `source_trace.locators` 和 `source_trace.pin_trace` 查同一下标。数组中 `unit_index` 从 1 开始。按原单元引脚顺序查看 `pins`，从 `pad_indices` 查 PCB 焊盘。源码行号仅对本次 `source_sha256` 有效。
3. `source_trace` 包括整页，模块 `summary` 只计选区。分别报告符号直接来源、器件声明、冲突和未解析。封装直接属性缺失时保留缺失。两侧网表一致也不能证明模板来源、版本或物理连通。
4. 单元基准只比较 `component`。PCB 封装库关联变化会改变 `board_sha256`，此时 `reference` 仍可能匹配。另查选区每个单元的 `device` 和 `footprint`，将库不同、编号不同和未知分别列出。

有完整私有封存的开发者可以加载项目环境并编译后运行 `node adapters/jlceda/bench/replay-online-unit-pins.mjs --capture-module`。仅复查结论请在 GitHub 搜索 `M4.1-N2-CAPTURE-MODULE`。固定样本共用了桌面观察，未验证在线宿主。

## 离线复核引脚、焊盘与关联库对象

以下命令从仓库根运行，要求已按锁文件安装适配器依赖。仅在能够完整复制对话框 JSON 时，把原文保存到 D 盘私有位置。如需对照网表，另备原始 ENET v2 文本。示例路径需换为实际文件。使用 PowerShell 7 无 profile 会话。

```powershell
. .\scripts\project-env.ps1
node adapters/jlceda/node_modules/typescript/bin/tsc -p adapters/jlceda/tsconfig.json
if ($LASTEXITCODE) { throw '编译失败' }
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$receipt = Get-Content -Raw -Encoding utf8 -LiteralPath 'D:\private\pins.json'
$receipt | node adapters/jlceda/build/browser-pins-cli.js
if ($LASTEXITCODE) { throw '回执不完整或格式不符' }
$enet = [Text.UTF8Encoding]::new($false,$true).GetString([IO.File]::ReadAllBytes('D:\private\source.enet'))
'{"receipt":' + $receipt + ',"enet":' + (ConvertTo-Json -InputObject $enet -Compress) + '}' |
  node adapters/jlceda/build/browser-pins-cli.js --compare-enet
```

**原理图当前页**使用 `--require-sch-enet` 替换上例最后的参数，传入同一接口原文。扩展不保存原文。仅当退出码为 0 且 `comparison.schematic_netlist_match=true` 时，才可核对与原文的差异。宿主导出不符合已支持的 ENET v2 时停止对照。按 `comparison.logical[].indices` 回到回执 items，每个逻辑器件只统计一次网表中有而当前页未见的编号。每个单元的 `pin_indices` 按回执引脚零起始下标标明缺号、异名和非连接标记与具名网络冲突。网表缺器件时该组 comparison 为 null。网表中未在本页观测到的器件数不代表其他页面的器件数。

**PCB 严格核对**时，将最后的 `--compare-enet` 换成 `--require-pcb-enet`，并检查退出码。需要独立持有同一 PCB 接口返回的 JLCEDA 原始 UTF-8 文本。另行导出的原理图 ENET、同工程副本、换行或 BOM 变化都可能导致拒绝。没有原文时只能核对回执结构。严格命令拒绝无摘要回执。普通对照也会验证已有摘要。只有非空 ENET v2 通过解析，工程标识、文本摘要与字节数相符时，批量对照才报告 `pcb_netlist_match=true`。无摘要的普通批量对照报告 null。仍需查看缺件和网名差异。不能将摘要相等当作回执防伪或同修订证明。

PCB 回执同样使用这两条命令。按器件 UID、位号和原编号对照。`comparison.pad_indices` 给出从 0 开始的回执焊盘下标，回到 `component.pads` 查原值。先分出网表缺该号的 missing，再分出焊盘网名未报告的 unreported。其余按双方空串 both_empty、仅焊盘空串 empty_pad、仅网表空串 empty_enet、两边具名相同 same_named 或不同 different_named 分类。反向缺号看 enet_numbers_missing_in_selection。器件和封装各自核对 UUID。即便所有具名网都相同，物理脚焊盘映射仍未验证。

批量对照只解析一次 ENET。先看 `comparison.missing_in_enet` 和 `missing_in_board`，分别表示仅 PCB 接口返回、仅网表列出的器件数。`comparison.items[i].index` 是回执 items 的零起始下标。该项的 comparison 为 null 表示网表没有对应器件，否则按单件规则查 pad_indices 和 bindings。distinct_numbers 是各器件不同编号数之和。网表所有器件必须有匹配键的明确 UID 和唯一位号。两侧 UID 与位号相互矛盾时拒绝对照。双向缺件数为零只说明本次两个清单匹配。

示例中的 pins.json 可换为任一引脚或焊盘菜单的完整回执。兼容 0.7.0、0.6.0 的全部引脚、关联与 PCB 回执，以及 0.3.0 的引脚、0.4.0 的引脚与关联、0.5.0 的引脚、关联和单件 PCB 回执。第四菜单对照结果另有 `comparison.bindings`，按 Device、Symbol、Footprint 三个属性区分 `equal-uuid`、`different-uuid` 和 `unknown`。任一侧没有可比较的标识时返回 unknown。大小写敏感。网表没有证明库命名空间或修订，不能据此确认继承、批准换封装或证明物理连接。网表选中器件的引脚 name 与属性 Pin Name 同时出现但不一致时，CLI 拒绝对照。项目代理可以使用 [jlceda-check-bindings](../../../.agents/skills/jlceda-check-bindings/SKILL.md) 复核。

## 联合核对当前页与 PCB

使用同一版的两个「绑定…网表摘要」菜单，分别保存原理图和 PCB 的完整 JSON。回执含私有板名和 ID，请留在 D 盘私有目录。

每次读取当前工程时，扩展核对工程树中的父子关系和唯一性。五次采样的当前板归属必须稳定，允许枚举顺序不同。仅保留当前板名、可选板 ID、原理图 ID、PCB ID 和排序后的图页 ID 列表。宿主未给出板 ID 时保留 null。板名重复、标识重复、父级错误、无法识别的树结构或超限时返回 incomplete。0.23.0 起允许板外普通原理图、所属图页和 PCB 参与全树排重，板外文档的板归属保持空。工程树顶层最多 4096 条，全树最多 4096 个工程下属 ID。未返回 data、未找到归属或板未建 PCB 时，单侧可核对，board_link 为 null，禁止联合。

在上面的 PowerShell 7 环境中运行，先将路径改为本地私有文件。不要把 JSON 先转成对象再写回，以免吞掉重复键。

```powershell
$page = Get-Content -Raw -Encoding utf8 -LiteralPath 'D:\private\page.json'
$board = Get-Content -Raw -Encoding utf8 -LiteralPath 'D:\private\board.json'
$pair = '{"page":' + $page + ',"board":' + $board
$cli = 'adapters/jlceda/build/browser-pins-cli.js'
($pair + '}') | node $cli --compare-page-board
if ($LASTEXITCODE) { throw '回执配对被拒绝' }

# 仅在分别持有这两个接口的原始文本时执行以下部分
$utf8 = [Text.UTF8Encoding]::new($false,$true)
$sch = $utf8.GetString([IO.File]::ReadAllBytes('D:\private\schematic.enet'))
$pcb = $utf8.GetString([IO.File]::ReadAllBytes('D:\private\pcb.enet'))
($pair + ',"schematic_enet":' + (ConvertTo-Json -InputObject $sch -Compress) +
  ',"pcb_enet":' + (ConvertTo-Json -InputObject $pcb -Compress) + '}') |
  node $cli --require-page-board-enets
if ($LASTEXITCODE) { throw '四份来源联合核对被拒绝' }
```

前一条命令输入上限 2 MiB，未查原文。后一条上限 20 MiB，按各自接口核对原文、工程标识、字节数及摘要。两条都要求相同工程 ID 和带摘要的回执。双方均有修改时间时必须相同。缺时间保留 unknown。只比较观察值。0.9.0 至 0.26.0 各自的两份 board_link 必须非空且完全相同，当前页须在列表中，当前 PCB 须与记录一致。成功时 CLI 只显示 `board_link=matching-observations`，不输出板名和 ID。历史 0.8.0 双回执仍可复算旧结果，缺少这一项检查。不得混用版本或删除字段降级。这些版本的 `same_board` 和 `common_revision` 均为 unknown。

退出 1 时停止。跨清单的 UID 与位号冲突会在标准错误输出 `identity-conflict`。按 positions 中的 first 和 other 查来源。page 和 board 用原回执 items 下标。两个 enet 来源用 components 键按 JavaScript 默认字符串排序后的下标。均从 0 开始。最多列 16 对。conflict_observations 统计与该键首次出现不符的观察次数，同一器件可能重复计入。其余拒绝仅返回通用错误。

退出 0 仅表示完成候选对照。page_only 按逻辑器件列出单元下标组，board_only 列出 PCB 单侧器件下标。matched 的 board_index 对应各 units 的 page_index。device 和 footprint 分为 equal、different-library、different-uuid、unknown，先比较库再比较对象。每个 pins 元素对应原单元同下标引脚，pad_indices 保留同号所有焊盘，空数组表示缺号。extra_pad_indices 列出这一组单元未见的焊盘编号所对应的所有实例。marked_with_named_pad 为 true 时需检查非连接标记和具名焊盘，未知标记或无法判断是否具名时为 null。

严格模式再看 page_comparison、board_comparison 各自的缺项与冲突。引脚 enet_nets 先分缺号 missing-schematic、missing-pcb、missing-both，再分空值 empty-schematic、empty-pcb、empty-both，最后分具名 same-named 或 different-named。普通模式为 not-run。不能用相同编号、名称、共同工程或时间认定物理映射、设计覆盖或同一修订。

严格模式的 membership 只统计两份 ENET 中 UID 和位号都相同的器件，包含回执未观察到的同身份器件。以 UID 和脚号为端点，在此交集内重算各具名网的端点集合，按端点计数。named 区分同名同集合、同名异集合、异名同集合和异名异集合。schematic_only、pcb_only 统计单侧编号，其具名端点仍计入各自集合。empty_schematic、empty_pcb 和 empty_both 只统计两边都有编号时的空网。集合相同仅限交集，单端点网也可能相同，不能认定整网等价或改名成立。identity-conflict 拒绝时可保留该统计供排查，无配对结果。若单侧校验已失败，可能仅有通用错误。

单回执输入上限 1 MiB。对照模式只收 receipt 对象与 enet 原文字符串两个字段，外层上限 10 MiB，ENET 文本上限 4 MiB。输入只走标准输入。失败退出码 1，不回显私有值。成功输出规范化回执摘要、图元数、不同编号数及引脚标记或焊盘网名计数。对照时要求 ENET 组件键、Unique ID 和位号与回执相符。按原脚号比较，匹配、异名和找不到对侧按引脚实例计数，ENET 单侧项按编号计数。marked_with_named_net 仅标出有非连接标记同时对侧有网名的实例。source_sha256 针对传入的 UTF-8 文本，示例按原字节解码并保留 BOM。CLI 不保存原件，不认证签名、同工程或共同修订。回执被改为仍然合法的内容时，只有独立保存的摘要可供比对。

`context-candidate` 表示两次 API 样本匹配。0.23.0 已在实际在线编辑器内导入并运行身份和两侧单页摘要，在同浏览器新标签可重跑身份命令。当前样本未执行命名保存节点回读或扩展原件落盘，云项目修订仍待独立验证。桌面 M4.1 退出条件仍见原阶段规划。

API：[环境](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_environment.isclient.html) · [工程](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_project.getcurrentprojectinfo.html) · [文档](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_selectcontrol.getcurrentdocumentinfo.html) · [工程导出](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filemanager.getprojectfile.html) · [浏览器保存](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filesystem.savefile.html)

引脚接口见[单选读取](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_selectcontrol.getallselectedprimitives.html)、[实例引脚](https://prodocs.lceda.cn/cn/api/reference/pro-api.isch_primitivecomponent.getallpins.html)和[可变属性](https://prodocs.lceda.cn/cn/api/reference/pro-api.isch_primitivecomponentpin.html)。
