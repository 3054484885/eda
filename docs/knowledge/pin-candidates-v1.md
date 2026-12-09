# 原生引脚表候选 v1

EDA-R29：生产者为 `scripts/pin_candidates.py`，消费者复用字段导入、fields/resolve/context 与后续模块证据接口。字段机器合同继续使用 `knowledge/schemas/field-assertions-v2.schema.json`；运行报告另用 `pin-proposal-v1.schema.json`，不修改数值候选合同。

此入口是有限规则适配器，不调用 LLM 或 OCR。它消费已绑定原 PDF 的结构记录，识别唯一的 Pin/Pin number 与 Name/Pin name/Symbol 列以及白名单辅助列。表头须来自表内首行，脚号/名称格必须在表内、边界对应、横向不重叠、同行等高，且不与其他行纵向重叠。外部表头、多个封装脚号列、未知正文列、脚号列表/范围、合并歧义不猜测修复。

仅当未知辅助列是完整表高的一个独立格、后续行该列值与几何均为空且与其他列横向无重叠，才保留为未解释 sidecar 上下文。表头短引包含该格原文并给出诊断；不能据此声称识别了封装图、图中文字或物理方向。该边界来自已见 SHTC3 开发版式，须用其他厂商留出资料另验泛化。

脚号仅接受原始十进制或大写网格字符串，如 `01`、`A1`，不转整数、不去空白、不推断 EP 编号。任何不支持脚号都会扣留整张已识别表的候选，避免 `1,2 → VIN` 与 `1 → EN` 的冲突被忽略。所有已识别表中的有效单脚号在名字和几何检查前计数，重复时扣留全部同号候选，即使名称相同。没有对未识别表或跨封装语义进行完整冲突证明，也不证明全部引脚已覆盖。

字段为 `category: pin`、`field: pin_name`、`entity.pin` 精确字符串，保留来源 MPN/package/revision；缺身份为 null，不从家族补猜。已知名称的 `unit` 为空字符串，表示无量纲文本；`NC` 仅为 known 的字面名称，不赋予 nc 连接状态。其他列逐格存为 raw_column，完整行作为主锚点，表头和表外页上下文作为辅助锚点。未请求的失败项出现在报告诊断；显式请求但无法无歧义提取的脚为 unknown/null，不表示不存在或不连接。

全部结果为 extracted。字段 v2 没有数值表格 v3 的 semantic_binding，因此现有消费者给出 requires-review 或 unknown，不提升为工程验证。运行报告保存实现/结构规则/字段 Schema 哈希、原始来源/结构身份、候选载荷身份和诊断；`pipeline-run` 不进入资料检索。候选字段须显式 import-assertions 才入库，按既有不可变记录规则产生新修订。

从 D 盘工作树执行，先加载环境：

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:/eda-agent-data/store propose-pins <structure_record_id> --output D:/eda-agent-data/run/pins.json --report D:/eda-agent-data/run/report.json --requested-pin 01
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:/eda-agent-data/store import-assertions D:/eda-agent-data/run/pins.json
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:/eda-agent-data/store index
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:/eda-agent-data/store doctor
```

输出必须是库外两个不同的新路径，Windows 下存储与输出强制 D 盘；不覆盖已有文件。两个文件不是事务：报告先入库后输出，文件竞争/磁盘故障可能留下运行记录、第一输出或不完整文件。失败后先查看残留，再选新路径重试，不把失败等同回滚或候选已入库。unsupported 时只输出报告，不生成空成功字段文件。备份不包含索引，恢复后必须重建再检索。

复现实验：`scripts/verify_pin_candidates.py --run-dir .runtime/eda-r29-repeat`。它生成原生线框 PDF，经实际解析和 CLI 完成候选、字段入库、四个回链、doctor、备份恢复、重建及结果/记录字节/候选重算比较。真实已见手册在隔离库验证，原权威记录不改写；摘要与测试状态见阶段反馈。没有独立人工标注、误接受率、跨厂商泛化或真实电源选型/EDA工程验证。

论文关系：沿用已有 P1/P5 的结构、字段与出处分层，P2 的回原证据方向；精确脚号语法、几何拒绝、sidecar 条件及整表扣留均为本项目工程策略。此次不是论文算法复现，也没有新增 P3 独立检索标签或 P4 上下文位置实验。
