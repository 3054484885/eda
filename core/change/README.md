# Requirement change kernel

C++20 普通库与单次 JSON CLI，用于比较两份完整需求计划、检查整项锁定和生成保守复验集合。不读取证据库，不修改原需求、不调用 EDA、不直接批准改版。

## 构建与验证

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\core\change\build.ps1
. .\scripts\project-env.ps1
python -m unittest core.change.tests.test_cli -v
```

默认输出 `.runtime/change-k1-kernel/build/eda_change_cli.exe`、`eda_change.lib`、`eda_change_tests.exe`。脚本复用已装 MSVC/CMake，加载项目 D: 环境且只向 D: 写构建产物；不安装工具。可传 `-BuildDirectory D:\...`。依赖仓库固定 nlohmann-json，并直接编译现有 `core/range/src/range.cpp`，没有复制范围计算实现。Python 黑盒测试只构造输入和检查结果。

程序 stdin 接收单个 UTF-8 JSON，stdout 输出单个 JSON 并换行。公开库入口 `eda::change::evaluate(std::string_view)`：协议解析错误抛出 `Invalid`；取得合法 ID 后的结构错误返回结构化 invalid。CLI 统一转为结构化错误。退出码 0 对应 unchanged/changes-allowed/lock-conflict，2 对应 invalid 输入，3 对应 internal_error。锁冲突是一项合法的阻断结果，不能因为进程退出 0 就执行改版。

## 行为边界

- 请求严格固定 schema_version/request_id/baseline/proposed/locked_requirement_ids；两份 requirements_id 必须相同。计划和 item 使用当前 product-requirements-v1 的键、类型、枚举、长度限制；各有 1..32 唯一 item。user-declaration 的 origin.text 必须是 product_intent 子串。支持 unimplemented criterion 但不声称完成对应工程能力。
- range criterion 通过已有 range 库计算自身闭区间覆盖，拒绝反序、跨维度、不支持单位、非法十进制和超预算数值。该步骤只是计划输入有效性预检。
- 锁定整个 item。priority、origin、criterion 任一表示变化或删除产生锁冲突；单位等价、数值字符串等价、参数缩窄均没有锁定豁免。改名明确按删除+新增处理。
- changes 按 ID 排序，modified 字段顺序固定 priority/origin/criterion；新增删除为 presence。锁列表必须排序唯一且存在 baseline。global_changes 顺序固定 product_intent/item_order，新增删除也改变 item_order。
- 任意变化均请求对全部 proposed IDs 重新检查；这是保守的需求参数全量复验集合，不是 PCB 物理影响传播、仿真计划或 DRC 结果。

reason_codes 采用权威 schema 的细枚举：unchanged → unchanged，changes-allowed → changes_allowed；lock-conflict 按实际锁检查输出 locked_item_changed、locked_item_removed，两项同时发生时固定先 changed 后 removed，不重复。

## 精确比较和严格输入

对象键顺序不影响比较。JSON string/bool/integer/float 类型敏感，整数 1 与浮点 1.0 不同。原始数值 token 在解析前按 JSON 字符串边界提取；解析回调将浮点 token 用现有 Decimal 库精确规范化到内部 binary 类型（原生 JSON 输入无法构造该类型），再比较内部树。因此 1.0 与 1.00 相同，1.00000000000000001 与 1.0 不同，避免 DOM double 舍入抹掉变化。double 仅由 JSON 依赖解析并检查 finite，不参与数值比较或规范化。若 Python 消费者已在调用前舍入，内核不能恢复丢失信息。

条件数值绝对值最大 9007199254740991；浮点 token 最长 400 字符、系数最多 128 位、显式指数绝对值最大 128。条件仅允许 string/number/bool，不接受 null/array/object。JSON 总输入最多 4 MiB、容器深度最多 32，拒绝重复键（含转义同名）、非法 UTF-8、额外键、bool/float 版本。ID 仅 ASCII `[A-Za-z0-9][A-Za-z0-9._-]*` 且不超过 128 字符。自然语言文本按 Unicode 码点计长度并拒绝 Unicode 纯空白。

测试涵盖整项锁变化、删除/改名、等价单位表示变化、未锁修改、意图/顺序变化、独立条件类型和精确小数、反序输入、重复 ID、未知锁、重复键、版本错误、资源限制。测试通过不代表人工工程验证、模型识别准确率、可制造性或电源设计验证。
