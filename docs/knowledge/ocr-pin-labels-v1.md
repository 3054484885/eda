# OCR 图中脚位说明到 ENET 的字面对照

EDA-R119，2026-12-10，进行中。本轮使用已有本地 OCR 运行器识别真实 AMS1117 手册第 1、2 页，再将第 1 页显式区域中的编号说明与既有嘉立创 ENET U10 引脚逐项对照。接口为 [ocr_pin_labels.py](../../scripts/ocr_pin_labels.py)，输入遵循 [计划合同](../../knowledge/schemas/ocr-pin-label-plan-v1.schema.json)。

运行使用 RapidOCR 3.10.1、ONNX Runtime 1.32.0、CPUExecutionProvider，180 DPI，2 个 intra/1 个 inter 线程；检测和识别为 PP-OCRv6 small，方向分类资产及三个模型哈希保存在原始运行记录。两页共 164 条待审文字框，分别 95、69 条，运行器记录耗时 6.874 秒。这是一次已见开发材料实验，不是速度基准或识别准确率。

| 图中 OCR 原文 | ENET 原文 | 字面结果 |
| --- | --- | --- |
| `1: ADJ (GND)` | `ADJ(GND)` | literal-different |
| `2: VOUT (TAB)` | `VOUT(TAB)` | literal-different |
| `3: VIN` | `VIN` | literal-exact |

选择区域为 PDF points `[329,238,481,328]`，目标组件 `ggec69de7c088414df5`。未解析的 SOT-223、TOP VIEW 和独立数字仍保留。ENET 第 4 脚 TAB 仍未匹配；图中文字中的 TAB 不自动生成第 4 脚或映射关系。空格、前导零和精确编号均不归一化。

消费者重新验证 OCR 记录、原始 PDF、结构、预览、模型身份和几何，并拒绝非活跃或评测隔离依赖。显式区域内存在裁剪文字时，全部编号候选扣留；重复编号、缺失/重复目标脚号和空目标名称分别表达。OCR 置信度原样保留，不转成工程批准。输出包含完整来源、目标声明、未解析项和未匹配引脚，始终为 candidate-unreviewed、physical_mapping=not-proven、design_use=not-authorized。

原库新增两页 OCR 记录及两个预览，合计 610 条记录、6181 个检索单元。重建索引并 doctor 通过；完整备份恢复后 doctor、诊断结果和查询 ID 一致，真实 CLI 与 API 一致。私有计划、原始输出、运行日志及备份保留于 `D:/gptwork/eda-core/eda/.runtime/r119/`；这些材料不随公开 Git 发布。原文授权状态仍为 unknown。

合成测试覆盖字面相同/空格差异/空名称、重复及前导零、裁剪/漏脚、错误模型身份、评测派生隔离、恢复、CLI 与禁止覆盖。这些测试验证消费者规则，不能衡量 OCR 准确率。补测曾错误引用已被新 OCR 修订替代的旧记录，按既有策略拒绝；已修正测试引用，失败日志保留。

DocEDA 的图像、文本与拓扑分离和 MuaLLM 的回源思想用于组织证据；本轮没有复现它们的识别算法。BEIR 独立标签及 Lost in the Middle 位置实验未完成；Hardware Descriptions 的厂商适配思想仅提供有限解析边界的启发。MPN/封装适用性、图中接线自动识别、模块功能确认及工程批准仍未建立。

本轮没有执行嘉立创宿主操作，没有保存重开、四层板、仿真、制造文件或保锁改版验收。4.1.128 安装包只读检查的结论继续见 [R110](../eda/installer-path-review-r110.md)，尚无正常启动且全部项目可控写入 D 盘的已验证方案。M0–M6、T06 和参赛整体目标继续开放。
