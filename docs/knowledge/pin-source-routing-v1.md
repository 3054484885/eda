# 引脚来源表型路由 v1

EDA-R107：`scripts/pin_source_router.py` 在既有 JSON 基座上只读调用普通显式表、两行表头和精确封装列适配器。JSON 外层合同为 `knowledge/schemas/pin-source-routing-v1.schema.json`，内部候选及报告沿用各适配器自己的合同。它没有合并 pin map，也没有自动选择可信适配器。

## 输入与来源约束

`--structure` 为当前结构记录；`--requested-pin` 可重复传入不同的精确脚号。所有来源必须通过既有有效祖先链和评测隔离检查。未知保持未知，`01` 不转换为 `1`。

默认输出普通表候选与两行表头解释候选。两行表头要生成引脚候选，必须传入 `--header-record`，由既有消费者重放验证该已归档解释属于同一结构。缺少记录时返回 `header_state=not-archived`，不能把报告内容哈希冒充记录 ID。

多封装表须显式传 `--package` 精确表头标签。该标签只是表头选择，不能证明具体订货型号适用；与来源封装声明冲突时拒绝。未传标签时不猜封装。所有适配器保持独立结果，包括重复、复合脚号、缺失脚号与表结构拒绝原因。

## 运行

在无 profile PowerShell 中加载项目环境，替换实际 D 盘记录与路径：

```powershell
. .\scripts\project-env.ps1
python scripts/pin_source_router.py --root 'D:\path\store' --structure <结构记录ID> --header-record <表头解释记录ID> --requested-pin 1
python scripts/pin_source_router.py --root 'D:\path\store' --structure <结构记录ID> --package HSOP --requested-pin 1
```

入口只返回 JSON，不新增权威记录或字段。需要归档时须走现有不可变入库接口；运行记录不能混入检索标签。

## 实证与局限

在既有已见开发资料上，TI TPS62160 的已归档两行表头解释路由到8个已知候选，ST L7985 的显式 HSOP 列路由到8个已知候选；指定脚号99是开发者未知探针，两者均保留unknown。ADI LT8609段落式说明仍没有表格候选。这复用了R32/R34已存在规则，不是新模型能力或独立准确率结果。

本入口尚未接到R106模型逐行对照、自动选型、模块装配或嘉立创库资产核验。下一步应在同一来源和精确器件身份下接这些消费者，避免只增加报告。封装适用性、完整引脚表、参考电路拓扑、四层PCB和正常专业版宿主保存回读仍待验收。

Hardware Descriptions的适配器/公共结构分离和DocEDA的结构/字段关联提供设计启发；论文未证明本路由器正确。没有模型推理、盲测、独立人工标签或论文算法复现。状态始终为候选/只读，不构成电气批准。
