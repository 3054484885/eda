# OCR 框相交的本体候选与来源重放 v3

R148 延续 [v2](reference-passive-bodies-v2.md) 的双方向、固定尺度、预算和单候选路径试验。权威合同为 `knowledge/schemas/reference-passive-bodies-v3.schema.json`，实现为 `scripts/reference_passive_bodies_v3.py`。v1/v2 不改写，旧归档不自动升级。

本轮修复：OCR 位号框是粗略版面定位，不是文字墨迹的精确边界。v2 将本体框与位号框任意相交直接拒绝，在已见 AMS 页丢失 RF1。开发消融中，放宽笔画宽度、支撑容差或占用比例均没有补回它；仅取消相交拒绝才产生候选。这是已见样本的故障定位，不是盲测。

v3 保留其他扫描规则，将相交作为观察保存。`label_geometry_relation` 为 `overlapping` 或 `disjoint`；`label_overlap_bbox_pixel` 为原 render 局部半开矩形交集，不相交时为 null；`label_overlap_area_pixel2` 为其面积，不相交时为 0。横向候选先逆转置再求交，PDF 坐标先乘尺度并减 render 原点。相交不证明图形属于该位号；不相交也不证明身份正确。矩形接边但无正面积时为 disjoint。

Schema 约束字段形状；精确求交、面积及与原文一致性由 `resolve` 重新渲染和计算后逐字节对账。只校验 Schema 不能信任几何主张。实现、Schema 和路径提供器指纹保存在记录内。新派生走原不可变入库流程，保留 OCR 依赖、许可、来源修订及评测数据隔离。

每个候选仍单独试验，不能把多个 mask 自动合并为采用的电路。状态仍为 `candidate-unreviewed`、`electrical_identity=unknown`、`topology=not-extracted`、`design_use=not-authorized`。固定文字高度 10–24 像素、R 位号、轴向锯齿限制仍在；矩形电阻、电容、二极管、完整值关联和 pin-net 尚未实现。

## 实际结果与下一消费者

18 项专项测试覆盖双方向、相交/不相交、空白与直线反例、非零原点平移、预算、PDF 归档恢复、伪造相交数据及来源失效。它们是软件行为测试，不是 AI 准确率。

AMS 已见开发页 v3 保留 RF1/RF2 两个候选，v2 仅 RF2；RF1 相交面积为 24.37038799999989 像素平方，RF2 为 0。基线引线命中 5 个像素区域，分别屏蔽单个本体均为 6；没有联合 mask 或完整电气网络。TI/ST 仍无适用位号候选。三库索引重建和 doctor 通过，AMS 备份恢复后重放一致。原 PDF、OCR、库及详细日志仅留 D 盘。

DocEDA 的检测/连通分析分层是研究动机，本实现不复现其检测器或准确率。MuaLLM 的回源思路用于原页重放；BEIR 独立标签和 Lost in the Middle 位置实验没有新增。JSON、阈值和冲突处理是工程决定。

下一消费者是多类器件边界、端口和值关联形成的完整拓扑候选，再经真实库映射交给既有嘉立创 TypeScript 生成/回读链。当前没有新增宿主写入、合格原理图、四层 PCB、仿真或制造验收。

## 运行

在项目根目录的无 profile PowerShell 中：

```powershell
. .\scripts\project-env.ps1
python scripts/reference_passive_bodies_v3.py --root D:/path/to/store derive --strokes <record-id> --ocr <record-id>
python scripts/reference_passive_bodies_v3.py --root D:/path/to/store resolve --record <record-id> --out D:/path/to/new-report.json
python scripts/evidence_base.py --root D:/path/to/store index
python scripts/evidence_base.py --root D:/path/to/store doctor
```

输出必须新建于权威库之外。不要直接编辑已存对象或把像素坐标当成嘉立创工程坐标。
