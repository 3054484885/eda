# EDA-R5：明确格式的网表 JSON 规范化

本包将 EasyEDA `.enet` 2.0.0 **导出文本**转为可回查的器件—引脚—网络 JSON，保留完整原文和 UTF-8 SHA-256。它使用现有不可变对象库和版本化 JSON 记录，不另建权威数据库。JSON 是结构化权威和 AI 交换格式；精确词法、语义向量等索引仍是可重建缓存。

## 格式证据与接入边界

采用官方仓库 `easyeda/easyeda-netlist-format` 中 `easyeda-pro-netlist-format-en.md`，固定提交 `4e3997215e3241ba75d7287fbd4743231e32f7a6`，所读原文 SHA-256 为 `05ee33119ec72efd424def538f3ddec557e41cb5e3084c128ec3932ce65d99f5`。完整下载资料留在私有 `.runtime/jlceda-r5-sources/`；公开仓库仅发布出处元数据和自编合成测试。

此规范的 `components` 是按组件 ID 建立的对象，`pinInfoMap` 是按引脚编号建立的对象。本机 `SCH_Netlist.getNetlist` 文档描述的 `components[].pins` 不是这个配置。R4 捕获的 API 字符串不能未经核对就按本包解析。R5 不调用宿主、不导出用户工程，也未证明真实 API 返回值与 `.enet` 导出相同。

## 合同

[配置](../../knowledge/config/jlceda-enet-profile-v1.json) 与 [JSON Schema](../../knowledge/schemas/jlceda-enet-normalization-v1.schema.json) 定义唯一入口。支持精确版本 `2.0.0`，要求五个顶层对象：components、designRule、differentialPair、netClass、equalLengthNetGroup。器件 props 值为字符串；器件必须有 pinInfoMap；引脚必须显式提供 name、number、net 字符串及 props 对象。

组件以原组件键标识，引脚以其原键标识。Unique ID / Pin Number 属性存在时必须与键一致；不能通过位号或 MPN 合并组件。`"01"` 保留前导零，网名大小写、空格与标点保持原样。输出数组按 UTF-16 字典序排列，原生键含 `/`、`~` 时用 RFC6901 转义构造来源指针。单引脚网络保留。所有原始属性、扩展和未解释规则仍保留在 source_text，顶层未解释键另列清单。

`net=""` 是导出报告的未连接，`intentional_nc` 始终 unknown。网络名称只在本次导出内有效；尚未映射到 R4 图页图元、物理焊盘、跨工程网络或模块归属。physical_pin_verification、electrical_verification、persistence_verification 均为 not-run。

状态按以下顺序判定：空字符串 unavailable；非法 JSON invalid/invalid-json；非对象或非精确版本 unsupported；已知版本字段或身份不合规 invalid/invalid-profile-data；其余 normalized。拒绝重复 JSON 键、非有限数、不安全整数、解析后孤立代理码位。原始文本必须能严格表示为 UTF-8；合法补充平面字符可用。BOM、CRLF 和完整原文进入哈希，不做文本换行归一化。normalized 是格式和导出成员关系可解析，不是电路正确。

## 使用与恢复

在项目根目录的无 profile PowerShell 运行：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/enet-cli.js --input D:/samples/export.enet --output D:/samples/new-report.json
./.venv/Scripts/python.exe -O scripts/verify_jlceda_enet.py --report D:/samples/new-report.json
./.venv/Scripts/python.exe -O scripts/verify_jlceda_enet_roundtrip.py --report D:/samples/new-report.json --run-dir .runtime/my-fresh-enet-restore
```

CLI 输入/输出实际路径须在 D 盘，输入上限 4 MiB，严格 UTF-8，输出独占创建。normalized 返回退出码0；其余合法诊断报告仍写出但退出码1。I/O 错误不保证留下完整报告，应检查退出码与 stderr。路径检查假设没有恶意并发替换；不声称原子路径安全或断电写入验收。

Python 消费者独立从 source_text 重建预期图、状态和限制，检查 Schema、哈希、全字段与数组次序；`python -O` 下有效。它验证自洽性，不认证来源发布者，也不重新读取宿主。

恢复脚本只使用全新 checkout `.runtime` 子目录：把原始 `.enet`、配置及报告导入既有对象/记录库。报告 derived_from 指向原始源记录，metadata 明确配置记录 ID。该附加配置 ID 被本脚本显式核对，不宣称底层仓库自动遍历 metadata 形成派生边。三者都以 pipeline-run 隔离，不进入检索正文；结构化图检索尚待建设。重建两边索引、备份恢复、核对三份原字节/派生与配置关系/状态，运行双 doctor。恢复诊断不是恢复 EDA 工程。

## 论文与后续验收

结构化身份和出处分离借鉴 DocEDA、Hardware Descriptions 的工程方向；本包没有运行论文模型或自动理解参考电路。MuaLLM 多模态检索、BEIR 独立标签与 Lost in the Middle 证据使用实验不因此完成。首个四层电源案例到位后，还需冻结真实导出、确认页覆盖与 pin-pad 对应，并通过真实宿主回读和独立电气验证。
