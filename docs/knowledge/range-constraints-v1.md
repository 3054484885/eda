# 证据驱动参数区间检查 v1

日期：2026-12-09。EDA-R8 在 R7 显式模块/字段关联之后增加第一个有实际消费者的 C++20 计算内核。结构化权威继续使用版本化 JSON，原件与索引边界不变。它回答“所提交的需求闭区间是否被具有指定资格的两个参数边界覆盖”，不把数值包含关系升级为器件或工程合格。

## 论文、架构与证据

DocEDA、Hardware Descriptions 对分离结构与参数、保留出处的研究方向，落实为原字段、完整支持、身份、类别和条件随资格诊断保留。MuaLLM 的回原证据方向沿用 R7 支持链；本轮没有多模态模型调用。BEIR 独立标签和 Lost in the Middle 证据使用实验仍待完成，本轮没有新的检索效果结论。

架构落点为 S03 参数预算/约束与 S05 模块适配的最小先决组件、K02 结构证据，以及 E02/E06/E08 的输入/反例准备。精确十进制算法、C++/Python 边界、资格策略和恢复验证属于工程设计；五篇核心论文没有证明这些比较规则或设计安全性。真实四层电源任务、自动选型与仿真并未由本轮完成。

## 单一合同与语言边界

- [区间请求 Schema](../../knowledge/schemas/range-request-v1.schema.json)、[区间结果 Schema](../../knowledge/schemas/range-result-v1.schema.json)：Python 消费者与 C++ CLI 的共同边界。
- [证据计划 Schema](../../knowledge/schemas/range-constraint-plan-v1.schema.json)、[归档结果 Schema](../../knowledge/schemas/range-constraint-evaluation-v1.schema.json)：检查身份、所用 R7 包、组件、字段关联下标、完整原字段名、需求及条件。
- [Python 消费者](../../scripts/range_constraints.py)：从不可变来源重建 R7 包、检查证据资格、调用本地内核、归档/重算。没有生产用 Python 数值比较副本。
- [C++20 内核](../../core/range/README.md)：只做精确数值解析、单位归一和闭区间比较，不访问证据库或 EDA。固定 nlohmann-json 3.12.0、MIT 许可、源地址及 SHA-256 保存在 third_party/nlohmann-json。

请求/结果是 JSON；数值 value 使用十进制字符串，不经 JS Number 或 double 比较。已有字段如果以 JSON number 保存且此前发生舍入，当前内核无法恢复原精度。后续精度敏感字段应保存原始十进制串及原引用。

## 证据资格与结果含义

每个上下界显式选择 R7 association_index 与 expected_field。组件必须精确一致，字段名必须匹配，支持 `_minimum` / `_maximum` 后缀；没有通过自然语言推测参数含义。当前仅支持组件级字段，pin 范围明确列为不支持。

进入数值检查需同时满足：exact-identities、recommended、known、非 rejected、semantic_check=rule-supported、受支持单位、计划与字段都有非空且精确相同的条件声明。reviewed/validated 原声明仍不被认证为人审。v2、未绑定 v3、未知、NC、典型值、绝对最大额定值、身份不确定和条件不一致分别留下原因，所对应数值边界传为 null。

两界都合格时，必须属于相同参数族、完整器件/修订身份和同一数据手册 source record。不同源或修订不拼成一个工作区间，而是保留冲突诊断及缺界。不同参数族或组件/字段引用错误拒绝计划。

精确条件 JSON 相等仅表示声明一致，不能证明表外脚注完整、温度/负载工况覆盖或物理适用性。输出始终保留 candidate-unreviewed、engineering_approval=not-evaluated、condition_compatibility=not-evaluated。

| 数值状态 | 含义 |
| --- | --- |
| covered | 两界完整且数学上覆盖需求区间；不是设计通过 |
| outside | 已知的一个或两个合格边界被需求违反；另一界可能仍未知 |
| indeterminate | 未发现已知违反，但缺少一个或两个合格边界 |
| invalid | 数值/单位/维度/范围反序等无效，不能形成判断 |

内核退出 0 表示合法运算（包括 outside 和 indeterminate），2 表示 invalid，3 表示内部错误。高层 build/import CLI 能成功归档 invalid 运算，这表示诊断记录成功；必须读取 calculation.response.status。超时、内部错误、返回 schema/ID/退出码不符均停止，不归档伪成功。

## 不可变归档、读取和公开边界

计划整体嵌入单条 pipeline-run 的结果对象，以规范化 JSON 哈希绑定；不再创建独立可变计划目录。单条记录派生自 R7 packet，使用既有原子单记录写入。R7 本身两条记录写入的历史残留仍存在，不由本轮消除。

结果保留所有被选择的原字段与资格原因、R7 包身份、原始需求/可用数值、规范化基单位、内核请求哈希及可执行文件哈希。resolve 从权威 JSON/原件重建完整包，调用调用者明确指定的本地内核重新计算并比较整个结果；不信任可重哈希的伪造结论。内核路径不从文档或存储结果读取，哈希只记录身份，不是程序可信性认证。

默认要求当前修订和依赖都 active；--historical 仅允许读取旧修订，不绕过评测后代隔离。当前 active 状态放在 resolve 外层 provenance，避免来源修订后改变旧结果。公共结果深复制，避免调用者修改污染同次验证缓存。

归档结果是运行记录，不重复进入泛检索；变更语料后仍重建索引、doctor。原手册、运行记录、备份、exe/obj/lib/日志及 .runtime 均不自动公开。组合许可只指向依赖许可，不赋予新的再分发权。

## 运行

在仓库根目录启动无 profile PowerShell，所有项目可控写入留在 D 盘：

```powershell
. .\scripts\project-env.ps1
.\core\range\build.ps1
$kernel = Join-Path $PWD '.runtime/range-k1-kernel/build/eda_range_cli.exe'
.\.venv\Scripts\python.exe scripts/range_constraints.py --root D:\path\knowledge --kernel $kernel build --plan D:\path\plan.json
.\.venv\Scripts\python.exe scripts/range_constraints.py --root D:\path\knowledge --kernel $kernel import --plan D:\path\plan.json
.\.venv\Scripts\python.exe scripts/range_constraints.py --root D:\path\knowledge --kernel $kernel resolve --record RECORD_ID
```

有实际 C++ 子进程的 [合成 CLI 恢复链](../../scripts/verify_range_constraint_chain.py) 和 [行为测试](../../tests/test_range_constraints.py) 不需要 GPU。输入为开发者自制 PDF、字段标注和 ENET，不能当独立标注或真实抽取准确率。具体本轮测量和未覆盖范围以 [阶段反馈](../progress/2026-12-09-EDA-R8.md) 为准。
