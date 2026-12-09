# 同源脚位与功能说明关联 v1

EDA-R46：M2/E02 文档证据消费增量。入口 `scripts/pin_function_links.py`，合同 `knowledge/schemas/pin-function-links-v1.schema.json`。先完整重放 R45 脚位与 R43 段落报告，要求同一来源记录和字节修订，再按精确名称建立候选链接。不会解释功能、限定语、否定或封装适用性。

## 输出与状态

报告嵌入两个完整父报告，保留原页、词元、段落、未知、人工范围及限定语。每条脚位行分别保留脚号和名称：几何扣留为 `pin-withheld`，无同名说明为 `description-missing`，多个/扣留说明为 `description-ambiguous`，唯一候选为 `exact-name-candidate`。同名多脚可关联同一说明，不合并物理脚。未匹配段落另列，不能据此推断器件缺少对应引脚。

保存两个来源链的完整去重依赖，主 derived_from 为脚位报告；第二段落链在每次重放时也核对活跃/评测状态。报告是 pipeline-run，不进入资料检索。回读核对完整当前重放，修改父报告、关联或依赖不能只重算哈希绕过。两个父报告各自重放仍保留原有实现版本限制。

`identity=same-source-only`、`applicability=not-evaluated`、`completeness=not-proven`、`design_use=not-authorized`。同源、同名均不证明具体订货型号与封装适用性，NC 没有同名段落也不能作为电气结论。没有跨来源链接、别名推断、参数抽取或EDA写入。

## 使用

无 profile PowerShell 在仓库根目录运行，替换ID和D盘路径：

```powershell
. ./scripts/project-env.ps1
python scripts/pin_function_links.py --root D:/data/store derive --pinout PINOUT_ID --paragraphs PARAGRAPH_ID
python scripts/pin_function_links.py --root D:/data/store resolve --record LINK_ID --out D:/data/new-report.json
python scripts/pin_function_links.py --root D:/data/store query --record LINK_ID --number 5 --out D:/data/new-pin5.json
```

query 返回完整报告和精确ASCII编号匹配，空匹配不证明无脚。报告最大64MiB，输出必须D盘知识库外新文件，不覆盖既有输出；原始许可资料与完整运行报告不自动公开。derive 与保存复用现有非事务入口，调用者应避免派生期间修改输入；回读仍会重算拒绝过时或失效来源。

## 证据与研究

真实已见ADI资料将第2页三个范围关联第11页功能段落，预期缺失/歧义和实际结果以 [本轮反馈](../progress/2026-12-09-EDA-R46.md) 和 `docs/development/evidence/eda-r46-validation.json` 为准。只说明候选关联与恢复可用，没有独立人审、准确率、型号适用性或工程验收。

实际三个范围分别得到10/9/12条精确名称候选。LT8609B MSE的第5脚NC没有同名段落，继续description-missing。MS的9/10脚分别链接同一FB段落；第8脚GND也链接到GND段落，但该段落主要描述裸焊盘，因此同名链接不能解释为语义适用已确认。这是实际已知的链接局限，完整上下文和not-evaluated状态必须继续向消费者传递。未配对内部裸焊盘仍保留在原脚位报告中。

P1 DocEDA的结构/语义表示分离与P5厂商适配/跨源保留动机落到原文/解释/关联分层；精确名称与重放保护是工程规则，没有复现论文的通用识别算法。多个模型或审查角色不替代独立标签。
