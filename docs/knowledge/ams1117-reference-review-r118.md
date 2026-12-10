# AMS1117 参考模块：来源补齐与适用性缺口

EDA-R118 是既有能力的真实开发实验，没有修改生产解析器、筛查合同或电路内核。输入为 R117 的供应商托管 UMW AMS1117 PDF 与嘉立创 ENET 开发候选，继续按 [参考图候选](reference-circuit-v1.md) 的部分覆盖状态使用。

## 已观察的内容

| 位置与材料 | 实际观察 | 可以支持什么 | 仍不能证明什么 |
| --- | --- | --- | --- |
| PDF 第 1 页 SOT-223 脚位图 | Agent 看图读到 `1 ADJ(GND), 2 VOUT(TAB), 3 VIN` | TAB 与输出相关的待审解释及其页图位置 | 没有原生文字支持、独立人审或工程第 4 脚的物理映射证明 |
| 已归档 ENET 的 U10 | 第 2 脚名称 VOUT(TAB)，第 4 脚名称 TAB，均报告在 +3V3 | 两个导出端点具有相同网络声明 | 铜导通、封装内部连接、有效库继承或物理 pin-pad 正确性 |
| PDF 第 2 页上表 p2-table0、第 1 数据行 | 原生单元保留 `Vin / 18 / V`；Agent 读页图标题为极限参数 | 数值/单位词元及待审类别分别定位 | 不能因数值可读就自动认定为已核验绝对极限字段 |
| PDF 第 2 页下表 p2-table1、第 1 数据行 | 原生单元保留 `Vin / 12 / V`；Agent 读页图标题为推荐工作条件 | 与上表独立保存，避免将 18 V 用作推荐工作上限 | 中文标题原生解析乱码，语义类别尚待核验 |

页图的视觉判断由本 Agent 提供，属于开发候选。手册中的中文原生文本仍乱码，不以视觉补字覆盖原始结构。供应商域名托管和文档品牌不等于已认证厂商发布者、手册修订或精确订货适用性；许可仍为 unknown。

## 现有适配器的真实失败

`pin_source_router.py` 的 `explicit-pin-table-v1` 在此文档检测到 4 张表，逐表返回 ambiguous-columns，整体 unsupported，payload=null、known=0。这些表是电气/工作条件表，不是该适配器支持的引脚表；不能解释为器件没有引脚，也不能推断所有图像或 OCR 能力都失败。

脚位图和参考电路是嵌入图片，当前文本表适配器无法从图片得到引脚。此次没有为了单份手册硬编码中文乱码或改写表头来制造成功。对于后续图像适配器，应保留图片/页区域、原始响应和未知项，并用独立标签测试，然后接入模块消费者；尚未实施该适配器。

## 入库、检索与恢复

使用现有 `evidence_base.py parse-pdf` 从原始 PDF 生成 8 页结构和预览；warnings 为空仅说明解析器没有记录已有警告，不表示中文解码和图像识别正确。原页块、表单元、图片区域与页预览各有出处。检索和回查由当前基座执行，没有建立第二套存储。

带有视觉类别和 TAB 解释的检查记录以 **evaluation-report** 归档，明确是开发检查、不是 gold，按既有隔离规则排除其自身及后代检索，避免后续用自己的判断当作原文证据。记录的 dependency_record_ids 保留所有实际输入；未创建经过语义核验的字段，没有把 TAB 别名写入 R117，coverage 仍为 partial-target。

真实实验重建原库索引与 doctor，运行 `AMS1117` 词法开发查询并回查原 PDF 的命中。恢复全库到 D 盘新目录后重建索引、doctor，重跑引脚路由、参考连接比较和查询 ID 对照。具体数量、结果和私有日志指纹见 [R118 证据](../development/evidence/eda-r118-source-applicability.json)。查询是已见开发题，不是独立检索评测或语义召回准确率。

操作入口（无 profile PowerShell，仓库根目录）：

```powershell
. ./scripts/project-env.ps1
python scripts/evidence_base.py --root 'D:/eda agent/knowledge' parse-pdf 84ab925a6132ab1362cc2fbc445a4151f478c33bc764bfbe1ea9969b0d5965df
python scripts/pin_source_router.py --root 'D:/eda agent/knowledge' --structure 72880c5da7ca6eaa5e5b1ea994043846fbf8b2567ac4a7f85fba855ef22e8180
python scripts/evidence_base.py --root 'D:/eda agent/knowledge' index
python scripts/evidence_base.py --root 'D:/eda agent/knowledge' doctor
python scripts/evidence_base.py --root 'D:/eda agent/knowledge' search AMS1117
```

这些固定 ID 只在已有私有库中可用，公开仓库不包含该许可 PDF 或原生工程。运行新资料时使用各自实际导入 ID，不用示例伪造来源。

## 规划与研究关系

本轮推进 K01/K02 与 S05、E02/E06 的材料接入和缺证定位。DocEDA 的文本/图像/拓扑分开表示、MuaLLM 的回源、Hardware Descriptions 的适配器边界是组织动机，没有复现论文算法。BEIR 的独立标签要求仍未满足；此次标签被隔离只是工程防泄漏措施，不是检索效果证明。没有新增 Lost in the Middle 位置实验。

当前缺口包括：同器件精确订货/封装/修订证据、引脚图自动识别、TAB 物理对应、参考图 Note 1 适用性、外围电容类型/ESR/偏置、热预算与全部工况。下一消费者需从这些来源和未解决项建立适用性检查，不能将“5 V 转 3.3 V、同网、10uF”当作复用批准。

嘉立创专业版真实宿主正常全 D 启动、保存重开、正式四层电源、自动选型、可编辑输出、仿真制造与保锁改版均未由本轮验收，M0–M6、T06 继续开放。
