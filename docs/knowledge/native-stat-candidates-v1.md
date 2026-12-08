# 原生 PDF 统计列几何候选 v1

日期：2026-12-09。适用 Python 证据提取层，作为 M2 的有限原生表格适配。消费的是原 PDF 和已有结构 v2；输出版本化 JSON，**不输出字段 v3、参数真值或选型结论**。此实现接续 [R19 实验与反例](native-stat-recovery-design.md)，默认 `parse-pdf` / `propose-fields` 行为不变。

## 合同与消费者

权威机器合同为 [单表几何 JSON Schema](../../knowledge/schemas/native-stat-geometry-v1.schema.json) 和 [来源绑定报告 JSON Schema](../../knowledge/schemas/native-stat-proposal-v1.schema.json)。Python 生产者与归档回读消费者均验证同一合同；后续 AI/人工审阅可读报告，不能直接把它作为已知设计参数。

每表完整保存原表、相交原生词、词 bbox、原生 block/line/word ID、提取字符串及 UTF-8 hex。每行保存原格、原词、未分配词和拒绝原因。统计列词法值保存为字符串，避免 JSON 浮点改写精度；这里的 UTF-8 不是原 PDF 字形流字节。

候选报告绑定源/结构记录 ID 与字节哈希、Python 生产/几何实现和两个 Schema 的哈希、存储读取实现哈希、实际 PyMuPDF 版本与预算。生成时要求 PDF 页数、旋转、尺寸、坐标约定以及结构记录的 PyMuPDF 版本一致。它核对既有结构与原件的身份，不重新证明原结构的表格检测正确。

## 边界与拒绝行为

仅识别精确大写 `MIN MAX UNIT` 或 `MIN TYP MAX UNIT` 的唯一简单同行表头。小写/混合大小写表头当前 unsupported，以 `unknown` 表示；不能据此认为文档没有参数。以完整表头词框间隙中点提出列边界，不拆分跨界词，不用数字顺序补列。

| 状态或字段 | 含义 |
| --- | --- |
| `candidate-geometry-only` | 表有可处理的唯一简单表头；不代表每行可提取 |
| 列 `candidate` | 统计值列为一个完整 ASCII 标量词；UNIT 列为一个 ASCII 词，量纲未解释。词在推断区域内唯一归行/列，仅词法几何候选 |
| `grid-consistent` | 完整唯一表头归格、相邻原格连续，当前行原格横界对齐，且原格/推断归属无冲突；仍是解析器内部一致性 |
| `inferred-unverified` | 原格缺失、合并或不可靠，不能提供上述一致性支持；推断结果必须复核 |
| 列 `unknown` | 空白、多词、多行、非标量、Unicode 未解释、跨界、归属不唯一、纵向合并或原网格冲突等，词法值为 null |

原网格与推断发生归属冲突，整行 unknown，不能将 MIN 改成 TYP 候选。空白不补零，参数、单位、条件不向下填充，`parameter_role` 始终 unknown，`engineering` 始终 unverified。推荐/典型/绝对极限类别、精确器件/封装/修订及脚注仍需另行识别和绑定。单位列只是词法候选，不能据此认为量纲已解释；含 Unicode 的单位和负号保留原文并返回 unknown，不静默规范化。

输入有页、表、行、列、词数、字节、深度及有限坐标预算；重复 native word 身份、布尔坐标和非有限值拒绝。顶层预算为 32 MiB PDF、32 MiB 结构、64 MiB 报告、200 页、2000 表、每页 20000 词、总 500000 词；核心单表另限 16 MiB JSON、512 行、128 列。PyMuPDF 读取后的计数限制不是原生解析器进程的时间/内存隔离；没有 OS 沙箱或扫描 OCR。

机器合同同时检查状态关联：unknown 列不能携带词法值，candidate 必须对应唯一原词、空拒绝原因及明确归属依据；顶层 unknown 不能混带候选表头/行。原行、原格、行跨度、列集合、原词集合和报告计数必须互相一致，原格不能越出表框。结构有效与这些内部关联检查仍不证明统计归属的工程正确性；归档消费者继续从原件重算，不只信任一个有效 JSON。

## 运行、归档与回读

从仓库根目录、无 profile PowerShell 执行，先加载项目环境以保持临时文件和缓存位于 D 盘：

```powershell
. ./scripts/project-env.ps1
.\.venv\Scripts\python.exe scripts/native_stat_candidates.py --root D:/your-store/knowledge propose <structure-record-id> --output D:/your-run/proposal.json
.\.venv\Scripts\python.exe scripts/native_stat_candidates.py --root D:/your-store/knowledge show <run-record-id>
```

命令中的路径和 ID 是占位符，替换后执行。输出文件必须是仓库外的新文件，不覆盖既有文件。报告以不可变 `pipeline-run` 归档，父记录是原结构，继承许可；回读同时核对 run→structure→source 的许可元数据一致性，不能把 unknown 换成 CC0。此检查不是法律授权认证。

`show` 从权威源 PDF 重新提词并重算整份报告，核对完整输出和实现身份；仅重新归档一份改值报告、改计数或换实现不能冒称恢复成功。默认拒绝过期来源/结构，`show --allow-historical` 可读取明确历史修订，仍需同版本重算；该参数不使旧记录恢复为当前设计依据。

归档与重算在库锁下进行。归档先于文件导出；导出 I/O 失败可能留下有效的不可变 run，内容重试幂等。重复获取库锁的问题已在开发测试中修复，持锁写入使用现有内部写入口。报告不会进入参数检索，原结构和已有字段不被修改；新增报告不要求重建资料索引。真实验证仍重建索引并运行 doctor，核对完整检索快照不变。

## 已执行验证与局限

私有真实协议使用已见过的 LM317 开发文档，在全新隔离库归档、重算、恢复及回链。最终范围与测试数以 [R19B 反馈](../progress/2026-12-09-EDA-R19B.md) 和公开摘要为准，许可原 PDF/页图/完整输出留在 D 盘私有 runtime。当前实验 53 表选中 3 表，27 个统计格几何候选、61 个 unknown；27 个均为 inferred-unverified，**没有新增语义字段**。

论文落点仍为 DocEDA 的表示分层、Hardware Descriptions 的适配方向与 MuaLLM 的原证据回链。中点法和冲突守卫是工程规则，不是论文证明；BEIR 独立标注和 Lost in the Middle 模型使用实验本次未新增。后续要在有出处的参数/条件/单位绑定和文档家族隔离样本上验收，不能用候选数量或单元测试代替准确率。
