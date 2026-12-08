# 模块与手册字段的证据关联 v1

日期：2026-12-09。EDA-R7 在 [R6 模块候选](enet-module-candidate-v1.md) 与已有字段 v2/v3 之间建立显式关联。调用者提供组件、可选导出引脚、字段记录及数组下标、三个身份属性的导出键名。系统检查来源与声明一致性，生成带原文和诊断的 JSON 证据包；不做自动关联发现或工程适用性判断。

## 论文、架构与数据

| 依据 | 本轮落实 | 验证及未覆盖 |
| --- | --- | --- |
| DocEDA / Hardware Descriptions 的结构及出处分离 | 模块、字段、PDF 支持区域与身份比较分别保留，经版本化 JSON 关联 | 显式合成器件/字段/引脚映射与篡改反例；不复现抽取模型 |
| K02 结构证据 / S05 模块候选，E02 / E06 | 从权威记录重建字段与图来源，保持类别、条件及未知 | 错封装、前导零引脚、缺字段、修订、评测隔离；不证明功能分割或迁移效果 |
| MuaLLM 回原证据的工程方向 | 包含原始引用、页/块/坐标及预览关联，保留语义诊断 | 没有多模态模型调用或重排实验 |
| BEIR / Lost in the Middle | 保持评测隔离，不将组合包重复纳入检索 | 未产生独立检索准确率或上下文位置实验成绩 |

研究主张范围沿用 [研究矩阵](../architecture/research-and-validation.md) 与原文审读；本轮 JSON 格式、比较规则、归档与失败策略为工程决定。没有新声称论文证明这些实现可泛化。

## 输入和输出合同

机器权威为 [计划 Schema](../../knowledge/schemas/module-evidence-plan-v1.schema.json) 与 [包 Schema](../../knowledge/schemas/module-evidence-packet-v1.schema.json)，实现为 [module_evidence.py](../../scripts/module_evidence.py)。消费者为后续器件/模块证据装包与人工核对。现有对象、记录、索引和字段合同不另建第二套。

计划示意，以下 ID 和属性名都必须替换为真实记录及导出键：

```json
{
  "schema_version": 1,
  "kind": "module-evidence-plan",
  "binding_id": "project-module-revision",
  "candidate_record_id": "64位候选记录哈希",
  "links": [{
    "component_id": "core",
    "pin_id": "01",
    "field_record_id": "64位字段记录哈希",
    "field_index": 1,
    "identity_properties": {
      "manufacturer": "Maker",
      "mpn": "MPN",
      "package": "Package"
    }
  }]
}
```

`field_index` 从零开始且必须是整数，不能是布尔。最多1000个关联，重复目标拒绝。组件只能来自候选的所选集合；引脚必须是其精确导出 ID。外部对端不能冒充所选组件。属性键允许 null，表示没有给出映射；属性缺失、非字符串、空白或字段身份未知时标 unknown，保留原值与 property_present，不猜测替代键。

身份属性与字段 entity 的 manufacturer/mpn/package 仅作精确字符串比较，不修剪、大小写折叠或推断封装等价。存在明确差异时优先输出 identity-conflict；无差异但信息不全为 identity-unresolved；三个身份及需要的引脚均一致才为 exact-identities。这只核对调用者声明的属性键，未认证其含义和厂商真伪。

引脚字段有 entity.pin 而计划 pin_id=null 时保持 unknown；声明引脚但字段没有引脚身份也为 unknown；`01` 不等于 `1`。导出键与手册引脚号相同不构成物理 pin-pad 映射。文件修订作为字段及原始来源保留，不把导出工程修订号与数据手册修订号混为一谈。

字段从不可变 field-assertions v2/v3 直接调用既有校验和重建器产生完整 field_unit，含 value_state、category、conditions、supports、semantic_check 和未认证审核声明。旧版矛盾、rejected、unknown、NC、reviewed 声明都保留，不能仅看 association_state 采用字段。包自身永远 candidate-unreviewed；工况兼容性 not-evaluated，物理脚与电气验证 not-run。未关联的所选组件显式列入 coverage；关联一个字段不代表组件或模块资料齐全。

## 来源、修订、隔离和许可

计划及包均以 pipeline-run 归档：candidate → plan → packet。计划保存原始 JSON 字节，包绑定其 SHA256；每次 resolve 重新从原计划、模块源链及字段权威记录构造完整包并比较，不能只查 Schema 和哈希。语义规则或合同变化后旧包若与当前重建不符会拒绝；历史模式也不绕过重建，应经导入生成新包修订，旧对象仍保留。

字段与候选是多来源关系，单个 derived_from 不足以表示。因此包列出显式 dependencies，逐项保留 record_id、sha256、kind、source_uri、license，覆盖候选源链、字段/结构/原文、支持区域预览及其祖先。默认读取要求所有依赖 active；即使包自身链仍 active，旧字段也会使默认读取拒绝。--historical 只允许旧修订，不能豁免评测及其后代隔离；输出整体 active 考虑显式依赖，并逐依赖返回当前 active 状态。active 仍按既有 (ingested_at, record_id) 规则，不能把调用先后当修订优先级。

组合记录的 license 为 LicenseRef-Composite-See-Dependencies，只指示应逐依赖检查，不能取代或放宽任何原始许可。包、计划均不进入泛检索；已有原文及字段仍按原规则索引，不因关联而复制一套搜索证据。所有引用和原文都是数据，不授予工具执行权限。

导入在同一存储锁内完成依赖核对及两次单记录写入；公共返回值深复制，不能反向污染同次验证缓存。根目录、输入及临时目录只接受 D 盘；输入及重建包预算32 MiB。预算不是大规模容量或服务性能验收。

**两记录归档仍非整体事务。** 如果新计划写入成功而包写入失败，同 binding_id 的旧计划和包可能退出默认 active 集合。失败不会被报告为成功；旧包可显式历史读取，修复 I/O 后重试可补齐。不承诺自动回滚或始终存在当前版本。故障注入用受控先后时钟验证中间态及幂等恢复。

## 操作与验证

在本检出的无配置 PowerShell 执行，示例路径均为调用者提供：

```powershell
. ./scripts/project-env.ps1
./.venv/Scripts/python.exe -O scripts/module_evidence.py --root D:/eda-data/knowledge build --plan D:/eda-data/association-plan.json
./.venv/Scripts/python.exe -O scripts/module_evidence.py --root D:/eda-data/knowledge import --plan D:/eda-data/association-plan.json
./.venv/Scripts/python.exe -O scripts/module_evidence.py --root D:/eda-data/knowledge resolve --record packet-record-id
./.venv/Scripts/python.exe scripts/evidence_base.py --root D:/eda-data/knowledge index
./.venv/Scripts/python.exe scripts/evidence_base.py --root D:/eda-data/knowledge doctor
```

build 为不写入的证据构建；import 返回 plan_record_id / packet_record_id；resolve 支持显式 --historical。不能手改既有 objects/records。

[实际验证脚本](../../scripts/verify_module_evidence_chain.py) 复用 [明确标记的开发合成夹具](../../tests/test_module_evidence.py)：真实生成 PDF、解析结构、入库字段和网表，再运行 python -O CLI 构建/归档/拒绝/恢复。原文、引用、类别、条件、未关联组件、许可及不重复索引都有检查；这不构成真实厂商抽取或人审标签。

测试覆盖字段 v2/v3、unknown/NC/rejected/未认证review、错身份/引脚、布尔下标、来源损坏、合法重哈希改999、错误父链/许可、评测后代在历史仍拒绝、字段修订、同作用域返回隔离和部分失败重试。详细实测与发布见 [R7反馈](../progress/2026-12-09-EDA-R7.md)。本轮无模型或宿主设计调用，真实四层电源案例、自动模块识别、工况求解、仿真和整体 Agent 仍待完成。
