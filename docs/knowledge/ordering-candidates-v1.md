# 精确表头订货候选 v1

EDA-R47，M2/E02 身份证据增量。`scripts/ordering_candidates.py` 与 `knowledge/schemas/ordering-candidates-v1.schema.json` 从明确表头和列位置读取订货号及原始封装描述，保存不可变 pipeline-run。不推断基础型号、封装后缀、采购可用性或图形适用性。

## 请求和使用

请求示例来自已见 ADI 开发资料，不是通用厂商识别规则。code_columns 为需要读取的订货列，package_column 为原始封装描述列；索引从0开始，列不能重复或交叉：

```json
{"schema_version":1,"headers":["LEAD FREE FINISH","TAPE AND REEL","PART MARKING*","PACKAGE DESCRIPTION","TEMPERATURE RANGE"],"code_columns":[0,1],"package_column":3}
```

在无profile PowerShell 的仓库根目录执行：

```powershell
. ./scripts/project-env.ps1
python scripts/ordering_candidates.py --root D:/data/store derive --structure STRUCTURE_ID --request D:/data/request.json
python scripts/ordering_candidates.py --root D:/data/store resolve --record REPORT_ID --out D:/data/new-report.json
python scripts/ordering_candidates.py --root D:/data/store query --record REPORT_ID --code 'LT8609BIMSE#PBF' --out D:/data/new-query.json
```

只选择 header.names 与请求完整一致的内部表，第一原始行也必须相同；不同表头或续表格式不自动修复。报告保留每个匹配表的完整结构、行、单元格、脚号无关的精确字符串与原文锚点。订货号只接受单个ASCII标识形式，空/复合/缺失封装为 unresolved；在可用候选中重复订货号全部 duplicate-code 扣留。只有ordering-candidate可视为有限格式候选，仍非工程验证。

query 区分大小写和全部后缀，不用基础型号模糊命中；空匹配不证明该型号不存在。resolve 核对完整来源链、父记录、评测隔离、当前实现/合同及完整重放。报告不进入资料搜索索引；输出必须D盘知识库外新文件，不覆盖已有文件。请求最多64KiB、结构与报告最多32MiB；变更实现/合同后必须产生新派生记录，不能修改旧对象。

## 边界与研究

原始 PACKAGE DESCRIPTION 不等于脚位图范围、库Footprint UUID或订货适用性；例如16脚MSOP的订货码包含MSE16，不能把简单后缀相等当封装映射。温度范围与marking按原行保留，但没有解析成保证参数。跨页只枚举精确同表头的表，不证明订货清单完整。当前不解释脚注、代码缩写、别名、范围展开、型号家族或器件变体。

本轮真实数据实验与测试在 [阶段反馈](../progress/2026-12-09-EDA-R47.md) 和 `docs/development/evidence/eda-r47-validation.json`。实际42条是两张匹配表的21行按两列订货号展开，不是42颗独立验证的芯片。原页还有汽车级订货区和订货脚注，本轮没有完整覆盖，不能声称订货清单完整。仅已见开发资料，无独立标签、准确率或真实EDA验收。P1/P5启发身份/结构/候选分层与适配器规则，精确表头、列配置及重放是工程选择，不是论文通用算法复现。
