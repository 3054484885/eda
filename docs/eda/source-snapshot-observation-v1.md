# 专业版源记录与局部关联观察 v1

日期：2026-12-12。实现为 TypeScript，编译到 JavaScript。此入口推进开源工程模块理解；没有替换宿主网表或建立第二套存储。

`source-snapshot.ts` 读取单个 `.esch2` / `.epcb2` 类源文件，返回版本化 JSON。所有文档段及原子保留外壳、载荷、物理行号，源字节绑定 SHA-256。嵌入 SYMBOL、FOOTPRINT、DEVICE 与实际 SCH_PAGE、PCB 分开，不能把库内图元当成图页实例。JSON 报告可能包含私人属性，默认只存本地，不自动公开。

## 支持边界

单文件 1..16 MiB，最多 100000 行记录；UTF-8 严格解码，支持文件 BOM、LF/CRLF、最后一行 EOF 无终止符。中间行要求终止 `|`。JSON 拒绝重复键、非有限数、无法精确表示的整数。普通图元必须有 ID 和非负安全整数 ticket；DOCHEAD 身份必须明确。

只接受每个文档 UUID 一次、段内每个 ID 一次的观察子集。JSON 数组 ID 规范化后也拒绝重复，这比某些版本的原始字符串键更保守。重复类型不参与去重；同 ID 不同 type 同样拒绝。拒绝 EDIT_HEAD、DELETE_DOC、X_NET_GROUP/XNET_GROUP，以及外壳未支持键，包括值为 false 的 pend/revoke。没有实现协同日志胜负、撤销和复活，不把拒绝误报成空工程。

空载荷保留为 `deleted=true,data=null`，并计入 tombstone 数量；JSON `null`、字符串空值或数组不能冒充删除载荷。非删除原子进入局部视图，不代表整个文件或工程的宿主有效当前态。原始字节必须另由既有完整项目快照保存；本报告不是源文件的字节替代物。

## 当前消费者

- 图页和 PCB 逐实例列 COMPONENT；ATTR 通过 parentId 关联，重复属性全部保留，缺失、null、空串不合并。图框也是 COMPONENT，尚未自动识别采购器件。
- 实例 Symbol / Footprint / Device 属性作为源声明关联同文件相应库段 UUID。匹配为空表示没有本地匹配，不能推出库不存在。DEVICE 默认属性与实例覆盖分别保留，不猜 null 的继承语义。
- WIRE 关联 LINE.lineGroup 和属性，保留命名导线。没有几何吸附、引脚变换、跨页或隐式网络求解。
- PCB 的 PAD_NET ID 必须为 `["PAD_NET",componentId,padNumber,localPadId]` 数组串，保持 `01`、暴露焊盘等身份。检查源实例存在和 padNet 字符串，保留空净名；不据此确认模板焊盘存在、连续导通或 pin-pad 正确。
- 全部库原子可继续用于符号引脚、封装焊盘的后续提取；本版未自动连接原理图实例引脚与 PCB 焊盘，也未处理 PCB 实例封装图元覆盖后的实际几何。

结果始终为 `observed-supported-subset`、`host_verification=not-run`、`electrical_verification=not-run`、`connectivity=not-inferred`。未接正式设计事实索引或组件生成消费者。

## 本机使用

在无 profile PowerShell 中从当前 Git 检出目录运行：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/source-snapshot-cli.js --input "D:/your-project/sch/Schematic1/P1.esch2" --output "D:/your-reports/new-source-observation.json"
```

输出父目录须存在；源目录及其子目录禁止放输出；文件独占创建，不覆盖已有报告。输入、输出、当前目录、TEMP/TMP 的解析路径必须在 D 盘。源文件通过已打开文件句柄有界读取并核对读前后 stat；拒绝直接输入符号链接。这些检查不是文件系统沙箱或抵抗本机并发恶意路径替换的保证；报告哈希绑定读到的字节，不认证作者或宿主状态。CLI 不启动 EDA、不运行外部校验器，不下载依赖。

## 实际观察与后续验收

本地历史 SHTC3 夹具实际读取：原理图 205088 字节，13 个文档段、541 条记录、5 条空载荷；PCB 132313 字节，10 个段、535 条记录、3 条空载荷。图页 5 个 COMPONENT 中包含图框，PCB 4 个 COMPONENT、11 条 PAD_NET。它是历史传感器夹具，不是用户待选的四层电源验收案例；未改写原件。

报告保留在当前检出 `.runtime/source-snapshot-20261212/`；原工程和报告不进入公开 Git。合成测试覆盖库/实例区分、属性未知、前导零、复合键、空载荷、重复历史、控制记录、JSON 歧义和实际 CLI 的不覆盖/D 盘边界。

后续须做 manifest/profile 与全工程文件 UUID 绑定、模板引脚/焊盘和实例覆盖的完整映射，再与嘉立创宿主回读网表、保存重开及电气规则对账，才能进入可复用模块消费者。现有宿主仍将 userData/Crashpad 放在 C 盘，尚未解决本项目 D 盘隔离启动；因此本轮只读离线源。

此工作属于架构 M2 原工程理解的输入组件，并为 M4 模块复用准备。保留来源与拓扑声明是工程设计决定；没有复现 DocEDA 图像抽取或证明论文效果。论文方法的后续实测仍按研究验证矩阵执行。
