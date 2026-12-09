# 显式范围的引脚功能段落候选 v1

EDA-R43 将真实电源手册中的段落说明保存为可回链 JSON 候选。入口为 `scripts/pin_function_paragraphs.py`，合同为 `knowledge/schemas/pin-function-paragraph-v1.schema.json`。本组件属于 M2 文档理解、E02 字段/身份支持的开发增量，不关闭通用识别或工程设计验收。

调用者明确选择一个物理页及文本为 `PIN FUNCTIONS` 的标题块。程序仅在标题下方识别大写名称、可选括号限定语和冒号前缀；保留该页全部原始文本块、顺序、坐标、引用及未解释续段。没有自动找章节、跨栏拼接、语义判断或型号筛选。重复名称逐条扣留，不自动合并。

所有 `number` 均为 null，`pin_numbers=not-extracted`、`applicability=not-evaluated`、`completeness=not-proven`、`design_use=not-authorized`。名称为 NC 或描述含 no connect 都不会变成连接许可。元数据中的家族不替代具体 MPN、封装和修订；原始限定语也不等于适用性已确定。

## 使用

在 D 盘准备请求 JSON（页号为 PDF 物理页，从 1 开始；块 ID 来自对应结构记录）：

```json
{"schema_version":1,"page":11,"heading_block_id":"p11-text4"}
```

在无 profile 的 PowerShell 中从仓库根目录执行，替换示例 ID 和路径：

```powershell
. ./scripts/project-env.ps1
python scripts/pin_function_paragraphs.py --root D:/data/store derive --structure STRUCTURE_ID --request D:/data/request.json
python scripts/pin_function_paragraphs.py --root D:/data/store resolve --record REPORT_ID --out D:/data/report-new.json
python scripts/pin_function_paragraphs.py --root D:/data/store query --record REPORT_ID --name SYNC --out D:/data/sync-new.json
```

derive 经现有入口保存不可变 pipeline-run；报告不进入资料搜索索引。resolve 核对父记录、活跃/评测祖先、合同与当前完整重放。query 使用精确且区分大小写的名称，返回匹配条目和整页上下文；空匹配不证明该器件没有这个引脚。输出必须是知识库外 D 盘新文件，已有输出不覆盖。实现或合同改变会使旧报告不能通过当前重放，应产生新派生记录而非修改旧记录。

## 真实开发实验

冻结 ADI LT8609/LT8609A/LT8609B 手册第 11 页包含 18 个文本块，得到 12 个名称候选：BST、SW、INTVCC、RT、SYNC、FB、VOUT、TR/SS、PG、VIN、EN/UV、GND。另 6 块保留为未解释，包括一个续段。两个原始型号限定语原样保留；SYNC 描述中 LT8609B 与 no connect 的说明仍在原文中，程序没有解释或应用它。没有提取物理脚号。

真实 CLI derive/resolve/query 均退出 0；备份恢复前后记录字节及重放结果一致，原库和恢复库 doctor 通过，诊断报告产生零检索单元。原始资料、请求、运行日志、报告和备份保留于本地 `.runtime/r43-validation/`，不公开许可原件。公开摘要见 `docs/development/evidence/eda-r43-validation.json`。

这是已见开发手册的确定性前缀适配，没有模型、独立标签或准确率测量。大写正文也可能误命中，标题下方几何范围不证明语义属于本节。跨页/跨栏完整性、否定、变体、图形 pinout 与脚号映射仍需实现和独立核对。同期官方宿主诊断为 unavailable，不能以离线实验冒充真实 EDA 成功。

## 论文落点

DocEDA（P1）的分层结构与 PDF Hardware Descriptions（P5）的厂商适配/公共表示提供设计动机：原文结构与候选解释分离，保留出处、型号差异和未知。这里的正则前缀、显式选择和重放保护为工程决定，不是论文算法复现。P5 的 STM32 范围和不覆盖图形识别的限制仍然适用；本增量不证明跨厂商泛化。MuaLLM、BEIR、Lost in the Middle 的检索、独立评测和证据使用实验没有在本轮重做。
