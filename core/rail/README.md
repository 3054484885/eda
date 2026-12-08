# Single-source DC star rail kernel

C++20 普通库和单次 JSON CLI，对一个源实例和 1..256 个独立负载实例计算声明星形电源轨预算。所有负载同时取各自最坏连续电流上界。只接受 source/sinks 列表，不接受任意图或边表；不推断端口连接、共参考关系、模块内部覆盖或适用工况。

## 构建与验证

在仓库根目录的无 profile PowerShell 中执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\core\rail\build.ps1
. .\scripts\project-env.ps1
python -m unittest core.rail.tests.test_cli -v
```

构建脚本加载 D: 项目环境，使用预装 MSVC x64/CMake，不安装工具。默认输出 `.runtime/rail-k1-kernel/build/eda_rail_cli.exe`、`eda_rail.lib`、`eda_rail_tests.exe`、`eda_rail_decimal_tests.exe`；`-BuildDirectory` 只接受 D: 输出目录。静态依赖编译既有 `core/range/src/range.cpp`，使用同一个 Decimal 类型。Python 只提供独立测试对照，不形成生产求和器。

stdin 接收一个 UTF-8 JSON，stdout 仅输出一个 JSON 并换行。权威合同为 `knowledge/schemas/power-rail-request-v1.schema.json` 和 `power-rail-result-v1.schema.json`。库入口 `eda::rail::evaluate(std::string_view)` 对解析协议错误抛出 Invalid；取得合法 request_id 后的输入错误返回结构化 invalid。CLI 统一转换为结构化响应。退出 0 表示合法求值，含 incompatible/indeterminate；退出 2 表示非法输入，退出 3 表示 internal_error。退出 0 不构成工程批准。

## 身份和求值

- source 和每个 sink 的 instance_id 全局唯一。源也不能被列作负载。重复项拒绝，不静默去重。同样的数值配置用于两个不同实例时计两份电流；内核没有 profile/MPN/原工程组件身份可供去重。
- 源完整电压闭包络必须被每个负载可接受范围包含；分别输出每个 sink 的 voltage_status。任一已知源端点越过负载已知边界，已经证明该端点 outside，其他端点未知不会抹掉反例。四端点不全且无已知反例为 indeterminate。
- known_demand_subtotal 是所有已知负载电流的精确和。只要一个需求未知，total_demand 必须为 null，并保留未知计数与实例 ID；已知小计不是总量。全部未知时已知小计是 0，总量仍为 null。
- 已知小计超过源保证容量，current_status 为 outside，即使还有未知负载。源容量未知则无法证明预算 covered/outside，current_status 为 indeterminate。所有需求、源容量已知且总量不超过容量才 covered；等号允许。
- 总状态优先级 invalid > incompatible > indeterminate > compatible-under-declared-model。model_state=incomplete 不能 compatible，但不遮盖已知 outside。caller-declared-applicable 只是外部模型声明。
- 输出 sinks 和 unknown_instance_ids 保留输入顺序。置换输入不得改变数值总量与状态，逐项身份仍各自对应；不为了身份排序而重排归档语义。

## 精确加法和资源预算

仅支持非负稳态直流。电压单位 V/mV/uV，电流单位 A/mA/uA，归一为 SI；负零归零。负量、反序、不支持单位和维度混用均 invalid，即使错维度数值为 0。没有 double、容差舍入、典型/峰值替代或把未知当零。

共享 Decimal 新增 `add_nonnegative`，原 parse/scaled/compare 合同保持。输入 value 最长 400 字符、系数最多 128 位、显式指数绝对值最多 128。内部求和使用独立的 1024 位对齐系数上限：在分配对齐字符串前计算宽度，进位超过上限也明确拒绝，不截断。对齐位数以 int64 计算；负操作数拒绝。

128 位输入系数、指数 ±128、uA 换算及最多 256 加数，对齐和进位约需 521 位，低于 1024 上限。内部结果不通过 canonical 后重新 parse；因此 `1e128 + 1e-128`、128 位全 9 加 1 及大于输入字符串上限的结果仍精确保留。只在最终输出时 canonical，结果遵循独立 schema 的最大 2048 字符预算。此处不是任意精度乘除库。

协议输入最多 4 MiB、嵌套容器最多 32 层；拒绝任意对象重复键（包括转义同名）、非法 UTF-8、额外键、bool/浮点版本 1.0、空负载和第 257 个负载。request/instance ID 均为 1..64 字符 ASCII `[A-Za-z0-9][A-Za-z0-9._-]*`。非法输入统一状态 invalid、sinks 为空、normalized 数值与计数 null、未知 ID 列表空。超内部加法预算使用 arithmetic_budget 原因，不映射成未知。

## 验证和限制

CTest 包含 rail 身份/总预算和共享 Decimal 回归；真实 CLI 黑盒检查权威 schema、与 R11 quantity 定义深等、混单位、进位、极端尺度、超过 400 字符的精确总和、排列不变、256/257 边界、未知传播和严格协议。80 组固定种子的独立 Python Decimal 对照使用 precision=1024。共享 Decimal 测试还覆盖 1024 位内部边界和超预算进位、交换律/结合律、负加法拒绝；这些测试不是性能基准或工业认证。

这是一份显式封闭的调用者声明负载列表预算，不证明真实物理隔离、模块全部电源输入覆盖、实例没有别名或净可用源容量已核实。不支持多个源、任意电源图、跨轨共享容量、内部发电/反灌、负压、压降/损耗、效率换算、瞬态/涌流、启停时序、热、EMI、稳定性或 PCB 验证。证据资格和归档重放由 Python 消费者负责，内核不写证据或 EDA 工程。
