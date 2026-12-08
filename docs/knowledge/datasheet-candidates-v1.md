# T05 字段候选生产合同 v1

状态：T05 实施中，尚未关闭端到端验收。JSON 是结构化权威格式，原件仍保存原始字节。

生产者为 `scripts/datasheet_candidates.py`，消费者沿用字段 v3 导入、索引、检索、证据包与回链。使用 `evidence_base.py propose-fields <structure_record_id> --output <新文件> --report <新文件> [--requested-field supply_voltage_maximum]`。两个导出路径必须不同、不存在且在权威库之外。导出结果是暂存交换文件；只有通过现有导入器产生的不可变记录才属于权威库。

输入必须是通过来源哈希核对的结构记录。算法只接受可用内部完整表头、唯一 Parameter/Characteristic 参数列、唯一 Unit(s) 单位列，以及明确 Min/Typ/Max/Value 统计列。重复统计列、外置表头、表头不完整或歧义拒绝整表；空参数不沿用上一行。值必须是完整有限十进制标量；合并值、范围、脚注和布尔值不拆分、不猜测。选中的参数、单位、数值单元格须与对应表头单元格左右边界一致（容差0.5 PDF points）；无几何或合并跨列即使只有单一数值也拒绝，防止将典型值误放到最小值列。此规则不证明原PDF语义列识别正确。单位仅限已有语义规则词表，不自动纠错、换算或删除脚注。

输出为已有 `field-assertions-v3` JSON；保留原单元格字符串、行列绑定、整行引文和同页表外完整文本块。额外列按 `raw_column_<index>` 保存在 conditions，表示未经解释的原列内容，不能当已理解的工况。类别只在已有有限规则识别完整标题时提出，否则 other；不从 Min/Typ/Max 推定额定类别。全部 assessment 为 extracted，reason 明确规则生成且未工程验证。文档身份只取来源元数据，MPN/封装/修订未知保持 null。不得把器件家族变成确切订货号。

每个请求但未提出的字段追加 unknown；不表示文档中不存在。没有任何候选、也没有显式请求时，status=unsupported、assertions=null，不写空字段集。存在任一 known 候选时 status=candidates，只有 unknown 时 status=unknown。known 只说明已读出单元格，语义审查状态仍由既有规则单独返回；不能直接供自动选型或 EDA 执行。

运行报告采用 `datasheet-proposal-v1.schema.json`，绑定结构记录、来源及结构对象哈希、实现/规则哈希、候选内容哈希、请求、数量及逐位置诊断。报告原文可能受原资料许可约束，默认私有。CLI 将报告作为 excluded pipeline-run 归档，derived_from 指向结构记录；候选随后经 import-assertions 入库。报告绑定候选内容哈希，只证明这一运行的输出字节，不认证外部导入文件的作者身份。二者通过结构版本和内容哈希核对，不虚构额外派生父链。

失败不得写入成功候选记录；不覆盖旧对象。两个交换文件分别排他创建，不是跨文件原子事务；导出中断时可能保留已归档报告或先写出的文件，调用方必须检查退出状态和内容哈希，换新路径重试。报告记录解析警告，未尝试的 OCR、电路图、引脚与跨页条件理解明确 unsupported。测试包括合并列、缺单位/参数、重复表头、范围/脚注/布尔值、未知身份、上下文保留及 CLI 不覆盖。真实厂商文档实验另记，不以合成回归数当 AI 准确率。

论文关系：Hardware Descriptions 启发公共字段与有限适配器分离；DocEDA 启发结构与字段分别表达。这里没有复现论文模型、向量图形解析或通用电路识别。MuaLLM、BEIR 和 Lost in the Middle 的检索/模型效果仍需独立实验。
