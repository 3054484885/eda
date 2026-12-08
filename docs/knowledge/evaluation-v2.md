# T04 冻结检索评测合同

日期：2026-12-08。状态：有限冻结合同与合成CLI验收完成；真实独立标注与检索效果仍待T05/M2。权威载荷为 [evaluation-dataset-v2.schema.json](../../knowledge/schemas/evaluation-dataset-v2.schema.json)。root 负责提供者与CLI，消费者为离线评测、阶段报告及后续真实数据手册实验；本轮不接模型/EDA。

## 输入与边界

`evaluation-snapshot --output <file>`读取完整索引、验证来源与缓存，从不可变active语料重新派生完整单元集合，与缓存和两路词法通道内容比较，再输出 snapshot 与可标注单元清单。doctor复用该校验，缓存删除后自行重算元数据仍不能通过。snapshot固定 corpus_id、units_id、units_content_id 和 config_id；units_content_id包含完整载荷，避免只核对chunk ID而漏掉字段支持或元数据变化。config_id绑定检索/切块/语义/评测实现、Schema与SQLite版本。冻结时间不进入这些身份。重建相同输入应保持这些身份与排序一致。

`evaluate <dataset> --output <report>`仅接受v2；旧版仅corpus_id标签必须另存新修订，补齐快照、分组与标签来源，禁止自动把旧结果改名新评测。先校验Schema、快照、分组、qrels与过滤器，后检索。整个过程持有现有写锁，防止语料或索引在查询间切换；并发容量未验收。

partition为同一语料的完整家族计划，包含plan_id及families（family_id、development/heldout、source_record_ids）。每个被索引来源必须且只能属于一个家族，家族ID唯一；查询显式family_ids与数据集split一致，正相关qrels须来自这些家族；冻结语料内其他家族可标0，所有qrels均须符合过滤器。检索仍面对整个冻结语料，其他家族可作干扰项。家族关系是外部提供的声明，不自动证明文档无复制或芯片无近亲。跨实验比较必须核对partition哈希；不能换划分后继续称同一留出。

heldout且tuned_on=true直接拒绝。split与标签方法均按声明输出，永不自动认证blind。标签来源保留procedure、limitations、revision_note与parent_dataset_sha256；后者是父版本内容哈希引用，当前不认证作者身份或父链真实性。补标必须新文件/新记录，不覆盖旧对象；采用模型结果调参后应另建开发修订与新留出材料。

## 查询与指标

每题明确answerability.state与rationale：answerable必须至少一个正相关标签；unanswerable不得有正标签，但只是有说明的无答案声明；unjudged表示未确认答案存在性，只允许空/全0标签；有正标签必须改为answerable，不把空qrels自动当无答案。等级0至3，bool不接受。查询ID唯一，完全相同的文本/过滤器不得重复加权。

Recall/MRR/nDCG仅在有正标签题上计算，分母是已标相关单元，必须标作label-relative；Holes统计返回结果未判比例。分别输出有答案、声明无答案、未判断题数和逐题返回情况。对未判断题与无答案题的Recall留null；返回候选不等于生成错误回答、无返回也不证明安全拒答。不报告校准拒答准确率。

报告schema_version=2，保留数据集/划分/配置哈希、k/mode、逐题ID/排序/标签覆盖和环境。原始标签、补标与报告若归档，只用retrieval-qrels/retrieval-evaluation/evaluation-report排除类别；完整索引与legacy词法检索都不得召回这些内容及其所有派生后代；这些记录的supersedes也不参与正常资料的可见性计算。加入它们不能改变语料快照。

## 失败与验收

计划反例：旧格式、旧配置、错units或内容哈希、重复query/family/source、跨split引用、遗漏家族、过滤器排除的qrels、越界等级/NaN/bool、heldout调参、把空标签当无答案、标签/报告串入检索。实际CLI还需验证重建、归档排除、备份恢复与报告可重算。合成验证不替代BEIR独立标注、未判结果补标或真实检索准确率。

研究关系：BEIR提醒异质评测、标注池偏差；本合同的快照/哈希/家族计划是工程实现，论文不保证其效果。MuaLLM真实语义检索与Lost in the Middle位置实验仍待后续验证。

## 当前复现入口与适用限制

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/evidence_base.py index
.\.venv\Scripts\python.exe scripts/evidence_base.py evaluation-snapshot --output .runtime/frozen-inputs.json
# 按JSON Schema另建标签修订，不能把合成样例当真实数据金标准。
.\.venv\Scripts\python.exe scripts/evidence_base.py evaluate .runtime/dataset-v2.json --mode bm25 --output .runtime/bm25-report.json
.\.venv\Scripts\python.exe scripts/evidence_base.py evaluate .runtime/dataset-v2.json --mode hybrid --output .runtime/hybrid-report.json
.\.venv\Scripts\python.exe scripts/evidence_base.py doctor
# 使用不存在的运行目录复现完整合成链。
.\.venv\Scripts\python.exe scripts/verify_retrieval_evaluation.py --run-dir .runtime/t04-reproduce
```

当前版本1.4.0。旧索引需重建；旧标签不能仅换schema_version，需另存新修订补齐冻结与划分声明。CLI失败不写成功报告；原有权威对象不改写。冻结读取完整语料并持有写锁，重建校验增加IO与等待，尚未测目标规模性能。源码字节、SQLite或Schema变化会改变config_id；跨运行环境的比较需明确新配置，不能当原快照复现。当前evaluate支持BM25/字符三元组词法融合，尚未接入查询向量、重排或生成回答。parent_dataset_sha256和划分来源是可追溯声明，未实现独立签名、家族去重认证或外部标注平台。

M2-A 已将查询向量接入 evaluate，见 [语义合同](semantic-retrieval-v2.md)。M2-B1 补充 [多通道候选池/双审裁决工具](retrieval-pool-v1.md)，最终仍导出本v2合同；未判不转负，无正相关不宣称语料无答案。以上历史1.4.0限制按阶段理解，真实独立标签仍待执行。
