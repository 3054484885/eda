# PCB 源焊盘中心坐标候选 v1

承接 [PCB 源模块选择](source-pcb-module-selection-v1.md)，把实例位置和封装局部焊盘中心交给 C++20 内核，检查它们与同网 LINE 端点的几何关系。此接口为后续模块边界和布局迁移提供位置候选，不生成复制/布线计划。

## 调用链

`preparePcbCenters(project, pcbUuid, componentIds, profile)` → C++ `eda_pcb_transform_cli` → `validatePcbCenterResult`。TypeScript 提取字段和检查结果，计算由 [C++ 内核](../../core/pcb-transform/README.md)负责。既有 JSON 基座、原子与来源记录不被改写。

profile 是恰好三个字段的 JSON：

```json
{"schema_version":1,"convention":"top-origin-plus-ccw-local","evidence":"说明坐标假设的实际来源；不等于认证"}
```

适配器目前要求显式零封装原点、顶层实例/顶层焊盘、直角旋转，采用“局部坐标逆时针旋转后加实例原点”的候选约定。非顶层、非直角、未知实例字段、引脚交换、未解释焊盘覆盖和不明确的封装原点保持 unsupported。缺失/冲突网络与焊盘身份继续沿用原模块的未决状态。

坐标转换为 `0.0001 mil` 整数时须精确可表示，不能四舍五入；例如 `1.00001` 或 `0.30000000000000004` 被拒绝。容差固定为 `0.0002 mil` 欧氏距离，区分精确与附近端点。它只用于中心/端点比较，不能当铜皮间距、焊盘接触、断路或电气容差。图形形状、孔、焊盘偏移和实体接触没有在本包变换。

CLI 从适配器目录运行：

```powershell
. ../../scripts/project-env.ps1
npm.cmd run build
node build/source-pcb-centers-cli.js --input D:/inputs/source.epru --pcb PCB_UUID --components '["PCB_COMPONENT_ID"]' --profile D:/inputs/convention.json --kernel D:/tools/eda_pcb_transform_cli.exe --output D:/outputs/fresh-centers.json
```

输入/profile/内核前后核对字节；保留内核、profile、请求及响应哈希。D 盘输出须为新文件，不覆盖原数据、内核目录或既有报告。CLI 没有宿主调用、自动模型推理或重试，结果无写入授权。

## 真实开发对照

固定源包 SHA256 `61040cd73c1a71fa995a3484d93a552f55ca6c09c73cd48fa03bdc2e52b407ab`，选择 U5/e58 与 C1/e0，共 10 个焊盘，394 个同网 LINE 端点。实际 CLI→C++ 结果：8 个焊盘有精确端点匹配，其中一个有两条线路端点；1 个焊盘只有附近匹配（两轴各差 `0.0001 mil`）；1 个没有中心/端点匹配。无匹配不证明断路，它可能通过覆铜或焊盘其他位置连接。

私有材料 `.runtime/pcb-centers-real-20261212/centers.json` 和 `receipt.json`。报告 SHA256 `c13a426f67b2c0f552229a83e8dd560dd6e1be84ed0ba98a26cf7b2aa3625013`；内核 SHA256 `179bee168cf6cc4242f1ca8bd41d956c978c6dfdc294bfe00f1343d7f84db3ae`。它们证明当前源样本下该假设有支持，尚无宿主新鲜读数、独立物理标注或全格式验证。

## 验证与研究关系

C++ 实际二进制由 Python 独立整数基准覆盖旋转/显式镜像，含 480 项种子坐标比较；TS 测试覆盖精度拒绝、未知变换、源数据保留、实际内核和输出篡改拒绝。结果校验器核对身份、完整匹配清单、距离与网络类别，不独立重算旋转，所以不能用它为内核语义自证。

DocEDA 对表示/来源分离提供动机；这里的坐标合同和整数实现是工程选择，不是论文验证的 PCB 求解算法。研究目标和整条“许愿式”生成、仿真、修改链保持不变。后续需真实宿主测量验证坐标，扩展形状/底层/实例覆盖，再做模块边界与目标迁移；本包不能关闭这些退出条件。

### 顶层模块相对布局候选

在原有 `source-pcb-centers-cli.js` 参数后追加 `--placement <D盘目标JSON绝对路径>`。例如：

```json
{"anchor":"e58","origin":[12000000,11000000],"turn":90,"bounds":[0,0,24000000,22000000]}
```

`anchor` 为选中 PCB 实例的图元 ID；`origin` 为该实例的新位置；`turn` 为相对原布局逆时针增量角，支持 0、90、180、270。`bounds` 按 xmin、ymin、xmax、ymax 排列，含边界。全部位置单位为 0.0001 mil 整数。C++ 内核先旋转各实例相对锚点的偏移，再用各自新角度变换封装局部焊盘中心。

查看输出 `placement.placements` 和 `placement.pads`。源网络名只作追溯。未解析模块、锁状态缺失或锁定、显式非零 groupId、非空 partitionId、越界及中心重合等情况拒绝生成。矩形仅约束中心和原点，不证明焊盘轮廓、器件外形或走线落在板内，也未检查目标板障碍物。候选不修改专业版工程。

### 选中焊盘的铜面间距

在目标 JSON 中增加 `"gap":60000` 开启 6 mil 试验。省略该字段保持原有中心检查；显式 0 仍报告铜面接触。单位为 0.0001 mil，最大值 100000000。按专业版 TPcbPad 的 `defaultPad`、`padAngle` 和目标实例角计算，无孔时不使用孔偏移及孔相对角。支持普通顶层无孔直角矩形、长圆和圆；拒绝非正交角、特殊层焊盘、圆角矩形、非圆椭圆及未知形状。

`placement.clearance` 返回形状、二倍坐标外接框、越界 ID 和冲突对。`contact` 包括相切，`below-gap` 表示正间距小于阈值。`within-footprint` 不能通过移动整个器件解决；`between-instances` 需检查器件相对位置。边界检查不额外施加板边间距。统一阈值覆盖所有选中焊盘，包括同网，未加载真实板规或目标板其他铜面。状态仅用于筛查，不能替代专业版 DRC。
### 目标板已有焊盘

目标 `--placement` 必须指定 `gap`。`--obstacles move` 在同一 PCB 排除选中实例；`--obstacles copy --target-input <目标源文件绝对路径> --target-pcb <UUID>` 保留目标全部实例，即使源、目标 ID 相同。锁定件仍占位。固定焊盘仅按几何处理，无网络声明也能参与，不推断电气连接。

`obstacles` 中 `inventory` 是固定器件，`fixed` 是参与计算的焊盘，`missing` 列出焊盘缺口。`conflicts` 仅含模块与固定焊盘间的冲突。走线命中见 `traces.hits`。不能据此自动批准写板。

### 目录工程与多层孔的顶层投影（PCB-PTH）

`--input` 与复制模式的 `--target-input` 均可指向 `.epru` 或 `.eprj3`。目录模式读取清单与同目录完整文件树，输出必须在工程外；写报告前逐文件复查。目标 `folder_inventory` 保存相对路径、长度与哈希。此观察不代替不可变工程快照。

固定障碍扩展到顶面实例的 12 层号金属化圆孔和槽孔。`through_holes` 保存原孔尺寸（mil）、相对角、来源和偏移（0.0001 mil）。仅接受正交、单一默认盘形；将孔的中心线段与半径放入外盘，按两个方向偏移绝对值之和保守预留余量。筛查时填实孔并按该余量向外扩张，`basis=filled-through-envelope` 可能多报，不能证明铜接触。非金属孔、特殊层盘、孔越界等列入缺口。没有推断底层镜像、内层铜或电气连通。

固定顶层圆孔宽高均为零按无孔读取。允许锁定封装内图元及明确未换脚的空分类；移动源仍采用原限制。对照 EasyEDA 格式技能 TPcbComponent、TPcbPad、THoleDef。实验边界是人为给定的矩形，不是目标工程板框。

### 目标板顶层直线（PCB-TRACES）

`traces.sources` 与 `lines` 按下标对应，保存活动顶层 LINE 的来源行、ID、网名、锁定状态与几何。其他已识别层列入 `excluded`，层号不明、缺线宽、过短或不支持的几何列入 `missing`。v3 内核按圆头直线模型计算到正交矩形、圆和长圆焊盘的距离；相切算接触，正间距恰等于阈值时不报警。上限为 8192 条线、8388608 对比较和 65536 对命中，超限拒绝。

固定焊盘冲突或移动时异名走线命中优先返回 `conflicts`；其次是有缺口的 `incomplete`，再是同名、未知或复制未映射命中的 `trace-review`，其余为 `no-observed-conflicts`。同时查看 `coverage`。复制即使同名也标为 `unmapped-copy`。原有走线保持原位，不迁移，不验证连通、断线或 DRC。

### 固定普通通孔（PCB-VIAS）

`obstacles.vias.sources` 通过 `shape_id` 关联 `shapes`，记录原行、ID、网名、锁定、规则、类型及孔径。中心、外径和孔径单位均为 0.0001 mil。仅接受活动 NORMAL、空规则、无层覆盖及分区等特殊情况的普通通孔；按填实外径保守投影，孔内也算占位。此处没有解算层叠规则。

`vias.hits` 记录模块焊盘和目标过孔的接触或间距不足。即使网名相同也返回 `conflicts`，不默认允许盘中孔。`vias.missing` 保留跨度不明或几何无效的记录，触发部分覆盖；无其他冲突时为 `incomplete`。所有形状共享 v2 内核的 4096 个形状和 65536 对命中上限。未检查过孔与走线之间的间距。

### 工程板框与覆铜候选（PCB-REGIONS）

`obstacles.outline` 独立于用户提供的 `placement.target.bounds`。仅支持唯一启用的 11 号 OUTLINE 层、单个无旋转无圆角的 BOARD_OUTLINE 矩形 POLY。按左上角和宽高转换至 `[x,y-h,x+w,y]`，C++ 内核比较焊盘外缘与板框中心线。`outside` 非空为冲突，空数组表示未越界，null 表示不能判断。贴边不算越界；没有检查板边工艺间距、封装实体、异形边界或开槽。

`pours.definitions` 按活动 POURED 的二元键关联 POUR，`present` 仅表示存在唯一非空数组，不保证填充几何有效或新鲜。空、缺失、歧义和非数组分别报告；孤立结果列入 `issues`。单环闭合 L 顶层定义按外包矩形筛查，奇数跨度向外补一刻度。`boxes` 和 `candidates` 仅提示轮廓附近需复核的焊盘，不能作为实际铜接触判据。无包围盒不表示无铜。

工程板框无法解析、存在未核对的顶层覆铜或结果缺口时，`coverage=partial`。已有冲突优先，否则 `state=incomplete`。旧的范围标签仅描述固定障碍类别，须同时读取 `outline` 和 `pours`。

### 模块走线迁移候选（PCB-ROUTES）

`planRoutes(preparation, placement, centerResult, run)` 只为审核生成候选，不修改专业版工程。当前支持范围是顶层未锁定 `LINE`，且一个网络恰有两个已选模块端点、无外部焊盘、无分支/开路/环路，端点和局部焊盘身份均能精确匹配。坐标复用已验证的锚点、原点和直角旋转合同；线宽与目标坐标保留在整数 tick 中。

共享网络存在未选器件焊盘时返回 `external-pads`，不能把整网当作模块内部路线复制。锁定线、底层线、过孔、泪滴、覆铜、分区、未知宽度和不完整拓扑分别进入拒绝或 `regenerate`，不把缺失当作可迁移。

目标工程的网络名不从源工程名自动推断。`--net-map <json> --target-input <目标工程> --target-pcb <UUID>` 使用版本化 JSON：根对象只含 `schema_version` 与 `mappings`，每行含唯一的 `source`、唯一的 `target` 和可追溯的 `basis`。目标身份只从所选目标 PCB 文档中活动且身份可精确解析的 `NET` 原子读取，并记录目标文件路径、SHA-256、行号和原子 ID。`META`、`PAD_NET` 及 `LINE/POUR/VIA` 等对象的同名字符串不会建立目标网存在证据。缺少目标声明、多条同名声明、源路线映射缺失或额外映射时均为 `state=incomplete`；只有唯一活动 `NET` 声明和完整源映射覆盖时才是 `candidate`。若本轮没有任何可迁移路线，即使映射表为空也返回 `reason=no-route-candidates`。报告中的 `target_net_evidence` 与 `execution.mapping_path/mapping_sha256` 固定目标和映射来源。`candidate` 仅表示目标网络声明存在及映射结构完整，不表示焊盘成员、铜连通、走线可迁移、宿主写入、保存重开、DRC 或电气验证。没有映射文件时输出 `state=not-provided`；即使未提供映射，也可独立运行无目标网络判断的几何分析。

只读对照本地受控的 JLCEDA Pro 4.1.117 SHTC3 双层工程：完整 `.eprj3` 文件夹中的 PCB 文档含 4 个活动 `NET`（GND/VDD/SCL/SDA）和 1 个已删除的空网名 `NET` 记录。当前提取器返回 4 个活动声明并保留各行号、原子 ID 和 PCB 文件 SHA-256，删除记录不作为目标网络。此对照确认该样本/版本的源格式兼容；不能外推到 4.1.128、用户待选四层电源工程或任意版本。逐脚网络/DRC历史结果见本地 `docs/research/shtc3-refmodule-v4117.md`，本次只验证源格式解析，没有重新执行宿主或 DRC。

输出仍显式标记 `target_net_mapping=not-assigned`、`clearance=not-checked`、`connectivity=not-verified`、`host_write=not-run`。

真实样板的三器件选择中，15 个网络均因存在外部焊盘而拒绝迁移；这验证了边界拒绝逻辑，也说明共享电源网不能直接作为独立模块路线。合成两端闭链通过 Node 测试。该候选仍需目标工程网络映射、宿主写入、保存重开、连通性和专业版 DRC 证据，不能宣称自动布线完成。
