# T03 字段语义支持合同

日期：2026-12-08。状态：最小确定性规则与合成验收完成，实际范围见 [T03 反馈](../progress/2026-12-08-T03.md)。root 负责合同、提供者和消费者集成；消费者是 fields/search/context/resolve/export、UI 及后续选型。机器权威为 [field-assertions-v3.schema.json](../../knowledge/schemas/field-assertions-v3.schema.json)；旧 v1/v2 不改写。

## 范围与输出

本阶段把引用定位与参数支持分开。所有字段生成 semantic_check，含 ruleset、state、checks、scope；state 为 rule-supported、contradicted、requires-review 或 unknown。规则通过仅表示明确列出的维度符合有限确定性规则，不是工程验证、模型准确率或资料完整性证明，不改 assessment 和未认证审核声明。

v1/v2 继续按旧合同归档，但检索输出新增只读诊断：已知数值在全部引用中均未出现时标 contradicted；出现也只标 requires-review，不能证明列/参数/条件正确。旧历史不删除，不以低分或失败静默覆盖。v3 显式绑定表格单元；导入检查若发现明确矛盾则拒绝，不写入候选记录；未知/缺能力候选可归档并标 requires-review。

## v3 输入

v3 与 v2 的共同字段/身份/状态保持一致，独立新 Schema，schema_version=3。每字段增加 semantic_binding，允许 null，表示没有支持的绑定，不自动猜列。非 null 为 table-cell：

- row、value_column、parameter_column：主 evidence 引用表格中的原始零基位置。
- unit_column：单位单元列，或 null 使用检测表头的显式括号单位。
- category_support：supporting_evidence 中类别标题锚点的零基序号，或 null。
- condition_supports：conditions 的 key 到 supporting_evidence 序号的映射。

绑定只描述候选位置，不授权它决定参数语义。row、column 必须存在；主引文须包含选中行的完整序列。只有原表头与内部首行类型敏感一致或为外部头，且参数列标题为 Parameter/Characteristic/Symbol 等有限词表时，才执行列检查。field 采用 `<完整参数名>_minimum|maximum|typical|value`，对参数名仅规范空白、下划线、连字符与大小写；保留 supply_minimum 等明确兼容别名。不能识别的名称、单位、复杂表头、引脚/电路/推导字段转复查，不伪装通过。

## 判定维度

1. 数值：与指定 cell 作完整数值比较，支持十进制和科学计数；布尔不转 0/1。不允许从别行或别列找到同值就通过。
2. 字段：与指定参数单元的完整规范名称一致。仅名字规范化不证明厂商缩写等价；未知缩写复查。
3. 统计列：与检测表头 Min/Max/Typ/Value 等有限词表一致，并与 field 后缀一致。绑定表头行作为数据拒绝。
4. 单位：显式单位列须标题 Unit/Units，或从值列表头括号抽取。精确区分 V/mV、A/mA 等，不作未记录转换；不支持组合单位时复查。即使候选省略 unit_column，也核对所有已识别单位列与表头的显式冲突；多单位列转复查。
5. 类别：只接受同页、表之前最近的已识别类别标题，锚点须完整匹配标题块、role=header；推荐/绝对极限/典型标题独立，不凭候选的 category 自证。标题与表之间无法分类的文本转复查；典型统计列与典型类别是独立维度。
6. 条件：逐 key 精确核对同页 role=condition 的完整 `key: value` 或 `key=value` 块，未知自然语言转复查；没有显式条件不声称已核对全部工况/脚注。temperature、load_current 等有限词表可识别的其他页级条件若未绑定或冲突也转复查。条件完整性仍须真实文档评测。
7. 身份：复用来源 MPN/package/revision/manufacturer 一致性；未知保留复查，元数据一致不是认证。

规则报告进入完整证据包、JSON 导出和 UI，增加 semantic_state 精确过滤；消费者不能只看 value 或 assessment。rule-supported 也需后续应用条件/冲突/仿真与工程审核。缓存报告必须由不可变输入和当前规则重算核对，规则变化需重建索引。规则实现与 Schema 哈希写入 index 配置。

semantic_check.observations 保留选中原行、完整检测表头与原行单元格坐标，使规则报告不只是一串通过标记。所有 v1/v2/v3 缓存字段均重建比较；legacy 的诊断不能被缓存额外字段伪造成 rule-supported。

## 验收

正例覆盖显式有头表的最小/最大/典型值、零、科学计数、单位列/头部单位及条件。反例包括 999V 真引用、错列、错参数、错单位、错封装、推荐/绝对极限混淆、错误条件、条件映射越界、表头作数据、缺元数据、无绑定和无法理解的术语。实际 CLI 保存成功/失败及恢复日志；不把人工构造绑定称为自动识别，不把规则通过率称为 AI 准确率。

实际原生 PDF/CLI 链保留在 `.runtime/t03-final/`：20 步（6 次预期失败不写库，14 次成功）通过；两个 v3 known 字段 rule-supported，一个 unknown 保留，一个旧版 999 候选 contradicted 可回查。恢复后全部 units 一致，两边 doctor 通过。公开摘要见 docs/development/evidence/t03-synthetic-chain.json。

复现需使用不存在的运行目录：

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/verify_field_semantics.py --run-dir .runtime/t03-reproduce
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
node scripts/verify_field_ui.mjs
```

代码版本 1.3.0，升级后重建索引并运行 doctor。此实现不执行通用语言理解、OCR、pin/NC 的行级自动语义判断、复杂多层表头、跨页条件适用推理、推导公式或单位转换。reviewed/validated 的本地声明不能绕过新候选的明确矛盾检查，也不提供人审身份认证。页级检查有保守误转审风险，不证明所有隐含条件、未识别脚注或其他资料已找全；后续以真实厂商数据与独立标签评测。

研究关系：DocEDA 与 Hardware Descriptions 启发参数/结构/出处分别表示；MuaLLM 启发检索后回到证据。以下词表、绑定和规则为本项目工程实现，不能声称论文已证明其泛化效果。BEIR 独立标签及 Lost in the Middle 模型证据使用效果仍需 T04/M2 验证。
