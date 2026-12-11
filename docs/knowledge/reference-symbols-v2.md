# 归一化矩形引线候选与形态筛查 v2

R138进行中。`reference_symbols_v2.py`显式消费既有线段/OCR记录；v1保留不变，旧记录不自动迁移。复用v1来源、模型、许可、页几何、评测隔离检查，随后按选中文字高度中位数缩放到8 PDF points进行几何关联，输出映回原PDF坐标。8 points是工程归一基准，不是器件尺寸或论文验证常量。

每个观察框仍保留。紧凑字母数字标签、多侧边界引线、至少两个唯一数字关联、全部已发现引线无未解数字时，状态为`circuit-shape-candidate`，否则`withheld`并记录原因。该状态不证明器件/MPN、引脚完整性或网络正确性，不授权设计。真实无脚号电路和单侧引线器件可被扣留，这是当前能力限制。

```powershell
. ./scripts/project-env.ps1
python scripts/reference_symbols_v2.py --root D:/path/store derive --strokes STROKE_RECORD_ID --ocr OCR_RECORD_ID
python scripts/reference_symbols_v2.py --root D:/path/store resolve --record SYMBOL_V2_ID --out D:/path/symbols-v2.json
```

沿既有不可变pipeline-run保存来源和额外OCR依赖，resolve重算并核对规范字节，禁止覆盖输出或写入权威基座目录。v1解析预算仍在v2归一前执行；极端尺度输入可能先被拒绝。整页正文和图中文字比例不同，文字中位数也可能不是局部正确尺度。

真实已见AMS1117整页两框一形态候选，可调版本缺底部脚号扣留；ST已见页两个封装/表格误检框扣留，TI页仍零框。同一观察坐标0.5/1/2倍加平移后结果保持两框一候选；这是坐标对照，不是重新OCR或跨分辨率准确率。源库十记录/181单元及恢复检查通过，注入评测负例后原库另行重建检查；详细证据见[反馈](../progress/2026-12-11-EDA-R138.md)。

本轮采用工程启发式，没有复现DocEDA分类器或拓扑算法，没有BEIR独立标签或MuaLLM回答实验。仍无电容/结点/网络、真实库物理映射和原理图消费者；未运行嘉立创宿主，四层板、仿真制造、保锁改版未验收。

同源页重新执行固定CPU OCR，120 DPI只有一框且无形态候选，300 DPI两框一候选；360 DPI超过既有300上限而拒绝。几何坐标归一无法恢复OCR漏字或脚号，不能把坐标缩放稳定性当跨分辨率识别稳定性。
