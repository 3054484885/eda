# 两层原生引脚表头解释 v1

EDA-R31 是 R30 失败输入的下一步：新增 `interpret-pin-headers <structure_record_id>`，只解释表头，不生成引脚字段，不修改或替换旧的 document-structure。机器合同为 `knowledge/schemas/pin-header-interpretation-v1.schema.json`，实现为 `scripts/pin_headers.py`。消费者后续必须重新核对原结构和该解释，不可将列角色当工程验证。

接受边界是表内前两行：唯一明确 PIN 分组（允许保留原始数字脚注后缀），其下相邻两列恰为 NAME 与 NO./Number。可以是解析器将分组分成两个格，或真实单个跨列格；二者都须核对几何边界。其余列只允许固定辅助列，格须贯穿两行、下层值与几何为空。列带不能横向重叠，正文格不能侵入表头。多封装脚号列、未分类辅助列、外部/跨页表头与缺失几何均返回 unsupported。

派生报告逐表保留 page、block_id、原表规范载荷哈希、诊断和可空 mapping。候选 mapping 明确 header_rows=[0,1]、body_start_row=2、每列角色及标签原始行号；header_evidence 为原始两行短引，实际核对结构回链。报告还绑定 source/structure/实现/结构规则哈希。只识别 PIN 后缀的语法，不删除原脚注，不证明脚注适用性。

前两行只接受字符串或 null。数字、布尔值与对象即使位于预期空格位置也返回 unsupported-header，不能经文本归一化悄悄变为空白。此限制不改写正文类型或内容。

所有正文保持原样。特别是 TI 页4的未编号 Exposed Thermal Pad 行仍在原表中：不能因为解释出1–8号列就补成第9脚，也不能静默丢弃该行。当前 R29 propose-pins 保持原行为，没有消费此解释，尚未输出 TI 引脚字段。后续字段生产应显式处理未编号焊盘、封装适用性及原表所有正文，并保留不足与拒绝状态。

报告作为 pipeline-run 派生记录归档，不进入资料检索；同输入与实现幂等，旧报告不改写。Windows 存储只允许D盘，临时文件遵守既有项目环境。调用前加载环境：

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe scripts/evidence_base.py --root D:/eda-agent-data/store interpret-pin-headers <structure_record_id>
```

真实实验继续使用 R30 已见开发文件，TI得到1张解释候选、ST和ADI为0。不能称为独立测试、跨厂商准确率或字段识别成功。CLI/恢复与测试的实际执行状态以 [R31反馈](../progress/2026-12-09-EDA-R31.md) 为准。原始PDF、完整表与运行报告保持私有；公开摘要只包含身份、列角色、坐标引用与执行状态。

P1/P5启发保存结构与解释/字段的分层，P2启发回到原证据。两行语法、0.5 point容差与拒绝条件是本项目工程决定，不是论文已证明的通用解析算法。P3/P4独立标签和模型证据使用实验本轮未推进。
