# 嘉立创专业版原生只读适配器 EDA-R1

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

2026-12-14 扩展 [来源端点/模块 CLI](../../docs/eda/source-endpoints-v2.md)：`build/source-endpoints-cli.js --input` 现支持 `.epru` 或完整 `.eprj3` 文件夹；文件夹直接使用现有 `observeProject`、边界/来源检查、C++端点内核及模块提取器，不生成虚构EPRU或第二套解析器。仅真实历史样板验证了文件夹解析/候选路径，所选组件没有引脚和导线，模块复用仍未证明；真实四层电源工程、独立网表闭合、目标库匹配和宿主持久化继续待验。

2026-12-12 新增 [工程源与导出网表对账](../../docs/eda/source-netlist-observation-v1.md)：完整文件夹工程配合显式 `.enet` 及 board UUID，通过 `build/source-project-cli.js --analysis netlist --enet ... --board ...` 运行。相同 Unique ID 仅用于待比较分组；库身份缺测或声明冲突阻止引脚/焊盘关联，候选保留两侧来源与精确网络声明。仍未认证导出工程身份、器件 pin-map、实体连接、自动模块迁移或宿主持久化。

2026-12-14 新增[来源图模块候选发现](../../docs/eda/source-module-discovery-v1.md)：source-endpoints-cli 可选 --discover-modules source-contact-v1，从同一 WIRE 的具体几何分量产生候选，无需先手选组件。保留歧义/孤立及外部上下文；不是功能识别或自动迁移验收。

2026-12-24 新增原路径后台只读入口 `build/owned-original-source-readonly-cli.js`。只接受 `--runtime-root`、`--run-root`、`--request`、`--request-sha256` 四个参数；先在仓库根加载 `scripts/project-env.ps1`，使用明确固定身份的运行时和全新 D 盘输出目录。请求合同、完整来源清单和原路径目录身份由入口校验，不提供任意代码或混合写入模式。它按 source → ENET → EPRO2 串行读取，逐工件保留元数据日志，并检查外部原文件清单、进程退出和残留进程。成功状态仅为 `original-source-readback-candidate`，`fresh_process_verified` 与 `engineering_verified` 仍为 false。

真实 OpenBattery 原路径运行已取得三工件候选，另两次失败仍保留 unknown；具体范围、测试与限制见[本工作包反馈](../../docs/progress/2026-12-24-M4.1-A-ORIGINAL-SOURCE-READONLY-ROUTE.md)。该入口是已有固定宿主适配器的独立候选路线，不代表已安装 `.eext` 更新或完成 M4.1。
