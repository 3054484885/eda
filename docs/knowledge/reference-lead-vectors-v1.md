# 符号引线与原生 PDF 线段关联 v1

R144 将既有栅格线段和 OCR 符号观察接入 R143 原生几何关系。权威输出合同为 `knowledge/schemas/reference-lead-vectors-v1.schema.json`，实现入口为 `scripts/reference_lead_vectors.py`。不新增存储体系。

输入为同一不可变 PDF 来源、同一物理页的栅格记录、单页 OCR 记录及 R143 关系记录。栅格区域必须包含在原生页坐标内；实现重新解析全部依赖并检查许可、版本与评测隔离。归档以关系记录为父，显式保留栅格和 OCR 依赖。resolve 对照当前实现完整重算；历史实现指纹改变须重新派生，不覆盖旧记录。

对每条已观察的符号引线，遍历原生描边直线中严格水平或垂直的线段。轴向一致、投影正长度重叠、中心线距离不超过一个渲染像素时，保留其图元 ID、重叠长度、距离及关联的 R143 关系 ID。预算为二百万次比较、8192 个匹配及 8 MiB 输出。候选不排名择优；多个候选标为歧义，无候选保留 unmatched，符号 withheld 状态不升级。

这些是图像观测对应关系，不是电气连接。整条原生线段可能伸出引线区域，关系引用也可能位于区域外；部分重叠不证明完整覆盖。文字、轮廓、透明或裁剪图形可能误配。曲线、矩形命令展开、斜线和最终可见性仍未处理。输出固定拓扑未提取、设计未授权；未匹配不能视为 NC 或开路。

```powershell
. .\scripts\project-env.ps1
python scripts/reference_lead_vectors.py --root D:/path/to/store derive --strokes STROKE_RECORD --ocr OCR_RECORD --relations RELATION_RECORD
python scripts/reference_lead_vectors.py --root D:/path/to/store resolve --record RESULT_RECORD --out D:/path/to/new-report.json
```

真实开发输入的失败也必须保留。AMS1117 已见页虽然有两个符号框、六条栅格引线，原生描边直线中只有两条轴向线段可供匹配，本轮得到六条 unmatched。这说明该页的原生直线路径不能补足参考电路识别，不能将零匹配解释为图中没有导线。下一步须根据实际图元/栅格表示决定恢复路径，并以独立拓扑标签评估；本模块未生成嘉立创工程。

论文关系：DocEDA仅提供图像证据与电路拓扑分层的研究动机；MuaLLM回源原则体现在原页和依赖重放。本算法、一像素阈值与 JSON 合同属于工程选择，未复现两篇论文效果；BEIR独立标签、上下文位置实验及跨厂商泛化仍未完成。
