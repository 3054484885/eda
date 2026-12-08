# 单源多负载组件端口预算 v1

EDA-R12 扩展 [R11 单对连接](power-connections-v1.md)，增加一源、1～256 个负载的显式星形电源轨预算。结构化记录继续使用版本化 JSON，C++20 负责精确电气计算，Python 从原证据编译和归档；本轮没有 EDA 设计写入。实施与验证状态以 [阶段反馈](../progress/2026-12-09-EDA-R12.md) 为准。

## 合同与覆盖

四份权威合同为 `knowledge/schemas/power-rail-{plan,request,result}-v1.schema.json` 与 `power-rail-v1.schema.json`。归档内嵌合同须与这些文件以及既有 profile 合同深等。新阶段不改写 R11 的计划、记录和业务语义。跨进程数量仍是十进制字符串与显式单位。

计划显式给出 source、按顺序排列的 sinks、`direct-common-positive`、`direct-common-reference` 和组合 scenario。source 与所有 sinks 的 `instance_id` 全局唯一；同一实例重复引用相同或不同 profile 均拒绝，不能静默去重。相同 profile 用于不同 instance 表示独立复制，每个实例都计入需求。依赖记录 ID 可以去重，负载实例不能按 profile、MPN、原组件 ID 或同名网络去重。逻辑实例声明不证明现实物理隔离。

rail_id 与所有 instance_id 在调用内核和读取 profile 前按完整字符串检查：1～64 个 ASCII 字符，首字符为字母/数字，其余可含点、下划线和连字符。终末换行不会被 strip 或当作合法 ID；Schema 的正则形状检查不足以代替该运行时检查。身份错误导入拒绝，objects/records 零新增。

每个 profile 的候选必须只有一个 selected component，正端与参考端均属于该组件。多个 selected components 即 unsupported，不能把其中一颗 IC 的电流参数当成整个模块总需求。单组件本身也不证明只有一个供电输入，AVDD/DVDD、多输出共享预算与内部回灌等不能从引脚名称猜测。

调用者另行提交以下结构化 coverage 声明，每组均含 `state` 与非空 `rationale`：

| 侧 | 声明 | 可进入完整模型的值 | 明确不支持的值 |
| --- | --- | --- | --- |
| source | output_scope | single-modeled-output | multiple-outputs |
| source | capacity_scope | net-available-to-this-rail | shared-budget |
| source | existing_loads | accounted-in-net-capacity | unaccounted |
| sink | input_scope | single-modeled-input | multiple-inputs |
| sink | demand_scope | complete-at-this-input | shared-demand |
| sink | internal_generation | absent-in-declared-model | present |

任一上述值为 unknown，或 state 为 incomplete，保留诊断并使模型不完整；已知不支持的值直接拒绝，不能以自由文本改成适用。只有全部完整声明、R11 profile 适用/降额声明完整且组合 scenario 适用时，模型才为 caller-declared-applicable。`coverage_assessment` 保留唯一组件、selected 集合、状态和原因。

这些是**未认证的调用者模型声明**，不是自动识别所有电源脚、完整性证明或工程审查。源电流证据仍属于那颗组件，净容量及已有负载处理的适用性由声明负责；没有自动扣除内部耗电、计算降额或证明其已处理。后续多组件模块需要独立的供电入口、内部源、负载所有权与完整需求覆盖证据，不能只加一个 whole-module 布尔值放行。

R11 的 exact MPN/package/revision、正端/参考 pin ID、原网络全部成员、NC、外部边界、字段原名/类别/工况/数量角色继续生效。端口触及未建模外部成员时仍不能相容。源仅消费保证连续输出能力下界，负载仅消费最坏连续输入需求上界；典型电流、绝对极限、开关限流不能替代。各侧工况匹配各自原证据，不机械要求所有工况字典相同。

## 电气计算

一次调用 rail 内核计算全部负载，不能循环运行 pair 后汇总“通过”。每个 sink 的允许输入完整范围必须包含 source 的完整输出包络；区间仅相交不足以通过。逐项保留 instance_id、电压状态、数值与原因，顺序与计划相同。已知端点越界时即保留 outside，不因其他端点未知而掩盖反例。

所有声明负载同时取最坏连续需求，以安培精确求和：

`sum(sink.worst_current) <= source.guaranteed_current`

例如 source=1 A，两个 sink 各 0.8 A：单对数值可容纳，整轨总需求为 1.6 A，预算 outside。不同实例复用同一个 profile 仍须计两份。没有工作模式、互斥负载、效率换算、功率除电压或瞬态余量推理。

结果同时提供 `known_demand_subtotal`、`unknown_demand_count`、`unknown_instance_ids`、`total_demand` 和源保证能力：

- 任一需求未知时 total_demand 为 null，已知部分单独标示；未知不补零。
- 已知部分已超过保证能力时保留 outside；表示保证预算不覆盖，不代表实测物理电源已经过流。
- 已知部分未超、但有需求未知时为 indeterminate；即使已知部分等于容量也不能通过。
- 源能力未知时 current_status 为 indeterminate；独立电压反例仍可使整轨 incompatible。
- invalid 优先于 incompatible，再优先于 indeterminate；只有全部数量覆盖且声明模型完整才 compatible-under-declared-model。

所有数量须非负、维度正确、上下界有序。空负载、超过 256、重复实例和错误形状拒绝。合法数值缺失与非法数据分开处理；已知超出模型与合法不完整声明也分开。

共享 range Decimal 新增有界非负精确加法，保留原输入解析约束：系数最多 128 位、指数 [-128,128]、输入字符串最多 400 字符。中间结果不重新解析为输入，不使用 float。`1e128 + 1e-128` 等合法输入的和可超过 128 位系数；内部加法上限 1024 位，计算前检查对齐宽度，结果独立允许最多 2048 字符。单位 A/mA/uA 转为 A，V/mV/uV 转为 V；负零规范为零。输入有效范围和 256 个负载下不会靠截断丢小量。

内核请求/响应各最多 4 MiB、最大嵌套 32 层、一次调用超时 10 秒；计划/完整归档最多 32 MiB。重复嵌入 profile 可能先触及归档字节上限，256 是数量上限，不是任意大小 profile 均可成功的容量保证。超限明确拒绝，不截断负载列表。

## 归档与重算

`scripts/power_rails.py` 复用现有 store lock、原件/记录验证、R11 profile 重建与依赖闭包。一次导入只写一条 rail 记录及内容对象，kind 为 pipeline-run、role 为 power-rail-v1；父记录为 source profile，所有 sink profile 和两侧完整祖先/显式依赖都进入 dependencies。组合许可保留各依赖，不授予原资料分发权。新内容通过 CLI 新修订入库，禁止手改 stored records/objects。

resolve 核对 role、许可、URI、父链与全部载荷，从原字段和导出重建各 profile，再调用同一内核重算，比较全部规范 JSON 字节。只改总量、逐项状态、coverage、列表或依赖并重新哈希不能代替重算。每次操作的 profile 缓存只存在于该次持锁验证，不跨操作复用。

默认要求所有负载和 source 的依赖当前有效，最后一个负载的原文修订同样使默认读取拒绝。`--historical` 允许旧闭包重算并报告 inactive，不能绕过评测标签/报告排除。rail 及运行记录不进入检索文本。备份恢复后重建索引、运行 doctor 并重算；字节一致不等于电气或工程验证通过。

内核路径仅通过独立调用者参数给定，证据不能选择可执行文件。调用前后及计算操作保留执行文件哈希；重放须同一文件身份。哈希只是出处和一致性观测，不认证代码发布者，也不证明检测到所有观测间发生又恢复的恶意改动。

## 使用

在仓库根目录的无 profile PowerShell 中运行，所有计划、存储、缓存及输出均放在 D 盘：

```powershell
. ./scripts/project-env.ps1
./core/rail/build.ps1
./.venv/Scripts/python.exe scripts/power_rails.py --root D:/your-store --kernel .runtime/rail-k1-kernel/build/eda_rail_cli.exe rail-build --plan D:/rail-plan.json
./.venv/Scripts/python.exe scripts/power_rails.py --root D:/your-store --kernel .runtime/rail-k1-kernel/build/eda_rail_cli.exe rail-import --plan D:/rail-plan.json
./.venv/Scripts/python.exe scripts/power_rails.py --root D:/your-store --kernel .runtime/rail-k1-kernel/build/eda_rail_cli.exe rail-resolve --record <record_id>
```

测试中的 `create_fixture` 创建显式人工编写的 PDF/ENET 与计划，可通过以下实际 CLI 链验证；输出目录须全新：

```powershell
./.venv/Scripts/python.exe -O scripts/verify_power_rail_chain.py --kernel .runtime/rail-k1-kernel/build/eda_rail_cli.exe --run-dir .runtime/jlceda-r12-qa/local-new-run
```

## 论文、实验与未完成部分

沿用 P1 DocEDA 的结构/参数分离、P5 Hardware Descriptions 的公共字段及出处分层、P2 MuaLLM 回原证据的设计动机，对应 K02/S03/S05/S04，开发合成验证是 E02/E06 的先决检查。星形模型、实例所有权、总和算法、覆盖声明和不可变重算属于新增工程合同，不能声称五篇论文已证明这些组合方法。BEIR 独立标签与 Lost in the Middle 实际模型证据使用实验仍待执行。

本轮未新增模型识别，未修改宿主工程，未执行 SPICE、PCB 场/热/EMI 仿真、真实四层电源案例或制造验收。整体 M3/M4 与完整参赛 Agent 保持未完成；后续需要多组件完整需求覆盖、跨轨预算、真实模块功能及工况证据、宿主生成/回读与分阶段仿真。
