# T01：字段主张 JSON v2 合同

日期：2026-12-08。本合同先定义、后实现；运行状态以 T01 阶段反馈为准。生产者是抽取/人工候选导入器，消费者是字段检索、上下文、原文回链及后续设计端。[JSON Schema](../../knowledge/schemas/field-assertions-v2.schema.json) 为机器边界；本文解释语义。

v1 Schema 保留，旧对象不重写。v2 使用独立 `field-assertions-v2.schema.json`，顶层为 `schema_version: 2`、`set_id`、`structure_record_id`、`source_sha256`、非空 `fields`。一个集合绑定同一结构及原始 source revision；每个主/辅锚点均必须引用该结构。跨文件主张分别入库并保留并列冲突，未来多父派生另行升级，不能漏记依赖。

每字段保留 v1 的 `entity/field/category/value/unit/conditions/assessment/evidence`，增加必填 `value_state/reason/supporting_evidence`。`entity` 必填 manufacturer、完整 mpn、package、document_revision，允许 JSON null 表达身份未解；pin 如适用必须是非空字符串，不能按序号推测。来源已有的非空字符串身份与声明矛盾时拒绝；来源缺失时不根据声明补成已确认身份。输出计算 identity_status，为 source-metadata-consistent 或 unresolved；旧版本为 legacy-unspecified，不代表身份认证。

| value_state | value / unit | 语义与限制 |
| --- | --- | --- |
| known | value 为字符串/数值/布尔，不能 null；unit 为字符串，空串只表示无量纲 | 0、false 保留，仍是候选主张，不证明原文支持 |
| unknown | value 和 unit 均为 null，reason 非空 | 未抽取/缺能力/待核对；允许 evidence=null，不编造引文 |
| nc | value 和 unit 均为 null，category=pin、entity.pin 必填 | 主锚点须含独立 NC 或 no connect/not connected/no connection 表述，仍需工程语义核对 |

`absent` 暂不支持：本阶段没有可审计的完整检查范围与方法合同，不能将“没识别到”升级成“文档没有”。推导公式/单位转换也暂不作为原文抽取字段接收；另行设计派生合同。

`evidence` 为主锚点，沿用 structure_record_id、1-based page、block_id、quote；只有 unknown 可以为 null。`supporting_evidence` 为显式辅助锚点数组，每项在上述锚点基础上增加 `role`，可选 header、value-row、condition、footnote、identity、context。所有锚点逐个核对原文与位置，不因主锚点正确而跳过其他项。role 是声明用途，不能证明对应语义已自动识别。主/辅引文的规范空白后内容均不得为空。

v2 reviewed/validated 必须包含 review：reviewer、method、reviewer_kind（human/ai/rule）、reviewed_at（带时区 ISO date-time）。validated 仅接受声明 human 的 review；本地字符串没有身份认证，因此对外仍标记 review_authentication=unverified，不能由 AI 或 schema 校验自动升级。v1 继续只校验原 reviewer/method，不伪造时间或人审类型。

索引和 JSON export 保留全部字段状态、主辅锚点与解析后的位置/预览。已知身份不从字段覆盖矛盾的来源。context 对字段主张、状态及全部支持短引作为一个整体计预算，放不下则整组略过并在 omissions 报告，不只输出孤立值。resolve 重新核对所有锚点及源/结构/预览字节。UI 展示全部支持位置。

unknown 不参与已知值冲突比较；同实体、条件、类别的已知差异或 known/NC 差异并列返回，不自动裁决。文档修订属于出处，不放入实体比较键隔绝跨修订冲突。身份未解的 v2 主张不作为已确定实体做冲突合并。v1 标记 legacy-unspecified，不把旧字符串推断为 NC 或已知量，冲突按合同家族分开比较；v1/v2 间需显式迁移核对，不因状态版本不同捏造冲突或自动合并。

每次索引实现变更后必须重建；检索和 doctor 应拒绝版本过旧的索引。旧 annotation/gold/拓扑评分合同不变，新 field-assertions 不可拿去作为旧评分输入。

缓存字段消费前从不可变主张重新派生完整 v2 单元，核对文本、状态、身份、源、锚点和预览；损坏时拒绝并要求重建。doctor 同时检查缓存单元。该路径目前逐单元读取并校验源字节，会增加检索和 doctor 的磁盘开销；容量与延迟尚未验收，不宣称大规模性能。

复现：先加载 `scripts/project-env.ps1`，运行 `.\.venv\Scripts\python.exe scripts/verify_field_contract.py --run-dir .runtime/t01-repeat`。输入全部为合成跨页 PDF 和显式构造候选；保存 assertions/context/units、原库、备份与恢复库。目录已存在时拒绝覆盖。`node scripts/verify_field_ui.mjs` 只检查脚本化 DOM 消费，不替代真实浏览器视觉验收。

本阶段验收仅证明合同、逐锚点定位和消费一致性。999V 真引用反例、表头/错列/条件的自动语义核对、通用结构切块及真实模型准确率仍按 T02–T05 验证。
