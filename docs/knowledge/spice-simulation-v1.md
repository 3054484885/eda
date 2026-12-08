# 独立理想电路本地仿真合同 v1

EDA-R15/S09 首批后端的消费者是独立数值对照与基座归档入口；提供者是 `scripts/spice_runner.py`。输入唯一权威为 [spice-simulation-v1.schema.json](../../knowledge/schemas/spice-simulation-v1.schema.json)。主代理负责集成、归档和阶段发布。本合同不改写既有对象、记录或索引，也不代表嘉立创宿主工程已经连接仿真。

## 支持范围与未知值

本版本只接受显式节点、理想电阻 R、理想电容 C、独立直流电压源 VDC 和独立脉冲电压源 VPULSE；一次运行只能选择工作点 `op` 或瞬态 `tran`。电阻单位 Ω、电容单位 F、电压单位 V、时间单位 s。所有物理数值用十进制字符串保存，可包含十进制指数；`null` 是明确未知，会保留在调用者输入并拒绝启动求解器。没有默认零值、自动单位推断、手册字段抽取、芯片模型、温度扫描、容差/寄生参数、PCB 电磁/热/电源完整性分析或电气验收。

节点和元件原 ID 原样留在 JSON，实际 SPICE 名称由固定映射生成。要求显式地节点 `0`，拒绝大小写折叠后的重复 ID、未声明或未使用节点、短接到同节点的元件、理想电压源环路，以及不能通过电阻或独立电压源连到地的节点。仅电容连地不建立直流通路。这个保守子集会拒绝某些更广义可求解电路；不是通用 SPICE 输入前端。

R/C 及脉冲上升、下降、宽度、周期必须大于零；延迟非负；脉冲上升时间＋宽度＋下降时间不能超过周期。支持非零物理数值绝对值在 `1e-18` 至 `1e18` 间。瞬态终点不得小于步长，终点/步长至多 25000；实际自适应点数独立限制为 100000，网表固定给出最大步长，不假设输出等间隔。

## 输入示例

```json
{
  "schema_version": 1,
  "kind": "spice-circuit-request",
  "circuit_id": "divider",
  "nodes": ["0", "VIN", "OUT"],
  "components": [
    {"id": "supply", "type": "VDC", "nodes": ["VIN", "0"], "dc_v": "12"},
    {"id": "upper", "type": "R", "nodes": ["VIN", "OUT"], "value_si": "1000"},
    {"id": "lower", "type": "R", "nodes": ["OUT", "0"], "value_si": "2000"}
  ],
  "analysis": {"type": "op"}
}
```

脉冲替换电源对象：

```json
{"id":"pulse","type":"VPULSE","nodes":["VIN","0"],"pulse":{"low_v":"0","high_v":"5","delay_s":"0.001","rise_s":"0.00001","fall_s":"0.00001","width_s":"0.02","period_s":"0.03"}}
```

瞬态分析对象为 `{"type":"tran","step_s":"0.000005","stop_s":"0.008"}`。禁止额外字段、任意 SPICE 指令、`.include`、模型文本、表达式、脚本及壳命令。先严格解析单个 UTF-8 JSON，拒绝重复键、非有限数和不安全大整数，再运行 Draft 2020-12 Schema 校验、数值及拓扑前置检查。输入错误不会创建伪成功报告或启动求解器。

## CLI 与受控运行目录

在仓库根目录用无 profile PowerShell：

```powershell
$ErrorActionPreference = 'Stop'
. .\scripts\project-env.ps1
& .venv\Scripts\python.exe scripts/spice_runner.py `
  --request D:/path/request.json `
  --solver D:/path/Spice64/bin/ngspice_con.exe `
  --run-dir D:/path/new-run-directory `
  --timeout-ms 15000
```

请求、求解器、全新 run 目录、当前目录及父进程 TEMP/TMP 必须解析到 D 盘，run 的父目录必须已存在；拒绝覆盖既有目录及写入求解器依赖树。Python 可使用预安装位置，只读记录实际路径/版本与 SHA。API 的 `only_d=False` 仅供可移植受控测试，CLI 不提供放宽参数。CLI 成功返回单个 JSON `{run_directory, summary}`，退出 0；运行不完整或输入错误退出 1。输入校验错误从 stderr 输出 JSON。

固定命令是：

```text
<solver> -n -b -r waveform.raw -o solver.log circuit.cir
```

参数不经 shell，没有重试。`-n` 只排除用户启动文件，因此另将 `SPICE_SCRIPTS` 指向新 run 内受控目录，生成仅包含固定注释的 `spinit`，保留哈希并检查运行后未变。真实 ngspice 47 若目录完全为空会产生 missing spinit warning，本实现保留该发现并采用显式最小启动文件。固定 `SPICE_ASCIIRAWFILE=1`、`SPICE_LIB_DIR`、`NGSPICE_INPUT_DIR`、TEMP/TMP/TMPDIR，不继承父进程其他 SPICE、OMP、HOME、PATH 等配置。仅继承操作系统所需的 SystemRoot/WINDIR 和两个处理器描述变量，其键名留在报告。这些措施不是 OS 写入沙箱或对不可信求解器的隔离保证。

预算为：请求 1 MiB、生成网表 64 KiB、求解器目录 128 个条目和 64 MiB、单文件 16 MiB、运行根目录 16 个条目/32 MiB、stdout＋stderr 原始字节总共 1 MiB、实际波形 100000 点及总共 250000 个标量样本、超时 100–30000 ms。运行时监测输出和根目录文件预算，超限或超时停止直接子进程；文件系统监测异常也会终止直接子进程并留失败。报告检查最终累计大小，超限则省略 JSON 波形并标记 incomplete，已有原始证据和失败报告保留；监测采样与失败报告自身可能带来额外磁盘字节，不声称硬磁盘配额。超大 raw/log 不会被读入冒充完整波形。

## 输出和证据边界

`report.json` 固定写入新 run 目录，旁边保留 `request.json`、`circuit.cir`、`waveform.raw`、`solver.log`、`stdout.bin`、`stderr.bin` 和 `empty-scripts/spinit`。原始流按字节哈希并保留；报告内文本用 UTF-8 replacement 解码，精确原字节以 bin 文件为准。

报告保存输入/网表/Schema/后端源文件/Python/求解器 bin 目录前后身份、jsonschema 版本及实际 validator 模块身份、配置、固定命令、受控环境、原始退出/超时信息、文件 SHA、诊断与原节点映射。Schema 哈希在生成前后绑定，不以新 Schema 冒认旧运行。jsonschema 版本和 validator 模块观察不是完整传递依赖锁；求解器目录库存也不覆盖全部 OS DLL。哈希不认证发布者，也不能排除两次采样之间的瞬时变化。

数值波形形状：

```json
{
  "numerical_result": {
    "analysis": "op",
    "points": 1,
    "time_s": null,
    "node_voltages_v": {"VIN": [12.0], "OUT": [8.0]},
    "ground": {"node_id": "0", "potential_v": 0, "basis": "explicit-reference-not-sampled"},
    "raw_headers": {},
    "solver_variables": ["v(n1)", "v(n2)"]
  }
}
```

瞬态 `time_s` 为严格递增秒数组，从 0 覆盖到显式终点；终点采用相对容差 `1e-9`，没有固定绝对时间容差放过极小时间的截断。raw 解析只接收单个 real ASCII plot，要求分析类型、变量名/类型/集合、连续变量和采样索引、声明点数、有限值、完整尾部全部一致。拒绝复数、二进制、第二 plot、重复变量及截断。工作点只有一行且无时间轴。

`summary.state=completed` 仅表示本合同要求的数值输出、原始证据及前后身份检查完整；`numerical_solution=observed` 是观察到数值解。stderr 非空、solver 非零退出、日志 warning/error/fatal/singular/nonconvergence 等、后验身份变化或解析失败均为 `incomplete/unknown`。部分数值可能留作诊断，但不能忽略 summary 直接采信。`electrical_acceptance` 和 `host_verification` 始终 `not-run`，记录始终 `unverified`。

## 验证与研究关系

完整的开发者解析对照与 JSON 归档恢复入口为 [verify_spice_backend.py](../../scripts/verify_spice_backend.py)。先在 D 盘准备可信 ngspice 控制台程序，再于仓库根目录运行；验收目录必须位于本检出的 `.runtime` 下且尚不存在：

```powershell
. .\scripts\project-env.ps1
& .venv\Scripts\python.exe -O scripts/verify_spice_backend.py `
  --solver D:/path/Spice64/bin/ngspice_con.exe `
  --run-dir D:/gptwork/eda-core/eda/.runtime/my-spice-verification
```

它先冻结后端、Schema 和验收协议字节，再分别运行 8 V 分压、改值后的 6 V 分压及有限上升沿 RC。数值阈值固定在协议中；6 V 对冻结的 8 V 指标必须失败。随后通过既有 CLI 将请求、报告、网表、raw、日志、原始流、启动文件和实现快照归档为未验证诊断，解析比较归档为排除检索的评测记录；重建、doctor、备份和恢复后逐字节对比权威数据。最终运行得到 40 条 CLI 命令、28 份记录，详见 [R15 证据摘要](../development/evidence/eda-r15-spice-backend.json)。这不是向主资料库写入芯片设计或发布工程版本。

测试命令：`python -m unittest discover -s tests -p test_spice_runner.py -v`，仍需先同进程加载项目环境。失败测试覆盖请求注入/重复键/非有限数、未知/身份/拓扑、数值范围、raw 结构与微小时间截断、输入/求解器/网表/spinit/Schema 变化、真实子进程超时及输出上限、环境污染、路径和输出目录保护。安装工具存在时，还用真实 ngspice 执行 12 V 分压与带有限上升沿的 RC；RC 解析对照覆盖脉冲斜坡完成后的完整曲线，不能把输入误当瞬时跳变。主代理另外保留独立改值对照、归档/恢复与阶段验收证据。

DocEDA 和 MuaLLM 对结构化电路、参数与外部工具的研究不直接证明本后端数值精度。本版本是工程工具适配，不复现论文结果。其理论与工具依据应分别追溯：请求的理想元件/分析定义、ngspice 47 官方手册的 batch/启动/raw 说明、独立电路解析式及实际运行证据；真实元件模型与数据手册/参考电路的绑定留到后续合同。
