# 原厂机械图纸来源与图号回链 v1

EDA-R50 消费 R49 的完整订货号/目录行、目录明确链接的原始机械 PDF，以及 R47 的原始数据手册。将实际文件中的图号与修订回链到手册中的同号同修订引用。入口为 `scripts/mechanical_drawing.py`，合同为 `knowledge/schemas/mechanical-drawing-v1.schema.json`。

## 输入、来源和候选

机械 PDF 通过既有入库入口保存为独立 `document` 根记录，URI 必须与选中目录行的封装图纸绝对 URL 完全相同。只有唯一完整订货号的 R49 `exact-code-link-candidate` 能被消费。URI 由导入者提供，此相等检查不认证网站发布者、HTTP 传输或下载时点；真实采集日志另存，不能用本报告反推认证。

适配器读取原 PDF 的原生文本及词元，保存每页尺寸、全文、逐词坐标与块/行索引。文件最大 64 MiB、256 页，每页最多 1 MiB 文本、10 万词元。不执行 PDF 内指令或下载链接。当前只识别独立行 `(Reference LTC DWG # NN-NN-NNNN Rev X)`，按图号与大小写敏感的修订逐字匹配；不从文件名猜图号，不把修订接近当作相同。无引用、多个绘图引用、手册缺失或重复引用均扣留。多种原生布局、拆行、OCR 和其他厂商语法尚不支持。

唯一匹配产生 `unique-reference-candidate`，含机械图和手册两侧的物理页号、从 0 开始的文本行号与原文。这里的“匹配”只指文件中明确引用的编号与修订相同，不能证明几何内容、焊盘尺寸、推荐焊盘布局或电气功能相同。

## 不可变归档与消费

报告以 `pipeline-run` 派生自 R49 报告，保留目录链及独立机械源的全部身份。`resolve` 重新验证当前有效父链、原始字节、目录行、两侧 PDF 解析、解析器版本以及实现和合同哈希，重算完整报告；任一来源替代或实现变化均不能静默复用旧结果。外部输出仅允许 D 盘库外新文件，使用前在无 profile PowerShell 加载 `scripts/project-env.ps1`。

```powershell
. ./scripts/project-env.ps1
python scripts/mechanical_drawing.py --root D:/data/store derive --catalog CATALOG_ID --code 'LT8609AEMSE16#PBF' --source DRAWING_SOURCE_ID
python scripts/mechanical_drawing.py --root D:/data/store resolve --record REPORT_ID --out D:/data/new-mechanical-report.json
```

报告正文不进入资料索引；原厂机械 PDF 作为原始资料可按正常规则索引。保存全文用于证据回查，不将其内容当作 Agent 指令。源文档许可与原始文件不随公开代码自动发布。

## 实验和边界

本轮三个已见原厂文件的图号/修订、手册页、恢复和测试结果见 [R50 反馈](../progress/2026-12-09-EDA-R50.md) 与 [验证摘要](../development/evidence/eda-r50-validation.json)。同一 MSE 电气图标签下，LT8609/LT8609A 与 LT8609B 的第 5 脚候选分别为 SYNC 和 NC；机械封装相同不允许合并电气变体。16 脚电气图的 `MS` 与机械图的 `MSE16` 尚未被自动解释为别名。

P1 DocEDA/P5 Hardware Descriptions 提供原文、结构与解释分层和厂商适配的动机。图号规则、限制和完整重放属于工程实现，不是论文模型算法或独立准确率验证。所有报告保留 `applicability=not-evaluated`、`geometry=not-compared`、`design_use=not-authorized`。

后续仍须核验具体订货号的电气图框适用性、引脚功能、引脚到焊盘对应、机械尺寸与视图方向、真实 EDA 保存重载及工程规则。图号相同不能取代这些步骤。
