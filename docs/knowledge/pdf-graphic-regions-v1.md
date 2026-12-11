# PDF 图形区域候选 v1

EDA-R124 在现有证据基座旁新增一个独立的 PDF 图形区域候选器。它把原始矢量绘图/栅格图像按几何邻近关系分组，记录 PDF 页坐标，并为区域关联附近的原生文字。用途是缩小后续图框审查范围，帮助数据手册和参考电路处理回到原始页面；它不负责识别图形语义，也不把候选直接交给嘉立创 EDA 作为设计输入。

## 输入与输出

输入是活动证据库中的原始 `datasheet` PDF 记录、物理页号（从 1 开始）和库根路径。PDF 必须未加密、该页不旋转，且来源字节仍通过现有记录校验。页坐标使用未旋转 PDF points，左上角为原点。

```powershell
. .\scripts\project-env.ps1
python scripts/pdf_graphic_regions.py --root D:\evidence-store derive --source <datasheet-record-id> --page 4
python scripts/pdf_graphic_regions.py --root D:\evidence-store resolve --record <derived-record-id> --out D:\reports\regions.json
python scripts/evidence_base.py --root D:\evidence-store index
python scripts/evidence_base.py --root D:\evidence-store doctor
```

`derive` 保存新的 `pipeline-run` 派生记录，并绑定原始来源记录、来源 SHA-256、页号、算法、实现与 Schema 指纹。`resolve` 校验完整报告、父记录、许可字段和当前来源重算结果。索引属于可重建缓存；数据变化后应重建并运行 `doctor`。

JSON 合同见 [pdf-graphic-regions-v1.schema.json](../../knowledge/schemas/pdf-graphic-regions-v1.schema.json)。每个区域保留完整成员图元、包围框、几何角色和附近原生文字 ID。报告及区域均标记 `candidate-unreviewed`，语义类型为 `unknown`，引脚身份为 `not-proven`，拓扑为 `not-extracted`，设计使用为 `not-authorized`。

## 当前几何规则与资源上限

算法以 PyMuPDF 暴露的矢量路径和图像实例为图元；它用有界 x-sweep 与并查集，把横纵轴间距均不超过 `link_gap` 的图元归组。`link_gap` 为该页原生文字框高度的中位数，并限制在 1–16 points。接近整页的背景/容器图元单独保留，避免它们把一页所有图形连成一个集合。附近文字只按扩大后的区域边界选择，扩大距离为 `3 × link_gap`。

实现设置了来源 32 MiB、报告 32 MiB、原生文字框 20,000 个、图元 8,192 个、图元成对检查 65,536 次、区域 4,096 个、跨区域文字检查 1,000,000 次、文字关联 200,000 条的上限。达到上限时失败关闭。PyMuPDF 的页面 API 会先返回完整列表，之后代码才检查条目数量；因此这些限制不能保证解析期间的峰值内存/CPU 上限。当前没有操作系统级解析器隔离。

## 开发样本观察

当前代码已在两份此前见过的电源手册第 4 页运行：TI TPS62160 产生 7 个区域候选，其中两个候选包围不同封装的引脚图；ST L7985 产生 4 个区域候选，其中一个候选同时包含两种封装的俯视图。另一些候选落在电压/引脚表、页眉或页脚；ST 的引脚说明表也成为一个较大的图形区。结果是对两份已见样本的视觉抽查，不是独立标注或准确率评测。聚类还没有把“区域”分成“单封装实例”，也没有把图文转成逐脚映射。

可复核的汇总、代码/Schema 指纹和隔离库 `derive → resolve → index → doctor` 结果见 [EDA-R124 证据](../development/evidence/eda-r124-pdf-graphic-regions.json)。原始 PDF、包含原文/词框的完整派生报告、隔离库、叠加预览和运行日志只保存在 D 盘运行目录，不随公开 Git 提交。

## 论文与架构边界

DocEDA 对文本、版面、参数与图示分别表示，以及 MuaLLM 回到原图/原文核验的设计方向，提供了结构组织与来源回查的动机。这里的邻近聚类阈值和图元连接算法是工程启发式，不是论文算法复现。BEIR 式独立标签、Lost in the Middle 上下文位置实验和 Hardware Descriptions 的厂商语义适配均未由本工作包实现或验证。

此功能属于 K01 文档/工程理解的前置观察，推进 M2 中的数据手册图形证据准备。下一消费者需要独立标注图框与封装边界、评测不同文档家族的漏检/错框/合并，再研究逐脚配对。候选未经这些步骤审查前，仍不能驱动选型、原理图绘制、模块复用或 PCB 布局。
