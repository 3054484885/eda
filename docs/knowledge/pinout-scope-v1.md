# 脚位图标签、封装说明与裸焊盘候选 v1

EDA-R48，M2/E02。复用 R45 的不可变原生脚位报告，在调用者明确选择的同一图框中读取器件标签、封装说明及裸焊盘说明/标签，将侧边物理脚和内部裸焊盘分别保留。入口为 `scripts/pinout_scope.py`，权威请求/报告合同为 `knowledge/schemas/pinout-scope-v1.schema.json`。

## 输入与来源支持

请求包含四个原页文本块 ID；每个都允许显式 null，表示证据尚未提供，不表示该项目不存在：

```json
{"schema_version":1,"device_block_id":"p2-text37","package_block_id":"p2-text39","pad_statement_block_id":"p2-text40","pad_label_block_id":"p2-text38"}
```

示例只用于已见 ADI 开发页，不是所有手册的固定配置。程序完整重放父脚位报告，要求块位于父报告同一页和完整 crop 内，并把块原文与原 PDF 中该坐标的全部原生词元核对。坐标框仅放宽 .01 PDF point 以容纳结构坐标的 .001 舍入；空白统一后文字不一致则不解释该块，仍保留原文及词元编号。原文一致只证明文字支持，不证明图框分组、型号适用性或电气语义。

器件标签只接受明确单行名称列表及可选 TOP VIEW 行，不展开简称/家族或订货后缀。封装说明只接受明确的 `CODE PACKAGE` 与下一行 `N-LEAD ...`；解析数目上限512。原始完整说明继续保留，温阻、焊接要求等不被升级为已解释参数。

裸焊盘要求同框原文明确出现 `EXPOSED PAD (PIN n) IS NAME`，且唯一声明与两行内部图形标签的编号/名称相同。标签的横向位置须处于左右脚号带之间；侧边已有同编号、声明歧义、标签冲突、图框裁切时不加入裸焊盘候选。这里的内部位置是几何约束，不是裸焊盘外形/边界识别。

## 输出与消费

报告嵌入完整父报告、所选原块及原文引用、原生词元支持状态、器件标签候选、原始封装描述和脚数、裸焊盘状态、全部侧边脚和可用裸焊盘清单。普通脚与裸焊盘通过 `role` 区分，即使名称相同也不合并。未解决侧边脚保持原状态。`side_sequence` 仅核对侧边编号集合是否等于封装说明中的1到N，未知/裁切/扣留/数量冲突分别报告；匹配仍为结构候选，不是完整性证明。

无 profile PowerShell 中，在仓库根目录执行：

```powershell
. ./scripts/project-env.ps1
python scripts/pinout_scope.py --root D:/data/store derive --pinout PINOUT_RECORD_ID --request D:/data/scope-request.json
python scripts/pinout_scope.py --root D:/data/store resolve --record SCOPE_RECORD_ID --out D:/data/new-scope.json
python scripts/pinout_scope.py --root D:/data/store query --record SCOPE_RECORD_ID --number 17 --out D:/data/new-pin17.json
```

请求上限64KiB，完整报告上限64MiB。报告通过已有入口保存为不可变 pipeline-run，不进入资料检索。resolve核对活跃/评测隔离链、父记录、当前实现/合同及完整重放；所有输出须为D盘知识库外新文件，不覆盖旧文件。旧R45/R46记录不修改，也不自动升级消费此清单。

## 实验与限制

真实已见 ADI 三个显式图框分别得到10+1、10+1、16+1个物理编号；MSE图裸焊盘为11，MS图为17。MS的普通第8脚GND与裸焊盘第17脚GND独立保存。这是开发样本结构实验，没有独立标签或准确率；未覆盖DDM图、旋转/拆分标签、隐含或无编号裸焊盘、自动定位与器件变体展开。

完整研发反馈与验证摘要见 [EDA-R48](../progress/2026-12-09-EDA-R48.md) 和 `docs/development/evidence/eda-r48-validation.json`。本轮独立子代理没有取得可读任务正文，未完成独立审查；根代理检查和测试不能称为人审。

本轮保持 `applicability=not-evaluated`、`completeness=not-proven` 和 `design_use=not-authorized`。封装标签MS与订货代码MSE16等关系、同封装不同变体的SYNC/NC、功能段落对普通GND/裸焊盘的语义适用性，以及EDA符号/Footprint映射仍需独立证据。P1 DocEDA/P5 Hardware Descriptions启发原文、结构、候选和适用性分层；有限标签语法和编号核对属于工程规则，不是论文算法复现。
