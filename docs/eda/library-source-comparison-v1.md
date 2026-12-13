# 重映射符号与封装的源码行比较

日期：2026-12-14。M4 的内容核验组件，不关闭跨工程迁移。

`compareLibrarySources` 接收两份原始源码和显式 `docType/sourceUuid/targetUuid`，只支持 SYMBOL、FOOTPRINT。它不改写原件，不生成 EDA 源码，不调用写入接口，不选择“最新修改获胜”。每份原文最多 16 MiB、100000 行，每行最多 1 MiB；JSON 使用现有严格解析器拒绝重复键与不安全数字。

按 DOCHEAD 的类型和 UUID 精确选中内容。所有选中文档头都保留，要求相同来源内 revision 一致，并比较两边 revision。UUID、client、updateTime、editVersion、user、ticket 作为来源元数据保存，不用于几何内容相等判断；未知文档头字段和 firstTicket 直接拒绝。未验证用户元数据的业务含义。

图元保留 ID、类型、完整 payload 和除 ticket 外的 shell。只允许同一 ID 的完全相同记录重复；重复次数及原文行号保存。ID、类型、属性、坐标、焊盘形状、层号、网络声明、client 或 firstTicket 不同均不被忽略。出现重复 ID 冲突、删除、协作控制或多个 revision 时拒绝，不回放历史。该规则是保守比较子集，不代表厂商全部日志语义。

输出包含原文 SHA256、字节数、原始头、逐图元行号与内容、重复数和规范行内容 SHA256。`selected-library-rows-matched` 仅说明该子集的记录及 revision 一致；`content_equivalence_verified`、`device_association_verified`、`engineering_verified` 均为 false。源码可以含未知图元；完整图元语义、引脚到焊盘映射、电气适用性及制造要求不由该比较器判断。

真实开发对照使用49实验的原始单器件归档和公开API读取结果：符号17条唯一记录、封装45条唯一记录匹配，两者来源各有1条完全相同的重复 META。目标器件对象读取仍报错；未放行 UUID 替换、保存或跨工程复用。私有原件和完整比较报告保留在 `.runtime/lceda-4128-library-import-49/`，不随公开代码发布。

下一步将器件属性与关联的官方观测纳入身份映射合同，然后在目标宿主验证实际保存、关闭重开及独立进程回读；不得仅凭本结果把候选状态升级为工程验证。
