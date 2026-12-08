# DC power pair kernel

C++20 数学库和一次性 JSON CLI，只比较两个独立实例的声明电压包络和直流电流预算。它不读取证据、不推导参考电路、不确认两个端口实际连通、不判断模型适用性，不调用 EDA 或 SPICE。

## 构建和验证

在仓库根目录使用无 profile PowerShell：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\core\power\build.ps1
. .\scripts\project-env.ps1
python -m unittest core.power.tests.test_cli -v
```

使用预装 MSVC x64、CMake；不安装工具。构建脚本加载项目环境，所有产物写 D:；可传 `-BuildDirectory D:\...`。默认输出 `.runtime/power-k1-kernel/build/eda_power_cli.exe`、`eda_power.lib`、`eda_power_tests.exe`。依赖仓库固定 nlohmann-json，并直接编译 `core/range/src/range.cpp` 复用 Decimal，不修改原范围库、不复制十进制算法。

CLI 从 stdin 读取单个 UTF-8 JSON，从 stdout 输出一个 JSON 并换行。权威合同为 `knowledge/schemas/power-pair-request-v1.schema.json`、`power-pair-result-v1.schema.json`。公开库入口 `eda::power::evaluate(std::string_view)`：解析协议错误抛出 Invalid；取得合法 ID 后的输入错误返回结构化 invalid。CLI 统一返回结构化错误。退出 0 表示合法计算结果（含 incompatible、indeterminate），退出 2 表示 invalid 输入，退出 3 表示 internal_error。退出 0 不表示工程批准。

## 数学模型

- source.voltage 是电源输出的完整闭区间包络，sink.voltage 是负载可接受的闭区间。四端点完整且源包络是接收范围子集，voltage_status 才为 covered；等号边界允许。
- 每个已知 source 端点都属于其声明闭包络。任意已知端点低于 sink 已知下界或高于其已知上界，已经构成 outside 反例，即使其他端点缺失。例如 source 仅已知 upper=4 V、sink 仅已知 lower=4.5 V，4 V 这个端点已不被接受；无需把未知下界猜成 0。
- 无已知违规但缺少任何电压端点，voltage_status 为 indeterminate。source.guaranteed_current 必须大于或等于 sink.worst_current，current_status 才 covered；任一值未知则 indeterminate，未知不当作 0。
- 所有已知量必须非负且维度正确；源或负载完整电压区间反序均 invalid。仅支持单向非负 DC，负零规范为零。电压接受 V/mV/uV，电流接受 A/mA/uA；混用维度即使数值为 0 仍 invalid。
- 总状态优先级：invalid > incompatible > indeterminate > compatible-under-declared-model。任何已知 outside 保留 incompatible。model_state=incomplete 阻止 compatible；caller-declared-applicable 仅是调用方声明，不是内核已经证明适用。

所有合法量按现有 Decimal 库精确比较，输出 normalized 六个 SI 十进制字符串（电压 V、电流 A），未知保持 null。没有 double 计算、舍入容差或概率置信。数值接受十进制和科学记数法，value 最长 400 字符、系数最多 128 位、显式指数绝对值不超过 128；继承原范围库的有界规范化规则。若调用前已舍入，内核不能恢复原始精度。

## 严格协议与原因

单次输入最多 4 MiB、嵌套最多 32 层；拒绝任意重复键（含转义后同名）、额外键、错误类型、非法 UTF-8、bool 或浮点版本 1.0。request_id 为 1..64 字符 ASCII 标识符 `[A-Za-z0-9][A-Za-z0-9._-]*`。解析/数值非法统一三个 status 为 invalid，normalized 六值全 null；能取得合法请求 ID 时回传该 ID。错误原因由固定代码表达，来源文档内容不作为可执行指令。

合法原因代码：compatible_under_declared_model、source_voltage_below_sink_minimum、source_voltage_above_sink_maximum、source_current_below_sink_demand、missing_source_voltage_lower/upper、missing_sink_voltage_lower/upper、missing_source_guaranteed_current、missing_sink_worst_current、model_incomplete。可同时报告多项，保留未知和适用性缺口。非法原因包含 invalid_request、invalid_decimal、unsupported_unit、dimension_mismatch、negative_dc_value、source_voltage_reversed、sink_voltage_reversed、malformed_json、duplicate_key、depth_limit、input_too_large、internal_error。

## 验证与边界

CTest 验证库边界，Python 通过真实可执行文件验证协议和权威 schema，包含六个量全部 64 种缺失组合、100 组固定种子的独立 Python Decimal 基线，以及精度边界、负数/反序/错误维度、未知不能当零、模型不完整、重复键/资源限制反例。测试本身不证明 datasheet 字段可靠性、模型适用性、实际端口连接或硬件安全。

未建模多负载求和、多电源并联、回流/地电位、损耗/压降、稳压瞬态、涌流、限流曲线、短路、启动顺序、反向灌电、热/EMI/稳定性、容差概率、效率或 PCB。compatible-under-declared-model 仅指这个受限声明模型中的两个不等式成立。
