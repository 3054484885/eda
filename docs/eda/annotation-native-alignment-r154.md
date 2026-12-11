# 原生属性对齐接入（EDA-R154）

## 观察与实现

嘉立创 EDA 专业版本机 API 类型声明提供属性 `alignMode` 读写以及 `LEFT_MIDDLE=2`、`RIGHT_MIDDLE=8`。本机 4.1.117 的官方属性 API 运行实验验证：C1 的 Designator/Value 均使用相同的 `RIGHT_MIDDLE` 锚点时，短位号落到靠器件侧、长 Value 向左延伸；通过 `toAsync().setState_X/setState_AlignMode/done()` 更新后，API 可读回设置。保存、关闭并重新打开工程后，API 再次读回相同坐标和对齐值。

source-plan 的 `annotations` 新增可选 `align`，分别指定 Designator/Value 的 `LEFT_MIDDLE` 或 `RIGHT_MIDDLE`。不指定时仍使用原 `LEFT_MIDDLE`。自动候选适配器对器件左侧候选使用共用右对齐锚点，不再按每行估算宽度偏移；右侧及上下候选继续左对齐。C++20 first-fit 合同未改变，全文/电气网络/身份未改写。

## 自动生成与宿主验证

使用既有 R153 已见 AMS 诊断计划生成新的隔离工程，TypeScript 自动候选选中 C1 左侧候选并发出 `RIGHT_MIDDLE`。嘉立创 EDA 专业版打开该工程后，C1 属性读回坐标 `(62,143)`、`(62,117)`，对齐值均为 `8`；保存完成且 `pendingDocs=[]`。导出网表与显式计划按生成 Unique ID 核对为 `matching-candidate`，7 个逻辑端口、器件清单前后相同。关闭重开后，宿主 API 仍读回同样的属性字段，并生成原生 PNG。

## 验收边界

局部属性关联获得改善，**整体图面仍未通过**：U1 属性远离器件、C2 属性位于电路下方，长 Value 本身跨度仍大；原生网线/网络名/引脚名没有统一纳入完整碰撞模型。位置候选外接框和 pin-number 占位仍用估算字宽，不是原生 glyph bounds。该实验重用已见 AMS 输出，不是未见数据、自动识别准确率、独立标签或工程电气正确性证据。没有合格元件库/物理脚映射、ERC/PCB/制造、四层板、仿真或保锁增量改版验收。

API 证据来自本机安装 4.1.117.3627a1cf 的随包类型声明和隔离工程受控调用，不外推其他版本。受控实验工程、原始 PNG、宿主日志、网表和测试日志保存在本地 D 盘 `.runtime/r154/`，不公开发布。详见[阶段反馈](../progress/2026-12-12-EDA-R154.md)、[证据摘要](../development/evidence/eda-r154-native-alignment.json)及[规划/平台/赛题审计](../development/audits/EDA-R154-alignment.json)。
