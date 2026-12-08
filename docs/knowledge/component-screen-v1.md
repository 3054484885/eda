# 本地候选发现与需求初筛 v1

日期：2026-12-09。EDA-R9 将产品需求声明、R7 模块字段证据与 R8 C++20 区间消费者接通。结构化权威仍是不可变的版本化 JSON；原始 PDF、图像和完整 EDA 工程按原格式保存，索引可重建。当前能力是本地已归档器件的参数初筛，完整主动选型与许愿式开发仍待完成。

## 合同与输入来源

三个入口分别由 [需求 Schema](../../knowledge/schemas/product-requirements-v1.schema.json)、[冻结计划 Schema](../../knowledge/schemas/component-screen-plan-v1.schema.json) 和 [结果 Schema](../../knowledge/schemas/component-screen-result-v1.schema.json) 定义。[消费者](../../scripts/component_screen.py) 在运行时校验并从权威记录重建输入，拒绝重复键、额外字段、浮点版本号和重复需求 ID。结果中嵌入的需求/计划合同以回归测试核对一致性。

需求包含 product_intent、requirements_id 及 1–32 项 items。每项有唯一 id、required/preference、origin 和 criterion。origin 是 user-declaration 或 system-assumption；前者的 text 必须逐字出现在 product_intent，但用户身份及声明真实性仍是 caller-declared-unverified。当前由调用者填写结构化需求，没有模型拆解自然语言。

range 项明确 parameter、requested.lower/upper 和 conditions；数值是十进制字符串，单位限 V/mV/uV、A/mA/uA。所有 range 项先通过实际 C++ 内核预检查，即使候选池为空，反序、维度错误和超预算十进制也不能被隐藏。输入范围合法不等于工况或功能需求完整。成本、结构、制造、功能、仿真等尚未实现的项通过 unimplemented 显式保留；作为硬要求时阻止进入短名单。

需求归档为根 pipeline-run，URI 为 product-requirements://requirements_id；相同逻辑身份的新内容按既有修订规则导入，保留历史。不能直接改写已存 JSON。需求和筛选结果都不重复进入通用检索正文。

下面是合成消费者示例，说明合同形状；数值与工况不代表首个真实电源项目要求。将 JSON 文件保存到 D 盘后可使用下文 import-requirements：

```json
{
  "schema_version": 1,
  "kind": "product-requirements",
  "requirements_id": "range-demo",
  "product_intent": "演示模块需覆盖 1.2 至 3.3 V，声明条件为 temperature: 25 degC。",
  "items": [{
    "id": "supply-range",
    "priority": "required",
    "origin": {"kind": "user-declaration", "text": "1.2 至 3.3 V"},
    "criterion": {
      "kind": "range",
      "parameter": "supply_voltage",
      "requested": {
        "lower": {"value": "1200", "unit": "mV"},
        "upper": {"value": "3.3", "unit": "V"}
      },
      "conditions": {"temperature": "25 degC"}
    }
  }]
}
```

## 发现、绑定与判断

自动发现枚举当前库中的 R7 module-evidence-packet-v1，核对内容及依赖；分别报告已过期包、多来源依赖过期包和评测隔离数。损坏资料报错，不能把失败伪装成完整的空结果。最多 32 包、64 个被选组件；超限拒绝，不能静默取前 N 个。

每个候选身份是 (packet_record_id, component_id)，不同项目的同名 core 不合并。按 parameter + _minimum/_maximum 精确寻找 R7 关联：零匹配保留缺失，一个匹配交给 R8 资格检查，多个匹配全部保留为歧义并向内核传空界。不能以分数或顺序挑第一个。该后缀约定没有证明参数名称或电路功能的语义正确性。

R8 继续检查完整 MPN/封装/制造商/修订、recommended、known、非 rejected、有限规则支持、组件级字段、受支持单位和非空精确相同条件。上下限不能来自不同源记录。每项保留原字段、原文支持和资格原因，数值运算仅调用真实 C++ 内核。一次筛选所有调用的可执行文件哈希必须一致；哈希是来源记录，不是程序认证。

| 候选状态 | 硬要求汇总规则 |
| --- | --- |
| no-required-criteria | 没有硬要求，禁止空约束通过 |
| check-invalid | 任一硬要求的证据运算 invalid；不直接称用户输入错误 |
| ruled-out-by-range | 无 invalid，但至少一项硬范围 outside |
| needs-evidence | 无以上问题，但存在 indeterminate 或 unimplemented 硬要求 |
| range-covered | 至少一项硬要求且全部数值 covered，仅进入临时候选短名单 |

preferences 保留各项结果，不抵消硬要求失败，也没有加权评分。多项独立区间通过不证明它们能同时成立；工况适用性、功能、热、稳定性、采购、成本和组合可行性仍需专门验证。输出固定 selection_decision=not-made、engineering_approval=not-evaluated、assessment=candidate-unreviewed。

## 冻结归档与恢复

自动发现观测与可重算结果分开。结果只声称 pool_scope=frozen-local-inputs、pool_completeness=not-certified；冻结排序且无重复的 packet IDs，不认证历史全库或开放世界候选完备性。后来增加候选不会改变旧结果。回放较小或空冻结集合也不能被解释为全库无器件可用。

一次筛选归档成一条 pipeline-run，URI 为 component-screen://screen_id，派生自需求记录，嵌入规范计划哈希、需求、预检查、完整候选/关联检查及依赖许可。resolve 从权威资料重建冻结输入，调用显式指定的本地内核重算整个结果，拒绝重新哈希后的伪造短名单。它没有修复上游 R7 两记录导入的非事务限制。

默认要求需求、结果和全部证据依赖有效；--historical 只放宽修订有效性，不放宽评测隔离、完整性和重算。当前状态在外层 provenance 返回，避免改写历史结论。更换内核二进制可能导致身份不同而无法精确重放，应保存受信任的原二进制，或形成新评估，不能改历史记录。

## 论文与架构落点

DocEDA 与 Hardware Descriptions 的结构/参数/出处分离方向继续体现在逐候选的证据关联及冲突保留；MuaLLM 的返回原证据方向体现在完整引用，当前未调用多模态模型。BEIR 的独立标注与 Lost in the Middle 的证据位置实验没有由这些单元测试完成。五篇论文没有证明本轮参数名绑定、候选汇总规则或自动选型正确性。

本轮推进 S01 结构需求入口、S02 本地已归档候选发现、S03/S04 参数初筛及 K02/S05 证据消费，是 E02/E06/E08 的工程先决链。无在线开源社区采集、模型抽取、功能识别、成本优化、锁定约束执行、器件组合搜索、原理图/PCB 写入、仿真或真实四层电源验收。

## 使用与验证

在仓库根目录的无 profile PowerShell 中运行；先按项目安装说明建立虚拟环境并构建内核：

```powershell
. .\scripts\project-env.ps1
.\core\range\build.ps1
$edaKernel = Join-Path $PWD '.runtime/range-k1-kernel/build/eda_range_cli.exe'
.\.venv\Scripts\python.exe scripts/component_screen.py --root D:\path\knowledge --kernel $edaKernel import-requirements --file D:\path\requirements.json
.\.venv\Scripts\python.exe scripts/component_screen.py --root D:\path\knowledge --kernel $edaKernel discover
.\.venv\Scripts\python.exe scripts/component_screen.py --root D:\path\knowledge --kernel $edaKernel build --requirements RECORD_ID --screen-id power-screen
.\.venv\Scripts\python.exe scripts/component_screen.py --root D:\path\knowledge --kernel $edaKernel import --requirements RECORD_ID --screen-id power-screen
.\.venv\Scripts\python.exe scripts/component_screen.py --root D:\path\knowledge --kernel $edaKernel resolve --record SCREEN_RECORD_ID
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:\path\knowledge index
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:\path\knowledge doctor
```

[合成测试](../../tests/test_component_screen.py) 与 [实际 CLI 恢复链](../../scripts/verify_component_screen_chain.py) 使用开发者编写的 PDF 表格、字段与 ENET，调用真实 C++ 程序，无需 GPU。它们验证已声明合同和失败行为，不是 AI 识别准确率、独立人工标签或工业认证。实际本轮结果见 [阶段反馈](../progress/2026-12-09-EDA-R9.md)；原资料、库记录和运行日志保留本地 D 盘。
