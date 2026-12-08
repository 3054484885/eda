# Exact closed-interval kernel

这是数学计算库和单次 JSON CLI，不读取证据库，不判断字段是否可信，不批准器件或工程。Python 消费者负责证据资格和来源，C++ 只按传入十进制表示计算。

## 构建与验证

在仓库根目录使用无 profile PowerShell：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\core\range\build.ps1
. .\scripts\project-env.ps1
$env:EDA_RANGE_CLI = Join-Path (Get-Location) '.runtime/range-k1-kernel/build/eda_range_cli.exe'
python -m unittest core.range.tests.test_cli -v
```

脚本使用预装 MSVC x64/CMake，不安装工具；所有构建产物写入 D:。可传 `-BuildDirectory D:\...`；默认产物为 `.runtime/range-k1-kernel/build/eda_range_cli.exe`、`eda_range.lib` 和 `eda_range_tests.exe`。原生库为 C++20，公开头为 `include/eda/range.hpp`。依赖使用仓库固定版本 nlohmann-json；其许可和摘要由根目录 third_party 管理。

CLI 从 stdin 读取一个 UTF-8 JSON 对象，stdout 只输出一个 JSON 结果并换行。不要把终端 PowerShell 旧版的默认文本编码当作 UTF-8 管道；应用通过字节 subprocess 接口调用。权威合同见 `knowledge/schemas/range-request-v1.schema.json`、`range-result-v1.schema.json`，消费者见 `scripts/range_constraints.py`。

退出码：0 表示合法计算（covered/outside/indeterminate），2 表示输入非法（invalid），3 表示内部错误（结构化 invalid + internal_error）。调用者必须同时检查退出码和 status，不能把进程执行成功视作工程成功。

## 精度与资源预算

不使用 double 表示或比较 quantity。数值内部为符号、最多 128 位系数字符串和十进制 scale；通过整数长度和补零的字典序比较，处理负数及负零。允许正负号、前导零、`.5`、`1.` 和科学计数法。显式指数绝对值不超过 128，value 最长 400 字符；所有长度/指数操作有界。规范化输出是无指数、无多余前后零的基单位精确十进制字符串。

支持 V/mV/uV 和 A/mA/uA，分别归一到 V、A；不提供其他单位、仿射换算或容差。输入字节最多 4 MiB；嵌套容器最多 32 层；拒绝任意对象中的重复键（包括转义后相同键）、额外键、浮点版本 `1.0`、布尔版本和非法 UTF-8。request_id 保留原字符串，最多 256 个 Unicode 码点，至少一个非 ASCII 空白字符。

## 决策规则

1. 验证语法、类型和数值预算；未知单位/跨维度为 invalid。
2. 请求区间或可用区间反序为 invalid；闭区间边界相等允许。
3. 任一已知可用边界被违反则 outside，即使另一边界缺失。
4. 无已知违反但可用下界/上界缺失则 indeterminate。
5. 完整两界均覆盖请求区间才 covered。

reason_codes 按 schema 枚举；可同时返回 below_available_lower/above_available_upper，或两个 missing_available_*。错误时 normalized 可为空；成功解析并可归一的反序区间保留规范化输入以便诊断。

测试包含负数/负零、极大/极小指数、单位边界、精度陷阱、错误优先级、严格 JSON 反例，以及固定随机种子的 160 组 Python Decimal 独立基线。它们验证数学和协议行为，不构成硬件设计验收、模型准确率或性能基准。数据在进入本内核前若已被浮点舍入，本内核不能恢复原始精度。
