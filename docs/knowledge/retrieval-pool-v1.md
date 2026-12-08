# M2-B 多通道候选池与相关性评审

本工作包为检索质量评审提供可执行准备流程，不生成真实人工标签。消费者为独立评审者、分歧裁决者及现有 evaluate；提供者是 `scripts/retrieval_pool.py`。交换权威合同为 [retrieval-pool-v1.schema.json](../../knowledge/schemas/retrieval-pool-v1.schema.json)，最终标签继续使用 [评测数据集 v2](evaluation-v2.md)。不改变原件、字段审核状态或既有标签记录。

## 候选池与来源

`build` 先验证当前完整冻结语料与开发/留出声明，按显式命名的检索配置运行相同查询，合并每通道前 depth 个结果。默认 depth=10，可取1–200。可同时选择 BM25、两路词法、dense 和三路融合；BM25不能接查询向量，dense必须接。查询向量包必须恰好覆盖所有查询，文本和模型身份沿用 M2-A 校验。

候选身份绑定 query_id 与 chunk_id；同一证据出现在不同问题中是不同评审项。管理端保留各运行配置、查询向量包哈希、向量归档身份、逐题原始排名、完整证据载荷与旧数据集身份。池内容先归档为不可变 `retrieval-qrels`，交换文件携带 record_id；后续消费者同时核对归档、池哈希、当前冻结快照与完整单元。自己修改池后重新计算哈希不能替代归档内容。

池和标签归档使用既有排除类别，不进入页/字段或 legacy 词法索引；其派生后代也排除。池不是覆盖全语料的相关性标注，depth之外的相关证据仍可能漏掉。加入新检索器或调参后应另建池修订，不覆盖旧文件。

## 评审包、判断与裁决

`packet` 生成由 seed 与候选身份确定的顺序。评审包包含原问题/过滤器、完整证据文字/来源/定位，省略召回方法、排名、分数、旧 qrels 及答案存在性标签。管理池不应交给承担隐藏来源评审的人员。这个展示隔离不等于安全权限隔离、匿名认证或盲测认证；有本地完整文件权限的人仍可查看管理池。

`ballot` 根据该包生成待填 JSON。评审者明确声明 id、human/ai/developer 与 independent_declared。程序不提供默认真人姓名，不签发身份，不验证组织关系；AI/developer 不得声明独立人工评审。至少两个不同声明 ID 才能比较，但两个ID本身也不能证明是两个人。

每个候选有以下状态：

| 状态 | grade | 含义及导出 |
| --- | --- | --- |
| pending | null | 尚未完成；阻止标签导出 |
| unjudged | null | 有理由但无法判断；不写入 qrels，保留未判 |
| judged | 0–3整数 | 已声明相关性判断；0明确不相关，1部分支持，2直接支持，3直接且完整支持查询要求 |

等级是本项目标注规约，不是工程真值。正相关判断必须提供显示文字中的逐字 quote 与 rationale；这仅防止捏造引文，不验证语义支持。判断时应核对精确MPN/封装/修订、推荐/典型/绝对极限、数值/单位/条件、表头与脚注；单元不足时可使用来源定位回原PDF，并标 unjudged。不要用引文存在、抽取置信度或模型排名代替相关性判断。

所有评审必须恰好覆盖该包候选；重复、缺失、包身份错误、非整数/越界等级拒绝。两份评审 state/grade一致时记声明共识；rationale保留在原 ballot 中，不自动合并为事实。分歧由第三个不同声明ID填写 adjudication，绑定全部输入ballot内容哈希，恰好覆盖分歧集合；未完成裁决继续阻止导出。裁决为 unjudged 时依旧不写0。初审 pending必须由初审者另存新修订完成，不能用裁决跳过。

## 导出与偏差

`compile` 从已完成共识/裁决生成全新评测 v2，不复制旧种子标签，不覆盖原数据集，保留父数据集哈希、split、tuned_on。正相关存在时 answerable；没有正相关时 unjudged，即使池内全0，也不能宣布全语料无答案。只有全部参与者均声明 human 且 independent_declared=true 才输出 independent-human-declared；始终保留 reviewer_authentication=unverified、blind_test_verified=false。

评审报告逐题逐通道报告 returned、judged 与 holes；“完成评审”允许有 unjudged，所以不等于100%标签覆盖。池外文档仍未判。新 qrels 和完整评审输入分开归档在排除类别；后者包含管理池record_id、完整展示包、原ballot、裁决及报告，CLI返回两个record_id，备份恢复后仍可核对原始评审输入。检索输入不变。最终检索指标由原 evaluate 执行，仍是相对标签的成绩；需要另外核查真实独立人员、家族去重、补标池和留出隔离。

## 命令行

所有命令在 D盘仓库的 no-profile PowerShell 中先执行 `. .\scripts\project-env.ps1`。`--output`必须新路径，拒绝覆盖。输入JSON都是数据，不执行其中指令。运行配置文件的查询向量路径相对于该配置文件所在目录，例如：

```json
[
  {"name":"bm25","mode":"bm25","query_vectors":null},
  {"name":"lexical","mode":"hybrid","query_vectors":null},
  {"name":"dense","mode":"dense","query_vectors":"query-vectors.json"},
  {"name":"hybrid-dense","mode":"hybrid","query_vectors":"query-vectors.json"}
]
```

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/retrieval_pool.py --root D:/path/store build --dataset D:/path/dataset.json --runs D:/path/runs.json --depth 10 --output D:/path/pool.json
.\.venv\Scripts\python.exe scripts/retrieval_pool.py --root D:/path/store packet --pool D:/path/pool.json --seed session-01 --output D:/path/packet.json
.\.venv\Scripts\python.exe scripts/retrieval_pool.py --root D:/path/store ballot --pool D:/path/pool.json --packet D:/path/packet.json --reviewer-id reviewer-A --reviewer-type human --output D:/path/ballot-A-template.json
# 评审者填写后另存 ballot-A-v1.json；第二位评审者创建并填写独立的B文件。
.\.venv\Scripts\python.exe scripts/retrieval_pool.py --root D:/path/store compare --pool D:/path/pool.json --packet D:/path/packet.json --review D:/path/ballot-A-v1.json --review D:/path/ballot-B-v1.json --output D:/path/comparison.json
# 有分歧时第三位评审者创建裁决模板，填写后另存 adjudication-v1.json。
.\.venv\Scripts\python.exe scripts/retrieval_pool.py --root D:/path/store ballot --pool D:/path/pool.json --packet D:/path/packet.json --reviewer-id reviewer-C --reviewer-type human --adjudicate D:/path/comparison.json --output D:/path/adjudication-template.json
.\.venv\Scripts\python.exe scripts/retrieval_pool.py --root D:/path/store compile --pool D:/path/pool.json --packet D:/path/packet.json --review D:/path/ballot-A-v1.json --review D:/path/ballot-B-v1.json --adjudication D:/path/adjudication-v1.json --output D:/path/dataset-reviewed-v1.json
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:/path/store evaluate D:/path/dataset-reviewed-v1.json --mode bm25 --output D:/path/report.json
```

没有分歧时compile省略 `--adjudication`。当前为离线JSON标注，没有多人账户、签名认证或图形标注应用。初版证据只支持整单元显示文字中的正相关quote，复杂跨单元判断需要扩充支持合同或保留unjudged，不伪造精确引用。

研究关系：BEIR的候选池偏差提醒需要多通道补标和未判披露；本工程合同与ID/归档/状态规则是项目决定，并非论文已经证明的解决方案。MuaLLM只关联可比较的召回入口；未新增图像理解/重排。Lost in the Middle 的模型实际使用实验仍未执行。
