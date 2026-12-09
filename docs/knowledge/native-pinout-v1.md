# 原生脚位图显式区域候选 v1

EDA-R45 将 R44 开发探针接入不可变证据链。`scripts/native_pinout.py` 消费 v2 PDF 结构及原 PDF 字节，`knowledge/schemas/native-pinout-v1.schema.json` 定义请求和完整报告。用途为 M2/E02 几何证据候选，不生成工程验证字段或 EDA 连线。

请求明确选择页、图形标签、裁剪框、左右编号列及中心距离容差。示例采用已见 ADI 开发页参数，不能推广为自动图形检测：

```json
{"schema_version":1,"page":2,"scope_label":"LT8609B MSE","crop":[245,250,375,375],"left_band":[273,279],"right_band":[336,345],"tolerance":1.5}
```

坐标为未旋转 PDF points，左上原点，物理页从1开始；本版拒绝旋转页，容差必须大于0且不超过2。左右编号列严格分离且在裁剪框内。标签只是调用者声明，没有认证具体订货型号/封装适用性。

## 行为与状态

报告保留完整原页结构和所有原生词元，包括文本/UTF-8、bbox、原生block/line/word。编号与外侧名称通过双向唯一纵向中心邻近配对，重复名称允许对应不同编号；重复编号跨两侧扣留。名称需为一个大写ASCII词元，可包含数字或斜线。编号保留原始字符串，不猜测缺号或补齐数列。

任一词与裁剪边界相交而未完全包含时，整区域候选扣留为 `crop-clips-words`。未唯一配对为 `unresolved-alignment`，重复编号为 `duplicate-number`，成功仅为 `geometry-candidate`。保留每个编号的名称候选列表，以及未分配和截断词的位置索引。裸焊盘始终 `not-paired`，完整性 `not-proven`，设计使用 `not-authorized`。NC只是原文标签，既不是缺数据也不是连接许可。

## 运行与回读

在无profile PowerShell、仓库根目录运行：

```powershell
. ./scripts/project-env.ps1
python scripts/native_pinout.py --root D:/data/store derive --structure STRUCTURE_ID --request D:/data/request.json
python scripts/native_pinout.py --root D:/data/store resolve --record REPORT_ID --out D:/data/new-report.json
python scripts/native_pinout.py --root D:/data/store query --record REPORT_ID --number 5 --out D:/data/new-pin5.json
```

derive 保存 pipeline-run，不进入可检索字段；resolve 核对活跃链、评测隔离、父记录、原PDF与结构、解析器版本、当前实现/合同和完整重放。query 返回完整报告及精确编号匹配，空匹配不证明无该脚。输出要求D盘知识库外新文件，不覆盖既有文件。

原PDF和结构各限制32MiB，页词最多20000，报告最多32MiB；这些预算不是原生解析的进程CPU/内存隔离。实现或合同变化会改变重放身份，旧记录应重新derive新修订，不能修改原记录。在正在运行实验时修改实现，会导致旧报告重放拒绝；本轮首次实验确实触发此保护，后以冻结最终实现重新运行，旧失败证据保留。

## 验证与限制

定向测试覆盖同名多脚/裸焊盘不补猜、跨侧重复脚号、双向歧义、裁剪截词、非法列/容差/非有限输入，以及合成PDF真实CLI、伪造/父链/评测隔离/失效来源、备份恢复和输出保护。真实开发实验范围和全量回归以 [本轮反馈](../progress/2026-12-09-EDA-R45.md) 及 `docs/development/evidence/eda-r45-validation.json` 为准，不能使用旧探针结果冒充本接口通过。

没有自动找图、完整图形拓扑、引线方向、内部焊盘、上下标、旋转、拆词、型号适用性或独立准确率。完整原词和页图可供后续审查；几何对齐不能取代语义与原厂封装核对。P1/P5提供结构分层、原生几何和厂商适配的设计动机；本项目侧边配对和重放为工程实现，不是论文算法复现。
