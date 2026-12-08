# 电源端口证据与单对直流连接 v1

EDA-R11 为模块经验复用补齐一个有限接口：R6 导出子图 → R7 字段证据包 → 端口 profile → 两个独立实例的连接提案 → C++20 精确计算 → 不可变归档与恢复重算。它没有生成或修改 EDA 工程，不能替代真实四层电源案例、仿真和实测。

结构化权威继续采用版本化 JSON。原 PDF、完整工程及导出字节仍保存在不可变对象中；JSON 不是对原件的替代，也不自动带来检索准确性。原有 SQLite、向量与词法索引依旧是可重建缓存。

## 数据边界与语义

六份权威合同位于 `knowledge/schemas/power-*-v1.schema.json`，分别定义配对计算请求/结果、端口计划/归档、连接计划/归档。内嵌合同由漂移测试核对。计划不包含可执行文件路径；内核必须由调用者通过独立 `--kernel` 参数指定，证据内容不能选择或执行程序。

每份 profile 绑定一份 R7 包。positive/reference 都使用精确 `component_id` 和导出 `pin_id`，不把引脚名、料号或物理焊盘猜成引脚身份。输出保留完整导出 pin 和所在 net，包括 selected/external 成员及未知 intentional NC。缺失引脚拒绝；无网络、NC 证据或正负端同网保留诊断，使连接模型不完整。触及端口网络含 external 成员时也返回 `port-boundary-unmodeled`，不能仅以通用 rationale 声称外部负载已隔离；首版缺少边界转换合同，保守阻止相容成功。引脚名称叫 GND 并不能证明实际参考地。

| 数量角色 | 可进入计算的字段 | 解释 |
| --- | --- | --- |
| source 输出电压包络 | `output_voltage_minimum/maximum` | 输出的完整声明闭包络，不是芯片 VIN 范围 |
| sink 允许输入范围 | `input_voltage_minimum/maximum` 或同族 `supply_voltage_minimum/maximum` | 被接受的输入范围，不混合两个参数族 |
| source 保证连续供流 | `guaranteed_continuous_output_current_minimum` | 保证能力下界，不是开关限流、峰值或绝对最大电流 |
| sink 最坏连续需求 | `worst_continuous_input_current_maximum` | 最坏需求上界，不用典型静态电流代替负载预算 |

这些字段名是首版保守公共合同。真实手册只有 Output current 等模糊名称时，不能改名或写一段 rationale 就冒充保证能力；需另建有原文支持的适配/推导合同，未建立时保留未知。该限制会降低覆盖率，但避免以普通上限误代供电能力。

字段仍通过 R8 公共资格函数核对：组件精确身份、字段原名、组件级关联、known、非 rejected、recommended 类别、rule-supported 原表支持、显式匹配工况、正确上下界与同族同来源。R11 再限制数量角色和维度。不符合的数值变为 null，保留原 association、引文/页块、工况及拒绝原因，不删除原证据。该资格不升级字段或模块的工程审核状态。

profile 中的 applicability、derating 以及连接 scenario 均为未认证调用者声明。它们必须显式具有 state 和 rationale；incomplete 阻止相容结论。每一侧的 conditions 与该侧字段匹配；两侧工况字典允许不同，不合并、不机械判等。组合工况是否同时可满足仍由 scenario 声明负责，首版没有条件推理或降额模型求解。

## 连接及计算

一份提案仅含两个不同 instance_id，一个 source 和一个 sink。实例隔离：相同候选 ID 或同名网络不会隐式成为同一个物理网络。提案显式声明正端直接连接与 direct-common-reference；不读取已有整机连接，不向工程画线。profile 中的网络仅描述各自候选内部导出事实。

C++ 内核复用既有 range Decimal，Python 负责证据编译与归档，不重复实现设计数值比较。六个数值都使用十进制字符串及 V/mV/uV、A/mA/uA；已知值必须非负、区间不得反序。输入最多 4 MiB、嵌套 32 层；结果及归档最多 32 MiB；内核单次超时 10 秒。原有 R7/导出材料仍受其各自预算约束，尚无端到端容量或延迟 SLA。

- 电压：source 完整包络必须被 sink 允许范围包含，不能只相交；四端点缺任一个时不返回 covered。任意已知输出端点已在接收范围外时，保留 outside 反例。
- 电流：source 保证能力下界须大于或等于 sink 最坏需求上界。缺任一值则 indeterminate；不知道供流能力，即使负载声明 0 A 也不补 0。
- 总状态优先级：invalid → incompatible → indeterminate → compatible-under-declared-model。模型不完整阻止相容，但不掩盖已知数值反例。

`compatible-under-declared-model` 只表示在所声明的非负稳态 DC、直连、共参考模型下不等式成立。assessment 始终 candidate-unreviewed，engineering_approval 始终 not-evaluated；无器件最终选定或模块复用批准。

## 不可变存储及恢复

profile 和 connection 分别单条记录归档，不采用先写计划再写结果的双记录成功路径。profile 的派生父为 R7 包；connection 的派生父为 source profile。两侧完整证据依赖（包括 sink profile、R7 计划、导出和原文）都显式进入 dependencies，保留哈希、来源与许可。组合许可为 `LicenseRef-Composite-See-Dependencies`，不授权重新分发原件。

导入在同一 store lock 下重建证据并写入；计划/证据错误拒绝时不新增 objects/records。底层 I/O 故障依旧遵循既有对象存储规则，不宣称文件系统全事务或断电认证。所有权威记录均不可手改，新内容以新记录/修订导入。

resolve 不只核对哈希：验证角色、许可、URI、父链、两侧依赖和内容，再从原字段/导出重建 profile，使用相同内核重算连接，按规范 JSON 字节比较全部载荷。内核调用前后以及整个计算操作保留执行文件身份；归档内核哈希不同即不能原样重放。哈希只是出处，不认证代码发布者。

默认读取要求所有依赖当前有效；任一侧资料 superseded 都拒绝。`--historical` 可回放旧资料并报告 active=false，不能绕过评测排除。归档是 pipeline-run，不进入可搜索文本；评测标签/报告及其后代也不能作为输入。更改语料后仍按既有规程重建索引、doctor 和备份恢复。

## 使用

在公开代码检出的仓库根目录，用无 profile PowerShell 运行：

```powershell
. ./scripts/project-env.ps1
./core/power/build.ps1
./.venv/Scripts/python.exe scripts/power_connections.py --root D:/your-store profile-build --plan D:/source-port.json
./.venv/Scripts/python.exe scripts/power_connections.py --root D:/your-store profile-import --plan D:/source-port.json
./.venv/Scripts/python.exe scripts/power_connections.py --root D:/your-store profile-resolve --record <profile_record_id>
./.venv/Scripts/python.exe scripts/power_connections.py --root D:/your-store --kernel .runtime/power-k1-kernel/build/eda_power_cli.exe connection-import --plan D:/connection-plan.json
./.venv/Scripts/python.exe scripts/power_connections.py --root D:/your-store --kernel .runtime/power-k1-kernel/build/eda_power_cli.exe connection-resolve --record <connection_record_id>
```

精确可运行的合成案例由 `tests/test_power_connections.py` 生成，CLI 验证入口：

```powershell
./.venv/Scripts/python.exe -O scripts/verify_power_connection_chain.py --kernel .runtime/power-k1-kernel/build/eda_power_cli.exe --run-dir .runtime/jlceda-r11-qa/local-new-run
```

目录必须全新。该链实际执行 build/import/resolve、预期拒绝、检索隔离、doctor、备份恢复和历史重放。生成的 PDF/ENET、显式标签与工况都是开发夹具，无模型调用，不计为真实识别准确率或开源工程迁移效果。

## 研究与后续

P1 DocEDA 的结构与数值分离、P5 Hardware Descriptions 的公共字段与来源分层、P2 MuaLLM 的回原证据动机在 K02/S05/S04 的端口消费中延续；有限合成反例是 E02/E06 的先决验证。DC 不等式、调用者声明、单对边界和不可变重算是本项目工程决定，不是这五篇论文已经证明的模块复用方法。BEIR 独立标签、Lost in the Middle 模型上下文实验仍未执行。

下一步分别扩展真实工程端口标签与功能/工况、多个负载总预算和图连接反例、模块适用性与模型来源，以及实际宿主写入回读和仿真。单对结果不能拼接成整机通过：例如一个 1 A 电源分别供两个 0.8 A 负载，两个独立提案通过并不证明 1.6 A 总负载可用。未建模压降、回流、浪涌、负压、并联供流、启动顺序、反灌、瞬态、稳定性、热或 EMI。
