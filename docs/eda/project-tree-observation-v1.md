# EDA-R2：固定模板工程树只读观测

日期：2026-12-08。对应A01原生适配、S02案例获取入口、JSON基座和T06准备。本包实现可执行工程树读取与故障封闭合同；本次真实宿主无连接，**成功读取仅在模拟宿主验证**，不是工程读取现场验收。

## 运行方式

从D盘检出根目录使用无profile PowerShell：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/cli.js --cli "D:/Program Files/lceda-pro/lceda-pro.exe" --output "D:/gptwork/eda-core/eda/.runtime/fresh-probe.json"
```

先从真实doctor/session结果确认版本和唯一会话，再从已有工程取得准确UUID。不要把下面占位内容直接当作可运行身份：

```powershell
node adapters/jlceda/build/tree-cli.js --cli "D:/Program Files/lceda-pro/lceda-pro.exe" --output "D:/gptwork/eda-core/eda/.runtime/fresh-tree.json" --session "实际sessionId" --project-uuid "实际工程UUID" --cli-version "实际精确安装版本"
./.venv/Scripts/python.exe -O scripts/verify_jlceda_tree.py --report .runtime/fresh-tree.json
```

CLI不自动打开/选择工程，不安装连接器，不升级宿主，不关闭用户窗口。必须使用准确的现有会话。`--timeout-ms`与R1相同，默认15000，每项100–30000。输出父目录必须已存在且实际位于D盘，文件独占创建。未知参数、重复参数、非字符串身份、缺身份和错误路径均拒绝。真实未连接时返回exit1与完整incomplete诊断报告；报告合同一致性校验仍可exit0，不将其变成现场观测成功。

## 固定调用与身份

R1八项新鲜预检必须完成、doctor连接/版本匹配为严格true、版本banner等于请求、所需API在本机文档列出。会话清单每项必须具有字符串sessionId，目标必须匹配且唯一。会话字段来自本机4.1.117原生CLI的定点只读静态核查；不是从模拟夹具推断。其他版本返回形状不同则拒绝，不猜兼容。

仅在这些前提满足后发送一次原生invoke。宿主代码来自项目TypeScript函数编译结果，调用者只能通过`--args`传工程UUID，不接收任意源码。编译后的实际源码与 [固定模板合同](../../knowledge/config/jlceda-project-tree-template-v1.json) 必须一致，Node回归和独立Python校验均核对；改动须新版本审查。报告内的源码仍是数据，Python不会执行它。

模板依次读取`getCurrentProjectInfo`、指定工程的`getReadyState`、第二次`getCurrentProjectInfo`、第二次`getReadyState`。每次立即复制JSON值，避免共享可变对象让前后采样看似相等。第一次UUID不符、缺API/undefined或未ready时停止后续读取；之后身份和就绪也须匹配。模板没有保存、重载、写入或等待循环。

## JSON合同及覆盖

[报告Schema](../../knowledge/schemas/jlceda-project-tree-v1.schema.json)保留请求身份、固定模板哈希、完整R1预检、一次invoke原始结果/解析值、调用后二进制哈希、summary/state/error。summary仅在通过运行时检查后存在。

工程树必须含正确根类型/UUID/name/friendlyName/data；明确支持Project/CBB Project、Board、Schematic/CBB Schematic、Schematic Page、PCB/CBB PCB、Panel。板必须有合法原理图引用；PCB引用可以为`null`，此时计入`pcb_absent_boards`，表示板已经存在但尚未配PCB，不把它误报为结构损坏。非空PCB引用仍须是PCB/CBB PCB；原理图需显式page数组；逐级核对parentProjectUuid/parentSchematicUuid、唯一文档UUID和板名。未知类型、缺数组、错父身份或重复节点保持incomplete，原始返回保留；不转换成空工程。仅真实返回`data:[]`且两次一致，才能统计树内文档数为0。

两次完整JSON树按对象键无关、数组顺序相关比较；数值按JSON/JavaScript number语义处理，`1.0/1e0`与1一致，bool不能混为数字。重复键、超安全整数、非有限数字沿用R1拒绝策略。保留宿主额外字段供复查，不能根据未采集属性推断空/NC/零。

相等仅是**两次采样相等**。getReadyState针对数据层，不保证工程树刷新屏障，更不保证多调用原子性、期间没有变更或内容已落盘。报告不能作为后续写入的自动授权或原子CAS基线；真正写入前仍须重新观测并核对锁定约束。器件/网络/引脚/封装/层叠/几何、保存重载、ERC/DRC/仿真/制造均未覆盖。

## 归档与恢复

报告是运行资料，经现有kb入口以pipeline-run归档；模板另存来源，报告derived_from模板记录。两者都排除检索，不把固定代码或错误文本当作器件证据。不创建第二套权威对象库，不手改已存JSON记录，不升级unverified状态。

```powershell
./.venv/Scripts/python.exe -O scripts/verify_jlceda_tree_roundtrip.py --report .runtime/fresh-tree.json --run-dir .runtime/fresh-tree-restore
```

run-dir必须在本检出.runtime内且不存在。验证器按现有接口归档、重建索引、备份、恢复到新目录；要求字节/父引用/观测状态保持、搜索单元为0及两边doctor通过。上述证明诊断资料可恢复，不证明工程本身可恢复或功能正确。原始报告/工程/备份保持D盘私有，Git只发布代码、合同与脱敏摘要。

## 实验边界

本包是工程接入，非DocEDA或MuaLLM复现。工程树只为后续获取原工程资料提供入口，不能代替E06的模块理解/引脚网络/物理关系验证。BEIR标签评测、Lost in the Middle生成实验、通用数据手册识别与四层电源案例仍保留原验收要求。
