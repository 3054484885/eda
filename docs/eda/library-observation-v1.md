# 专业版目标器件库观测与模块输入 v1

2026-12-12，LIBRARY-OBSERVATION，M4 进行中。接入目标是用嘉立创专业版实际库库存替换调用方占位的符号引脚和几何。当前交付固定只读 SDK 模板、观测校验和模块输入匹配；尚无真实宿主库查询、目标绘图或保存重开证据。

## 本机官方合同依据

安装的原生 CLI 自报 `4.1.117.3627a1cf`，其 `doc api` 返回本次接口依据；Web 编辑器另有版本，不混用。原始输出与13份文档哈希保留在私有 `.runtime/native-library-probe-20261212/receipt.json`，SHA256 `48d854dc4e13cd74d501cdcfe3cc9517caef9d05b32e54e25cc5284ec066b8a6`。取得文档不等于执行过宿主查询。

- `LIB_Device.get(deviceUuid, libraryUuid)` 返回器件自身身份、`subPartNames` 与独立的 `association.symbol/footprint` 库引用。不能假定三者共用库 UUID，也不回退使用废弃的扁平引用。
- `LIB_Symbol.getGeometry(symbolUuid, libraryUuid, subPartName?)` 返回连接点、包围盒及文字锚点。多部件省略部件名会选第一项，所以请求必须完整列出部件，逐个显式读取。单部件按文档使用空部件清单。
- `LIB_Footprint.getGeometry(footprintUuid, libraryUuid)` 返回封装焊盘、层和几何。
- 两类 `getDocumentSource` 返回3.0原始设计文本，可能包含未保存内容，保留原文不执行、不重写，也不视为已持久化修订。
- 符号坐标单位 **10 mil**，封装坐标单位 **mil**。输出分开标注，未做隐式缩放、实例旋转或坐标计算。
- 查无结果/不可用返回 `undefined`；缺失接口和抛出的错误分别保留 `unsupported`、`error`。没有将这些状态转为空库存或 NC。

## 应用入口

源码为 `adapters/jlceda/src/library-observation.ts`，随现有适配器构建为宿主兼容 JavaScript。应用代码调用顺序：

```typescript
const request = {deviceUuid, libraryUuid, subParts: []};
// 在已确认版本和会话的官方宿主执行固定 LIBRARY_SOURCE，__CLI__.args 为 request。
// readLibraryHost(request) 是同一模板的函数形式，不消费来源文档中的脚本。
const inventory = validateLibraryObservation(capturedValue, request);
const inputs = prepareModuleLibraryInputs(moduleCandidate, [inventory]);
```

`LIBRARY_SOURCE` 为代码包内固定函数序列化结果，继承已有只读适配器的原生 `invoke` 执行方式。本包不新增启动器、不自动打开宿主、不修改浏览器权限或全局目录配置。尚未把本入口接入自动绘图命令；无现场连接时不能报告真实库查询成功。

一次采样依次取得器件、各部件几何、符号原文、关联封装几何及原文；完整执行两遍，校验规范JSON一致。显式请求在首次异步调用前复制；器件/部件不符会在读取依赖之前拒绝。缺失器件不触发派生库查询。双读相同不证明原子快照，也不能排除两次间变化后回到原值。

校验器检查身份、部件覆盖、包围盒、完整引脚列表、文字锚点、焊盘及存在时的钻孔、槽和可选包围盒字段。引脚/焊盘 ID 在各自作用域唯一，重复脚号/焊盘号保留来源。数据不构成物理脚映射或精确铜形状验证；空库存保留阻塞。

`prepareModuleLibraryInputs` 只消费进程内模块编译候选与校验观测。按目标器件/库身份匹配，重新校验原始采样，不相信可变的派生引脚数组；完整脚号和脚名一致、无空脚号或重复脚号时提供候选引脚坐标。无观测、身份或库存不同则不提供坐标。当前 connectivity 没有部件选择字段，多部件库存虽完整采集，仍拒绝生成部件放置输入，后续必须扩展明确部件绑定。

输出 `inventory-matched-candidate` 只表示库存相等，保留来源未认证、修订/保存未验证、pin-pad未验证及电气适用性未验证阻塞。旧模块候选的阻塞没有删除，输出始终不授权宿主写入。库名称、器件属性或相同编号都不能证明数据手册型号/封装、电气方向正确或允许替代。

## 从网表生成查询条件

`planLibraryLookup` 读取规范化 ENET，保留源摘要与每个器件的 JSON 指针。仅接受 LCSC、合法 C 号和非空型号。同号不同型号隔离，不根据描述猜测。字段合规只允许发起查询，不能证明字段是真实型号。

`LOOKUP_SOURCE` 是可单独执行的宿主查询模板，按一个 C 号调用 `getByLcscIds`，允许多匹配，再用 `get` 逐项检查库、器件、供应商编号和区分大小写的型号。重复、缺失身份或超过 32 条时拒绝；零匹配和多匹配不进入几何读取。`observeExactLibrary` 是进程内组合入口，唯一候选再次读取并核对身份，仍需验证脚名、脚号和焊盘映射。尚未实测宿主传输。

## 网表实例与符号逐脚核对

`matchEnetLibrary(source, selection, api)` 接受 ENET 文本和明确的 ENET 实例 ID 列表。选择须非空、无重复、全部存在且不超过 2048 项。查询在同一批内按有效 C 号串行去重；每个实例独立比较，不沿用其他实例的引脚结论。SDK 异常中止本批，不返回部分成功。

`compareEnetPins` 按文字脚号关联，不按数组位置配对；数量、唯一性和大小写敏感的脚名必须一致。空脚名、缺脚、额外脚、重复编号或重复目标 pinId 均不产生映射。多部件器件在上层拦截。返回的 JSON 指针指向 ENET 引脚，不能当作源原理图图元 ID。空网保留 unknown，不能自动生成 NC。匹配结果仅用于候选评审，仍携带来源、修订及引脚到焊盘的未验证项。

## 编译选定模块

`compileLibraryModule(project, page, endpoints, bytes, placements, context, api, profile)` 接收工程观测、页 ID、端点内核结果、原始 ENET Buffer、实例安排、目标文档上下文及只读 SDK。`placements` 每项仅含 `sourceComponentId`、目标 `id` 和 `ref`。网表解析和查询共用显式格式，默认 `strict-v1`，仅明确指定 `observed-v2` 才允许缺失引脚属性。

返回 `links` 将源实例引脚、带摘要的网表指针、目标实例及库符号脚关联；`candidate` 是连接候选，`inputs` 是重新核对的几何输入。源身份、网名、引脚、库匹配或目标几何不满足要求时整组拒绝。存在空网的选择仍需走人工提供意图证据的路径。本入口不推断功能、不写宿主。

## 源 PCB 焊盘与目标封装

`compileLibraryModule` 额外返回逐实例 `padChecks`。`sourcePadEvidence` 比较原理图、ENET、PCB 封装局部焊盘及 PAD_NET 声明。只保留完整、唯一、非空且网名精确一致的整件候选；`discrepancies` 保留网表指针和 PCB 声明位置。单件失败时 `rows` 为空，原理图候选仍可供审阅。

`compareModulePads` 再检查目标引脚、焊盘总数及文字编号、引脚名称。重复焊盘和多部件在本版本不自动映射。仅消费本进程已核对的库观测。编号一致不证明原生换脚、封装尺寸、铜连接或电气等价；不能据此写 PCB。

## 验证与下一步

本次以合成SDK返回执行固定函数和VM序列化模板，覆盖独立库引用、完整部件、错误/缺测、身份/修订冲突、全脚匹配、派生篡改、未知封装、文字与钻孔反例。没有真实模型、真实库返回或工程写入验收。完整回归结果见本包阶段反馈。

DocEDA启发来源与电路候选分层；本包的SDK合同、重复读取和身份守卫是工程实现，不是论文证明的算法。后续继续真实会话读取、目标库与源物理脚核对、图面生成、保存重开逐脚回读，再推进PCB迁移、四层电源及保锁改版验收。上述全局退出条件保持未关闭。

### 网络声明核对

工程目录和工程包的 `--analysis netlist` 返回 `net_partition`。按选定板分别列出 ENET 和 PCB 的具名网络，端点以实例唯一 ID 和原样脚号配对。空网单独计数。无身份、重复焊盘或缺少对侧证据的成员保留为未解析；`incomplete` 不得当作一致。`multiple-peer-nets` 表示对应多网，`partial-overlap` 表示仅覆盖对侧部分成员。只有双方声明成员完整且集合相同才区分 `equal-members` 与 `rename-candidate`。结果仅解释已观察声明，不修改焊盘检查，不证明修订一致、铜连接或换脚合法性。
