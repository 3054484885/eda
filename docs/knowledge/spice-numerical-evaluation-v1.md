# R18 数值实验评测合同

`scripts/spice_evaluation.py` 对来源绑定模型仿真的实际样点进行确定性评测。输入是版本化 JSON 计划、`spice-model-simulation-report` 和调用者从原始求解器产物重新解析的 numerical 字典。输出 `pass`、`fail` 或 `unknown` 仅描述开发者定义的数值测试台，不是器件或 PCB 工程验收。

## 接口和身份边界

```python
validate_plan(plan)                    # 成功无返回；失败抛异常
result = evaluate(plan, report, numerical)
```

计划 schema 为 `knowledge/schemas/spice-numerical-evaluation-v1.schema.json`。计划最多 1 MiB、1–32 个唯一指标 ID；不允许未知字段、非有限 JSON 数值或布尔值冒充版本号。report 和 numerical 各沿求解器 16 MiB 输入预算；波形最多 100,000 点、250,000 个节点标量。SI 十进制用明确字符串表示，限定长度、语法与绝对值不超过 `1e18`；样点只接受有限 JSON 数值，不将 null、字符串、布尔值转换为电压。均值等运算使用 50 位十进制上下文，不声称无限精度。

`report_sha256` 是原始 report 文件字节的 SHA-256。调用者必须对不可变原件核验，评测器只检查格式并回传，不用重新序列化的字典冒充原件哈希。调用者也必须重建 raw 数值，不能只相信 report 内嵌的 `numerical_result`。本模块不建立第二套存储，不写文件、不调用模型或求解器；归档及恢复重算由证据入口处理。

`validate_plan` 可独立校验 schema、唯一 ID、十进制范围、上下界、窗口及统计类型/窗口关系。节点存在性和统计类型/仿真分析匹配在 `evaluate` 中对原 report 检查。当前仅接受模型仿真 report，拒绝其它种类；不自动推断报告来源真实性。

## 指标含义

每项指标显式给出节点、statistic、window、bounds。地是显式参考而非采样电压，因此不能作为本版本的评测节点。不支持的节点或统计/分析组合抛异常，不能伪装成通过。

| statistic | 条件及数值定义 |
| --- | --- |
| `operating-point` | 只接受 op、window=null、单个实际工作点样值 |
| `sample-min` / `sample-max` | tran 显式窗口内实际样点最小/最大值 |
| `sample-mean` | 实际样点算术平均，不是时间加权平均 |
| `sample-span` | 实际样点最大值减最小值，不证明连续信号峰峰值 |
| `sample-final` | 窗口内最后一个实际样点，不插值到窗口终点 |

tran 窗口是闭区间，满足 `0 <= start_s < end_s`，仅选取时间落在窗口内的样点。完整时间向量必须严格递增并覆盖窗口，至少选中两个样点。`max_gap_s` 为正值或显式 null。检查所有与窗口有正长度相交的原始相邻采样间隔，包括跨越窗口边界的间隔；大于限制则 unknown，恰等于限制可接受。无最大间隔声明保持 unknown。

覆盖不足、样点不足或间隔不合格时，可以显示已观察样点的统计值，但 state 仍为 unknown 并列出原因。不插值、不外推、不把窗口外缺失当作零。observations 包含选中数量、全局/选中时间范围、覆盖间隔及均值/插值说明。

## 阈值、缺失和汇总

bounds=null 表示阈值未知。显式 bounds 采用闭区间 `lower_v <= value <= upper_v`；反转上下界拒绝。阈值来源固定为调用者声明的 `developer-testbench`，必须给出非空 reason；不能把这项声明当成独立数据手册验收依据。

report 未 completed、numerical_solution 非 observed、任何 diagnostics 或 numerical=None 时，每项为 unknown，不产生可通过的观察值。结构矛盾、非有限值、重复/倒序时间及节点覆盖错误则拒绝输入。已有 unknown 不自动变 fail，也不能通过放宽或省略阈值变成 pass。

每指标输出 state、value_v、observations、reason，并保留窗口及阈值。summary 分开统计 pass/fail/unknown，整体 fail 优先；无 fail 但有 unknown 时整体 unknown；全部通过才 pass。模型 mapping 中的端口、原始 issues、summary 等使用深复制保留，工程与适用性不随数值通过升级：

```json
{
  "engineering": "unverified",
  "applicability": "not-evaluated",
  "threshold_origin": "caller-declared-not-independent"
}
```

公开单元测试使用合成工作点/波形，覆盖闭区间、全部统计、非均匀采样均值、边界间隔、覆盖缺失、空阈值、诊断阻断、混合结论、恶意/异常输入及预算。真实模型实验和原件恢复由集成阶段记录；单元测试不能证明芯片、真实板级性能、AI 准确率或工业标准。
