# 嘉立创专业版原生只读适配器 EDA-R1

EDA-R126 现场修正：原理图采集中的 `getNetlist('JLCEDA')` 在修改后重开的合成工程上触发了画布重新编号，因此“采集/读取”不能保证宿主不写工程。请只对完整隔离副本运行原理图采集。当前模板在每次导出后重新取器件与引脚，发现身份或其他已采集字段变化就失败且不重试；它不阻止、回滚重新编号，也不证明位号锁、网表语义或电气正确性。历史阶段的只读说法保留历史范围，以 [R126 实验](../../docs/eda/netlist-reannotation-r126.md) 为当前限制。

EDA-R87新增[普通字段静态预测](../../docs/eda/native-scalar-attributes-v1.md)：既有native-library-binding CLI显式启用四字段、三层来源预测；运行上下文/缓存前提未建立，不授权BOM/PCB或生成。

EDA-R74新增[基座来源生成入口](../../docs/eda/evidence-schematic-consumption-v1.md)：TS编排消费不可变当前native/ENET引用，Python持既有锁至产物归档并支持完整回执重放。只有合成原理图链验证；同源身份、folder严格冲突、真实宿主及四层电源仍未验收。

EDA-R73新增[原生原理图库存与来源绑定](../../docs/eda/native-schematic-inventory-v1.md)：`build/native-schematic-cli.js`读取受限宿主保存格式，保留原始记录、空载荷删除、属性缺失/null、实例和所选PART引脚；可选双来源包装接入现有ENET生成/装配入口。原生网络及跨源同工程关系未验证，活跃记录消费、真实宿主和四层电源闭环仍未完成。

EDA-R72新增 [ENET 来源约束模板](../../docs/eda/schematic-enet-source-v1.md)：原导出完整引脚/网络和明确属性绑定核对后接既有生成 CLI，支持单独模板及模块装配。来源认证、活跃记录接线、自动模块识别、真实宿主与四层电源仍未验收。

EDA-R63新增[社区工程公开读取](../../docs/eda/community-public-read-v1.md)：`build/community-read-cli.js`通过固定官方GET读取项目与票据，逐步核对身份/版本/文档归属，HTTP200应用401明确失败并保留响应。实际公开工程运行停在登录要求；没有取得原生源码、调用宿主或验证完整工程。

EDA-R56新增[原理图工程文件夹候选](../../docs/eda/schematic-project-v1.md)。仅三文件子集；固定技能严格失败保留，尚无宿主验收。

EDA-R55新增[显式JSON到原生原理图源码](../../docs/eda/schematic-source-v1.md)。输出为局部候选，须严格预检与宿主回读；不是完整EPRJ3工程。

EDA-R40 新增[原生库资产只读采集](../../docs/eda/library-capture-v1.md)：`build/library-cli.js`保留跨库关联、多子部件与逐调用状态，成功路径仅模拟；真实宿主当前断连，未取得现场库资产。

开发语言为 TypeScript，构建后由 Node 运行 JavaScript。本包封装本机官方 `lceda-pro` CLI；与第三方 `easyeda` daemon/Connector 是独立接口，不混用版本和健康状态。接口依据来自本机 4.1.117.3627a1cf 的 `--help` / `doc api` 原始返回，不能据此推断其他版本兼容。

## 安装、测试与探测

从仓库根目录使用无 profile PowerShell；所有可控输出保持 D 盘：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix adapters/jlceda test
New-Item -ItemType Directory -Force .runtime/my-eda-probe | Out-Null
node adapters/jlceda/build/cli.js --cli "D:/Program Files/lceda-pro/lceda-pro.exe" --output "D:/gptwork/eda-core/eda/.runtime/my-eda-probe/report.json"
./.venv/Scripts/python.exe -O scripts/verify_jlceda_probe.py --report .runtime/my-eda-probe/report.json
```

示例输出路径需按实际检出调整，文件必须不存在。Node 需要 >=22；本地验证 Node24.18.0，锁定开发依赖 TypeScript5.9.3/@types/node24.10.1。没有生产 npm 依赖，不使用全局 tsc，不执行依赖安装脚本；依赖及编译产物均在 D 盘检出内。`npm test` 自行构建并运行 Node 原生测试。

可选 `--timeout-ms` 为100–30000整数，每个命令独立预算，默认15000。共八个固定查询，串行执行：版本帮助、doctor、session list、三类文档树接口文档、落盘屏障与画布一致性屏障文档搜索。`--help` 可离线查看用法。不接受 `--code`、任意命令、来源中的脚本或模型生成代码。

## JSON 合同与失败行为

输出采用 [v1 Schema](../../knowledge/schemas/jlceda-native-read-probe-v1.schema.json)，含运行时间、安装二进制前后哈希、实际 Node 版本、预算、每次命令/退出码/传输状态/捕获文本/解析值/验证错误。stdout/stderr 的 SHA-256 绑定的是 **UTF-8 解码后捕获文本**，不是原始进程字节流的保真承诺。输出上限4 MiB，超限保留已捕获前缀并标失败。

顶层 `summary.state=completed` 只代表八项探测全部取得符合已知合同的返回。`connection=unavailable`、`session_inventory=unavailable` 可以与探测完成同时出现；空会话不能解释为用户工程为空。`ready` 仅表示 doctor 声明 connected=true 且 versionMatch=true，不能推导工程或写入可用。版本匹配缺测为 unknown，不完整返回为 error。

接口文档 `listed/not-listed` 与 `runtime=not-run` 分开。没有查询到接口只说明本安装文档未列出，不证明所有宿主绝不支持它。工程内容恒为 unknown，工程读取、保存重载和电气验证恒为 not-run。

非零退出、错误/缺值 envelope、非布尔 ok、非有限数、超安全整数、重复JSON键、错误类名/查询名、搜索数量矛盾都不能成为成功观测。原始捕获文本保留，不用空结果补齐。进程超时/超限/启动失败后停止后续命令，不重试；只终止CLI子进程，不承诺宿主任务被取消。二进制前后哈希变化则整次不完整，此比较不保证查询之间没有瞬时替换。

CLI 只允许 D 盘绝对路径，检查二进制和输出父目录的实际路径，拒绝指向 C 盘的符号链接/联接；独占创建输出，已有文件/链接在探测前拒绝。默认信任本机文件系统没有恶意并发替换路径，不宣称具备原子路径防攻击能力。非常规I/O故障可能留下已保留的空输出；stderr给出失败，空文件不能被当成报告。没有自动打开、启动、升级或修改EDA工程，也不改变宿主全局配置。

[独立 Python 校验器](../../scripts/verify_jlceda_probe.py) 重新检查 Schema、捕获文本哈希、固定命令/顺序、响应与摘要一致性；显式异常检查在 `python -O` 下继续生效。校验器不重新连接宿主，也不认证报告发布者或证明电气正确。

## 与 JSON 基座的关系

此JSON是**诊断运行输出**，不是另一套权威对象库。需归档时使用现有 `scripts/kb.py ingest` / `scripts/evidence_base.py` 入口，保留运行来源，不手写 records。运行报告默认保存在 `.runtime` 并排除公开Git，可能包含工程路径/身份和原始文档。

R1自身不含 `.eprj3` 生成器、工程/模块读取、pin-net/pin-pad、布局、写入、保存重载、DRC、仿真或制造输出。下述R2扩展接收明确会话/工程身份，固定模板读取工程树；当前首个用户选定四层电源工程仍未到位，不能以历史双层夹具代替验收。

后续EDA-R2已新增 [工程树只读观测](../../docs/eda/project-tree-observation-v1.md)：`build/tree-cli.js`接受明确会话、工程UUID和精确版本，固定模板两次读取工程树并检查父子身份。成功范围目前由模拟宿主验证；真实未连接时预检拒绝、不发invoke。R1自身仍保持仅诊断的范围，不能因R2新增模板推导现场工程/引脚/保存/DRC通过。

EDA-R3新增 [当前PCB叠层观测](../../docs/eda/stackup-observation-v1.md)：`build/stackup-cli.js`增加明确PCB UUID，使用R2新鲜预检和四项本机方法文档，再进行有身份围栏的两次固定只读采样。核对启用/隐藏/停用铜层与物理叠层，材料与电气验证仍未执行；成功路径仅模拟。JSON报告由Python独立校验，复用现有不可变基座归档/恢复，不自动操作用户工程或全局配置。

EDA-R4新增 [当前原理图器件与引脚观测](../../docs/eda/schematic-observation-v1.md)：`build/schematic-cli.js`要求明确图页UUID，经R2预检和18项方法文档后采集当前页普通器件、固定getter属性、关联符号引脚与网表原文；两次采样及首尾身份/就绪围栏。预期/未观测图页明确输出，未知NC保持null，原始网表captured-unparsed不等于网络解析。成功仅模拟、真实仅断连拒绝；物理焊盘、完整网络和工程生成仍未验收。

EDA-R5新增 [明确格式的网表规范化](../../docs/eda/enet-normalization-v1.md)：build/enet-cli.js离线读取官方.enet 2.0.0对象映射格式，保留原文/身份/来源指针，独立Python重建核对并归档恢复。API数组描述不自动兼容；本包未执行宿主读取或工程写入，网络成员关系不等于物理连通。

EDA-R6 的 [模块候选证据入口](../../docs/knowledge/enet-module-candidate-v1.md) 消费 R5 规范化 JSON，不新增宿主调用。候选保持 unreviewed，支持完整导出边界及精确查询和恢复；不构成自动功能识别、物理连接或工程验收。

EDA-R14 新增 [严格源码预检](../../docs/eda/source-preflight-adapter.md)：`build/source-preflight-cli.js` 对显式单文件调用安装内或固定修订的官方 Skill 校验器，使用固定严格参数，保留原始诊断与输入/Node/依赖前后指纹。诊断完整与格式通过分别报告，不执行有效日志归并、宿主调用或设计写入；完整工程仍须通过既有 `snapshot-project` 归档。文档与校验器之间的版本/删除/判优差异保留为来源冲突。
## 显式模块装配增量

R131：source-plan 的 symbol 可提供 `additional_paths` 独立非电气笔画，component 可提供 `annotations:{designator:[dx,dy],value:[dx,dy]}` 相对属性偏移；由现有 source/project CLI 与模块装配消费。缺省属性位置不变，POLY 明确输出无填充声明，但真实闭合点集导图仍出现主题填充；拆分笔画实验才消除该图形填充。没有自动文字布局、图面碰撞检查或自动参考识别，详见[实测与合同](../../docs/eda/schematic-graphics-r131.md)。

R90 增加[指定页批量库观测](../../docs/eda/native-library-page-v1.md)：`native-library-binding-cli --all-components true` 与 `--component-id` 互斥，保留每个器件的声明、定位及缺口；共享解析不改变继承、BOM/PCB 或生成授权边界。

R86 增加[原生库声明关联](../../docs/eda/native-library-binding-v1.md)：显式页/实例的 DEVICE → SYMBOL/FOOTPRINT 引用、完整脚号/焊盘号候选和双侧原文定位。实例 null 不由器件默认值补齐，编号相同不构成物理 pin-pad 或封装适用性验收，尚未授予现有生成消费者 PCB/BOM 资格。

R71提供[显式模块装配](../../docs/eda/schematic-composition-v1.md)及[两实例开发输入](../../examples/jlceda/schematic-composition-v1.json)。复用既有schematic-project CLI生成专业版三文件候选，输出仍需真实宿主、器件/封装与工程验证；不是自动提取、自动布局或四层电源案例。

### 生成计划与导出网表核对（R127）

`node build/schematic-export-check-cli.js --plan D:/plan.json --enet D:/captured.enet --output D:/new-report.json` 复用生成计划校验和现有 ENET 解析器，按生成的 Unique ID 核对器件集合、位号、Value、Symbol、脚号、脚名和网络名。匹配返回 `matching-candidate`，差异/不可比较均返回非零退出码并保留报告；非法计划不产生报告，已有输出不覆盖。先加载项目环境。该入口只核对受支持的单页生成计划，不执行宿主、不证明来源/持久化/物理连接/保锁或 ERC/DRC。


R129：现有 `schematic-cli.js` 可附 `--plan D:/generated-plan.json`，调用 `observeGeneratedSchematic`，输出 `jlceda-generated-schematic-observation` 包装报告。它包含完整旧版 `observation` 与原始网表、计划指纹、逐器件/逐脚 `comparison`。仅 `matching-candidate` 返回零退出；`different`、`not-comparable`、采集 `incomplete` 返回非零，不重试。未传计划保留旧行为。旧 Python 归档器消费内层 observation；包装报告尚无归档/独立重算合同，不应冒充旧格式导入。

真实专业版单原理图 Board 的显式 `pcb:null` 现在按已观测 profile 接受并计数 pcbs=0；缺少 pcb 字段或损坏对象仍拒绝。符号 `libraryUuid:""` 与非空 uuid 保留为局部命名空间声明；精确 `{uuid:""}` 封装对象保留为未分配声明，不转换成已验证封装/物理映射。TS/Python schema 同步，不升级历史观测或工程资格。

R132：现有 schematic-project-cli 可选 --annotation-kernel D:/path/to/eda_annotation_placement_cli.exe，在创建工程前计算并核对属性位置，报告保留 request 与 resolved_plan。先运行 core/annotation-placement/build.ps1。文字框估算、贪心无解及真实图面限制见 docs/eda/annotation-placement-r132.md；不能用于保锁工程改版。
