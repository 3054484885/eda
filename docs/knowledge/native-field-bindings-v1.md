# 原生统计候选与字段绑定 v1

日期：2026-12-09。状态：EDA-R20 研发中，实际执行结果见阶段反馈。此入口承接 [R19B 原生几何候选](native-stat-candidates-v1.md)，用显式 JSON 计划把原生统计词与原表参数、单位、类别和条件出处关联，输出既有字段 v3 的待复核候选。

本轮没有运行自动语言模型识别。计划是开发输入；选择某个参数列、类别块和条件块并不构成独立标注。原生几何候选依旧可能误归统计列，`inferred-unverified` 不因引用存在或恢复重算而变成正确参数。

## 消费者与权威合同

生产者、归档回读与字段消费守卫共同采用两份机器合同：

- [绑定计划 JSON Schema](../../knowledge/schemas/native-field-binding-plan-v1.schema.json)。
- [绑定报告 JSON Schema](../../knowledge/schemas/native-field-binding-report-v1.schema.json)。

root 负责合同集成和发布；Python 适配器负责源核对和候选生产；既有 `import-assertions`、fields/search/context/resolve 消费原 [字段 v3](field-semantics-v3.md)。计划与报告是数据，不授予运行命令、读取凭据或修改 EDA 的权限。

每个绑定指向不可变原生报告中的物理页、表、原行、统计列和参数列。参数名称必须来自该行完整单元，不能按需要改名、删除脚注、沿用上一行或借用其他参数的值。统计词和单位必须来自同一原生候选行；单位为空或不支持、值未能分离、参数跨行或主引文无法定位时，保留明确请求的字段为 unknown。字段数量与绑定数量对应，难项不静默删除。

类别与统计列分开：MIN/TYP/MAX 不决定绝对极限、推荐工况或典型类别。显式类别必须绑定同页表前最近的已识别标题；条件保留完整原块，不把自然语言条件强行改写成已理解的温度/负载范围。空条件表示尚未作适用域解释，不表示所有工况均可使用。完整原表与同页上下文作为支持证据保留。

## 候选状态与原生血缘边界

既有 v3 的 `semantic_binding` 只能表达原表单元格绑定，不能完整表达从合并格中分离的原生词。为避免把重建表当原表，本入口输出 `semantic_binding=null`：

| 输出 | 本轮含义 |
| --- | --- |
| `value_state=known` | 已定位一个词法数值及同一行的单位和参数候选，不是设计真值 |
| `assessment=extracted` | 候选已提取，无人审或工程验收声明 |
| `semantic_check.state=requires-review` | 旧字段消费者未核实完整原生语义，不进入 R8 的合格参数数值运算 |
| `value_state=unknown` | 请求尚未取得支持的完整候选，value/unit 为 null |

报告嵌入完整计划与字段集合、计划/字段哈希、原生报告身份、资料/结构身份、实现与合同身份以及逐条结果。字段 set_id 与 reason 保留可查的计划身份和原生报告引用。报告以原生报告为父记录归档为 `pipeline-run`，不进入资料检索；只有另行显式导入的 v3 字段会成为可检索候选。

**普通字段导入的父记录仍是 structure。**原生报告过期不会自动让普通 v3 字段接口中的相应字段过期。需要原生解释的消费者必须调用本适配器的 `verify-fields`：从原 PDF 重建报告，验证原生依赖当前有效、字段完整内容与报告相等、来源/父记录/许可一致，再提供候选供审阅。这个守卫不是现有所有消费者的自动全局钩子；不得仅凭字段仍能搜索到就认为其原生解释仍然有效。

未来通用模型识别和工程选型需要能够承载原生绑定的完整字段合同与消费者迁移；本轮是兼容的候选桥接，不宣布这项迁移完成。

## 操作与恢复

从项目根目录的无 profile PowerShell 执行。计划及输出路径均为占位符，需替换为实际 D 盘路径：

```powershell
. ./scripts/project-env.ps1
./.venv/Scripts/python.exe scripts/native_field_bindings.py --root D:/your-store/knowledge propose --plan D:/your-run/binding-plan.json --output D:/your-run/report.json --fields D:/your-run/assertions.json
./.venv/Scripts/python.exe scripts/native_field_bindings.py --root D:/your-store/knowledge show <binding-run-record-id>
./.venv/Scripts/python.exe scripts/evidence_base.py --root D:/your-store/knowledge import-assertions D:/your-run/assertions.json
./.venv/Scripts/python.exe scripts/native_field_bindings.py --root D:/your-store/knowledge verify-fields <binding-run-record-id> <field-record-id>
./.venv/Scripts/python.exe scripts/evidence_base.py --root D:/your-store/knowledge index
./.venv/Scripts/python.exe scripts/evidence_base.py --root D:/your-store/knowledge doctor
```

输出要求是权威库之外的新文件。归档先于外部输出；输出 I/O 失败可能留下合法不可变运行记录，须观察实际结果后再重试。显式历史读取仍需原实现与解析器版本，不能把历史字段恢复为当前设计依据。输入大小限制不等于 PDF 原生解析的 OS 进程资源隔离。

私有真实实验协议为 [verify_native_field_bindings.py](../../scripts/verify_native_field_bindings.py)：备份原库、恢复到新隔离库、绑定与回读、显式导入、完整字段检索/上下文/回链、低预算整体省略、doctor、再次备份恢复和完整载荷对比。协议保存所有命令返回和输出哈希。原厂 PDF、完整报告、字段与日志不自动公开。

## 论文落点和剩余验收

沿用 [论文与验证矩阵](../architecture/research-and-validation.md) 的已有全文审读：DocEDA 的结构与参数表示分层、Hardware Descriptions 的适配器方向、MuaLLM 的回到原始证据，分别落到绑定报告、有限原生适配和上下文/resolve。这里的计划键、原块范围、JSON 校验与消费守卫是本项目工程决定，不是论文证明的识别方法。

BEIR 的独立标签及家族隔离、Lost in the Middle 的模型证据位置实验尚未由本轮完成。合成反例与同一 LM317 开发资料的恢复实验不能证明参数识别准确率、条件理解完整性、OCR/电路拓扑能力、真实四层板验收或工业认证。
