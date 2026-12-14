# 工程证据基座 v1 使用手册

2026-12-15 M4.1-A1.5：[模块候选证据包合同](../eda/module-evidence-package-v1.md) 逐网核对精确端点和来源声明；编译入口尚不认证同修订导出，输出保持 `blocked`。两套 SHTC3 历史网表的独立来源及候选复查见 [M4.1-A1.5 反馈](../progress/2026-12-15-M4.1-A1.5-SOURCE-EVIDENCE-RECONCILIATION.md)。

2026-12-12 M2 继续接入[模型运行 CLI 与不可变归档](model-candidate-runs-v1.md)：generate/show、来源有效性检查、已存响应离线重建、pipeline-run 检索隔离及备份恢复；固定响应 HTTP 实验不构成真实模型效果验收。

2026-12-12 M2 研发中：[模型数据手册候选接口](model-datasheet-candidates-v1.md)读取不可变结构并返回待审提案；不会自动导入字段、更新索引或修改 EDA。类别、工况、冲突主张及模型运行溯源分别保留，真实模型与独立准确率仍待验证。

EDA-R20 研发中：[原生统计候选与字段绑定](native-field-bindings-v1.md)，显式计划驱动、可重算报告和字段v3候选导出，保留requires-review及未知。旧普通字段接口不自动核验原生祖先，需显式消费守卫；实际范围见 [反馈](../progress/2026-12-09-EDA-R20.md)。

EDA-R19B 新增 [可选原生统计列候选](native-stat-candidates-v1.md)：完整原表/原词/坐标、MIN/TYP 冲突拒绝、不可变 JSON 报告和原 PDF 恢复重算。当前仅结构几何，未产出语义字段；真实开发样本 27 个推断候选均需复核。见 [反馈](../progress/2026-12-09-EDA-R19B.md)。

EDA-R19 进行中：[真实手册统计列实验与接入门槛](native-stat-recovery-design.md) 已记录合并格缺口及 MIN/TYP 误归列反例。当前仅研发设计，未接入生产解析或语义字段；候选数量不构成识别准确率。见 [反馈](../progress/2026-12-09-EDA-R19.md)。

EDA-R18 新增 [JSON 数值评估计划](spice-numerical-evaluation-v1.md) 与 [不可变实验包归档/重算](spice-evaluation-evidence-v1.md)：复用 R17 原始波形，验证运行包、来源与实现身份，按显式阈值返回 pass/fail/unknown。归档恢复后重算一致，评估内容不进入资料检索；这是已见开发数据上的数值比较，模型适用性与真实工程验收仍未完成，见 [反馈](../progress/2026-12-09-EDA-R18.md)。

EDA-R17 新增 [来源绑定的 JSON 模型仿真](spice-model-simulation-v1.md)：消费不可变来源关联、生成受限模型网表、执行与恢复完整产物；真实数值实验、局限与进行中状态见 [反馈](../progress/2026-12-09-EDA-R17.md)。下述 R16 为历史关联阶段范围。

EDA-R16 新增 [原厂模型清单及证据关联](spice-model-evidence-v1.md)：复用不可变 JSON 基座保存端口、器件身份、修订、工况与未知状态；来源实验和固定模型探索已分别归档恢复。具体范围见 [反馈](../progress/2026-12-09-EDA-R16.md)。不包含生产通用模型执行器或工程验收。

EDA-R15 新增 [受限理想电路本地仿真](spice-simulation-v1.md)：版本化 JSON 请求驱动真实 ngspice 工作点/瞬态计算，保留输入、网表、波形、日志、实现身份与未知状态。独立解析对照及隔离归档恢复见 [研发反馈](../progress/2026-12-09-EDA-R15.md)。当前仅理想 R/C/独立电压源，不包含芯片模型、宿主工程或 PCB 验收。

EDA-R12 新增 [单源多负载组件端口预算](power-rails-v1.md)：显式独立实例、单组件覆盖声明、C++ 精确需求总和、未知总量与已知部分分开，以及全负载依赖归档重算。实施/验证见阶段反馈；这不证明多组件模块需求完整、真实 EDA 连线或仿真通过。

EDA-R11 新增 [电源端口证据与单对直流连接](power-connections-v1.md)：JSON profile 绑定 R6/R7 引脚、网络与原字段，C++20 核对输出包络和保证供流/最坏需求，单条不可变归档、两侧依赖和恢复重算。端口适用性仍是调用者声明；无实际 EDA 连线、多负载预算或仿真验收。

EDA-R10 新增 [需求修订、整项锁定与候选复验](requirement-changes-v1.md)：单链不可变 checkpoint、C++20 差异/锁检查、R9 候选复验、同锁内前驱核对、历史幂等及恢复重算。支持 JSON 需求整项锁，尚无实际 EDA 原工程保锁、解锁操作或物理影响传播。

EDA-R9 新增 [本地候选发现与需求初筛](component-screen-v1.md)：版本化 JSON 需求声明、自动枚举本地 R7 包、逐组件 R8/C++ 参数检查和冻结集合归档重算。无须用户在需求中给定 MPN；缺证、歧义与未实现硬要求阻止进入短名单。尚无在线社区发现、自然语言需求抽取、最终选型或锁定约束执行。

EDA-R8 新增 [证据驱动参数区间检查](range-constraints-v1.md)：版本化 JSON 将 R7 字段关联交给实际 C++20 内核，以精确十进制比较电压/电流闭区间；资格诊断、数值状态、工况声明与工程审核状态分开，归档可重算。不是自动选型、真实识别准确率或仿真验收。

M2-A 当前实现 **1.7.0**，新增 [本地语义检索](semantic-retrieval-v2.md)。以下 T05-B 描述保留其历史验收范围；T05-B 实现 **1.6.0**，见 [操作内验证复用合同](verification-scope-v1.md)。顶层读取持锁，从权威 JSON/原件重建完整单元并核对缓存，校验后才过滤；本次操作复用成功校验、Schema 字节及实际 validator，结束/异常清除，下次操作重新读取。升级后重建索引并运行 doctor。下文各阶段版本号和历史测量描述当时实现；本轮语义检索验收见 [M2-A 阶段反馈](../progress/2026-12-08-M2-A.md)，此前性能与恢复验收见 [T05-B 阶段反馈](../progress/2026-12-08-T05-B.md)。

公开检出说明：本文含原工作区的历史资料与运行路径，未公开的原件和运行材料链接不随代码迁入。当前安装、合成验证与发布范围见 [T00 基线](../development/t00-baseline.md)；JSON 权威边界见 [ADR-003](../architecture/json-foundation.md)。

整体系统的目标组成、组件/合同、论文落点与实施批次统一见 [系统详细设计](../architecture/README.md)。这些文档包含待建能力；本手册与实施审计描述当前基座实际能力。

当前新增 [T01 字段 JSON v2 合同](field-contract-v2.md)：多区域支持、known/unknown/nc、身份一致性与未认证审核声明贯通导入/索引/上下文/回链。旧 v1 不改写；下述 SHTC3 和原始测量仍为历史 v1 范围。代码升级后须重建索引并运行 doctor；v2 并未解决 T03 的通用字段语义识别。

T02 新增 [结构证据 v2](structure-evidence-v2.md)：PDF 完整文本块、完整表行组与重复表头/单位、行列坐标、未分类页上下文、跨页续表候选。新 parser 产生新结构，不改写旧对象；当前代码 1.2.0，旧索引需重建。74 项合成回归与原生长表 CLI 恢复通过，不等于真实参数识别准确率。

T03 新增 [字段语义 v3](field-semantics-v3.md)：显式表格单元绑定与值/参数/列/单位/类别/条件/身份规则，v3 明确矛盾拒绝导入；旧 v1/v2 保留并显示诊断。semantic_check 随字段输出，支持 `--filter semantic_state=rule-supported` 或 `contradicted`。rule-supported 仅有限规则支持，不能当工程验证。当前代码 1.3.0，须重建索引；原生 PDF/CLI 的 6 次预期失败和 14 次成功已验证，未执行通用模型识别。

T04 新增 [冻结评测 v2](evaluation-v2.md)：`evaluation-snapshot` 从权威资料重建完整单元并核对两路词法缓存，四项快照身份绑定语料/单元/完整载荷/配置；标签与报告及后代隔离，明确答案三态和家族划分声明。当前代码1.4.0，升级需重建索引；旧qrels须另建v2修订。

T05-A 新增 [数据手册字段候选入口](datasheet-candidates-v1.md)：`propose-fields` 从明确表头及无跨列歧义的标量单元格提出字段 v3 JSON，保留原行列、表外上下文和未知项。当前代码1.5.0，需重建索引；这是有限规则候选生产者，尚未完成通用模型识别或工业准确性验收。结构化权威采用 JSON，原 PDF/图像/完整工程原件与可重建索引的边界沿用 ADR-003。

交付日期：2026-12-08。根目录：`D:\eda agent\knowledge`。本版是贯穿资料、器件、参考电路和 EDA 工程证据的本地基础设施；不自动运行参赛 Agent 或修改原 PCB。

## 目录与权威数据

```text
knowledge/
  objects/aa/<sha256>        原始/派生文件的不可变字节；权威数据
  records/<record_id>.json   来源、内容哈希、许可、版本与派生关系；权威数据
  annotations/              可读的字段候选及旧版人工 gold；入库版本以 records 为准
  schemas/                  机器可校验的标注合同
  config/seed-sources.json   五篇论文与 SHTC3 的人工确认身份
  index/evidence.sqlite     v1 页/区域/字段索引；可删除重建
  index/kb.sqlite           兼容旧版词法索引；独立重建
  index/vectors.json        可选密集向量缓存；原向量文件亦可入不可变仓库
  .writer.lock              操作系统持有的写锁；进程退出自动释放
research/experiments/evidence-base-v1/
  bootstrap.json            六份文档的 Source/Structure/Run 记录入口
  qrels.json                开发回归问题与相关性标签，不进入索引
  retrieval-*.json           实测排序、各项分数与未标注结果比例
backups/                    本地完整备份，默认不提交 Git
```

原文件、页预览和结构化文档均是独立内容对象。结构文档通过 source_record_id/source_sha256 绑定原文，页对象通过 preview_record_id 绑定原图。记录身份由规范 JSON 的 SHA-256 确定；导入时间不影响身份。相同字节的对象可复用，不覆盖旧记录。

## 立即使用

从项目根目录运行：

```powershell
python scripts/evidence_base.py doctor
python scripts/evidence_server.py --port 8765
```

浏览器打开 `http://127.0.0.1:8765`。输入检索词，可增加完整 MPN 精确过滤；点击结果查看原始 PDF、PDF 物理页码、坐标和红框。物理页码从 1 开始，可能与论文印刷页码不同。服务只监听本机，界面只读；停止服务用 Ctrl+C。

命令行：

```powershell
python scripts/evidence_base.py search "decoupling capacitor close sensor" --filter mpn=SHTC3-TR-2.5KS
python scripts/evidence_base.py search "BEIR annotation selection bias"
python scripts/evidence_base.py fields --filter mpn=SHTC3-TR-2.5KS --filter category=recommended
python scripts/evidence_base.py fields --filter mpn=SHTC3-TR-2.5KS --filter field=pin_name --filter pin=2
python scripts/evidence_base.py conflicts
python scripts/evidence_base.py context "SHTC3 decoupling capacitor" --filter mpn=SHTC3-TR-2.5KS --budget 6000
python scripts/evidence_base.py resolve <chunk_id>
```

`context` 的预算单位是字符，不是 token。按排名选取完整单元，每一支持源页最多两个单元；字段/表格组超预算或任一支持页超限时整组省略并记录 omissions。T02 不再任意截断 PDF 文本块或表行：每个表行组重复完整表头/单位并带页上下文；表头未知时保留整表。页上下文未语义分类，跨页关系是候选，不能声称所有条件都已正确关联。上下文带 E1/E2 引用 ID、原文哈希和位置；资料文本始终视为数据。没有可装包证据时返回 insufficient-evidence；这不是已经校准的智能拒答策略。M2-A 起 context 可通过 --query-vector 与 --mode 接入同一编码器的查询向量，见语义合同。

## 导入新资料

```powershell
python scripts/kb.py ingest path/to/datasheet.pdf --uri "https://manufacturer.example/datasheet.pdf" --kind datasheet --metadata-file path/to/identity.json
python scripts/evidence_base.py parse-pdf <刚返回的record_id>
python scripts/evidence_base.py index
python scripts/evidence_base.py doctor
```

`identity.json` 示例：

```json
{"title":"器件手册","manufacturer":"制造商","mpn":"完整订购料号","package":"确切封装","revision":"手册修订号","language":"en","document_type":"datasheet"}
```

这里的身份由人或独立程序确认，不根据文件名猜测。未知元数据保持缺失，不填写虚构料号。新修订沿用相同 source_uri/kind，或用 `--supersedes <旧record_id>` 显式替换旧别名。新索引排除旧版本及其派生后代，历史记录仍可按 ID 回查。修改入库数据后索引会过期；v1 默认拒绝使用过期索引，须重建。

PDF 解析保留文本行、原始页坐标、图片区域、检测表格行/单元格和每页预览。扫描页没有文本时写 OCR_REQUIRED；表格解析失败保留错误。页预览包含 PDF 的矢量电路图，但不自动理解导线拓扑。正常完成与失败处理均保存 pipeline-run，带版本、配置及错误。

## 字段、引脚与冲突

新字段采用 [field-assertions.schema.json](../../knowledge/schemas/field-assertions.schema.json)，可参考 [SHTC3 页区域字段](../../knowledge/annotations/shtc3-page-fields.json)。每个字段指定完整器件/封装、字段类别、值、单位、条件、来源结构记录、页码、块 ID 与原文短引。

```powershell
python scripts/evidence_base.py import-assertions path/to/fields.json
python scripts/evidence_base.py index
```

导入拒绝不存在的页/块以及不出现在该块里的引文。旧 v1/v2 按原合同归档，T03 新增数值缺证诊断但不改写旧字段；出现数值仍需复查。v3 可按显式绑定检查原表单元、统计列、单位和有限类别/条件；错误拒绝，无法理解则复查。具体边界见字段语义 v3。所有历史 SHTC3 样例仍是 extracted，字段值、引脚名和引用位置来自显式样例，不是通用 AI 识别结果。reviewed/validated 本地声明没有身份认证签名，不能当组织审批系统。

推荐上限 3.6 V 与绝对极限 4 V 分开存储；不同条件不自动合并。相同 entity/field/category/conditions 的不同值进入冲突列表，不根据置信分数自动覆盖。当前冲突只做严格键比较，尚不处理“3.3 V = 3300 mV”与自然语言条件同义；这些情况仍需显式规范化和核对。

旧版人工 gold、拓扑和 pin-pad 标注继续使用：

```powershell
python scripts/validate_annotation.py knowledge/annotations/shtc3-gold.json
python scripts/score_annotation.py knowledge/annotations/shtc3-gold.json path/to/prediction.json --output path/to/score.json
```

## 密集向量接口

默认已运行的是 BM25 + 字符三元组两路词法检索，以 RRF 融合，精确字段在排序前过滤。字符三元组改善拼写/子串候选，不等同预训练语义向量。排序分数不是概率。

本版支持外部编码器导出真实向量，再做独立的余弦召回与 RRF；没有下载模型或调用付费 API。先导出冻结检索单元：

```powershell
python scripts/evidence_base.py export-units --output artifacts/units.json
python scripts/evidence_base.py import-vectors artifacts/vectors.json
python scripts/evidence_base.py search "query" --query-vector artifacts/query-vector.json
```

向量合同：

```json
{"corpus_id":"来自导出索引","units_id":"来自导出索引","model":"实际模型名","model_revision":"冻结模型修订","dimension":768,"vectors":[{"chunk_id":"已存在的检索单元ID","vector":[0.1,0.2]}]}
```

以上仅示意格式，实际数组长度必须等于 dimension。查询向量格式为 `{"model":"同一模型","model_revision":"同一修订","vector":[...]}`。校验维数、有限数、非零范数、重复/未知 chunk_id、语料快照和切块集合；部分向量覆盖率单独报告。向量缓存丢失时从不可变向量记录恢复再 import。当前余弦计算是线性扫描，没有 ANN，不能把它的容量描述成百万级向量服务。

## 工程快照与恢复

### 摄取完整的嘉立创 EDA 专业版工程

对立创开源社区或用户提供的完整 `.eprj3` 文件夹，优先使用项目摄取入口。它会校验唯一 manifest、完整文件清单、来源和许可证，将字节快照写入不可变基座，并在 D/F 盘指定位置生成 `project-intake-v1` JSON 收据。请先从嘉立创 EDA 专业版保存并导出完整工程目录；不要只给 `.eprj3` manifest。来源许可证无法确认时明确写 `unknown`，不要根据平台或文件名猜测。

在 no-profile PowerShell 中执行，并先加载项目环境，确保临时目录和缓存留在 D 盘：

```powershell
Set-Location 'D:\eda agent'
. .\scripts\project-env.ps1
python scripts/project_intake.py 'D:\eda-projects\完整工程目录' `
  --knowledge-root 'D:\eda agent\knowledge' `
  --uri 'https://oshwhub.com/你的项目页面' `
  --license unknown `
  --retrieval downloaded `
  --output 'D:\eda agent\artifacts\project-intake\电源工程.json'
```

`--retrieval` 可填 `user-supplied`、`local-copy`、`downloaded` 或 `unknown`；`--source-revision` 和 `--published-at` 只在来源确实提供时填写。输出必须位于 D/F 盘，且不能放在源工程目录内或覆盖已有收据。脚本会拒绝工程目录变化、符号链接和多个/缺失 `.eprj3` manifest。生成的 `four_layer_state` 仍为 `unknown`，直到嘉立创宿主独立读取层叠；快照成功只证明字节和来源可追溯，不证明工程连通、DRC、模块识别或功能正确。

适配器产生 `source-project-cli.js` 只读工程观察后，用 `scripts/bind_project_observation.py` 将观察报告的完整 `inventory` 与 intake 快照逐文件对账，生成 `project-observation-binding-v1`。绑定失败时不得继续做模块提取；绑定成功也只证明观察对应同一快照，不等于宿主、电气、DRC 或四层验证通过。

低层 `snapshot-project` 仍可用于仅归档工程字节的兼容场景；它不会生成上述摄取收据。完成导入后如需检索工程文本，依旧按下方步骤重建索引并运行 `doctor`。

```powershell
python scripts/evidence_base.py snapshot-project path/to/完整工程目录 --uri project://my-board
python scripts/evidence_base.py index
python scripts/evidence_base.py backup backups/evidence-20261208.zip
python scripts/evidence_base.py restore backups/evidence-20261208.zip D:/eda-restored
python scripts/evidence_base.py --root D:/eda-restored index
python scripts/evidence_base.py --root D:/eda-restored doctor
```

EPRJ3 快照保存入口文件及全部兄弟目录文件，附逐文件哈希清单；不会只备份 `.eprj3` 清单。该操作证明字节保存，不证明网表/DRC/功能正确。工程应先在 EDA 保存，快照过程中变化会拒绝本次导入。

备份包括 objects/records/配置/标注/派生说明，排除可重建索引与写锁；ZIP 含逐文件 SHA-256 清单。恢复只写全新目录，校验清单与所有源记录，拒绝重复成员、越界路径与损坏字节。SHA-256 可检测损坏，不提供备份发布者身份认证。生产环境的异机备份和密钥签名仍需部署。

## 运行评测

```powershell
python -m unittest discover -s tests -v
python scripts/evidence_regression.py
python scripts/evidence_base.py evaluate path/to/frozen-qrels.json --k 5 --mode bm25 --output artifacts/bm25.json
python scripts/evidence_base.py evaluate path/to/frozen-qrels.json --k 5 --mode hybrid --output artifacts/hybrid.json
```

分别报告 Recall@k、MRR@k、nDCG@k、Holes@k、每条查询排序与延迟。v2 qrels 必须绑定 corpus_id、units_id、units_content_id、config_id及家族划分；不存在/过滤器排除的ID会拒绝。空标签保持unjudged，声明无答案另计，不伪造Recall分母。开发回归标签不进入检索索引，尚未形成多标注者盲审的测试集。中文跨语言召回、OCR、字段语义、引用支持、电路连通和回答质量必须另行评测。

历史 v1 回归中的“绑定 chunk_id”仅指标签引用的 ID 必须存在，未强制绑定整个 units_id/config_id；当前 T04 v2 已补四项冻结绑定。历史两条负例仅验证不存在的料号/错误封装过滤为空，不代表语义拒答能力。五篇论文的历史实施审计见 [论文实施审计](paper-implementation-audit-20261208.md)，后续增量以各阶段合同与反馈为准。

## 部署边界

本地单用户、单写者、多短读者；操作系统锁覆盖写入与索引构建。大文件原始导入采用流式复制；PDF 渲染/解析与向量文件仍有内存和耗时限制。未做断电设备测试、跨机器并发、网络文件系统锁、海量数据压力或多租户认证验收。可用 [架构要求](architecture.md) 作为后续工业部署的门槛；本版不宣称通过任何工业认证。

M2-B1 新增 [多通道候选池与相关性评审](retrieval-pool-v1.md)。使用独立 retrieval_pool.py CLI，复用当前1.7.0索引和冻结合同；不改索引配置、不要求重新编码。真实待审池是标注准备，未产生新准确率。

EDA-R6 新增 [模块候选证据 JSON](enet-module-candidate-v1.md)：显式器件子图、完整导出边界、不可变归档与精确查询。非事务导入失败及历史恢复规则见合同；自动模块识别与工程验证仍待完成。

EDA-R7 新增 [模块与手册字段证据关联](module-evidence-v1.md)：显式组件/引脚→字段v2/v3，原文支持、工况、语义诊断、未知/冲突及许可保留；默认检查多来源依赖有效性。尚无自动发现、工况兼容判断或工程验收。

EDA-R21 已完成字段血缘消费迁移：[原生血缘字段 v4](native-fields-v4.md) 把来源绑定报告纳入字段父链，贯通标准导入、索引、检索上下文、模块证据与参数资格消费。实测范围和限制见 [阶段反馈](../progress/2026-12-09-EDA-R21.md)。
