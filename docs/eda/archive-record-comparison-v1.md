# 原生归档逐记录差异诊断 v1

消费者是 M4.1 的来源比较与后续人工/独立工具复核，提供者为 `scripts/compare_jlceda_archive_records.py`。此工具只读，不生成或修改 EDA 源码，不重放 CRDT，不归一化几何，不决定工程等价。

## 输入、配对与定位

命令：`python scripts/compare_jlceda_archive_records.py <archive.epro2> <完整封存工程目录> --output <D盘新JSON文件>`。所有路径限定 D:；拒绝链接、reparse、硬链接和覆盖输出。EPRU 解包仅在内存进行，复用现有 `audit_jlceda_archive_body._archive_member/_documents` 的严格解析。

设计文件后缀/文档类型范围沿用既有 `KINDS`，其它嵌入文档列入范围外清单，不假称已覆盖库闭包。按精确 `(docType, uuid)` 配对；一侧缺失或任一侧多次出现，保留全部候选定位并记 `missing-or-ambiguous`，不按文件名补证。

文档内 body 只按非空字符串 `id` 关联，**type 不参与键**，因此相同 id 换 type 会产生 `/shell/type` 差异。普通 id 按原文精确关联；字符串形式 JSON 数组 id 支持字符串、null、bool、安全整数及这些值的嵌套数组，规范化 JSON 空白/转义与安全整数表示，保留原 id。对象、非整数与超出 JS 安全范围的数值不模仿 JS Number 舍入，记 unsupported。任一侧规范键重复即为 `ambiguous-history`；无 id、非字符串 id、tombstone、DELETE_DOC、未知 shell 状态及显式 pend/revoke/history 状态保持 `unsupported`，不选择最大 ticket、不恢复被删除记录。DOCHEAD 单独比较 shell/payload，不要求其有 id。counts 统计诊断条目，未配对的 unsupported 行按各侧分别计数，不是匹配记录分母。

每一记录定位包含文件/归档成员、容器 SHA-256、物理行号（1 起）、行起始字节偏移（0 起）、文档内记录位置（DOCHEAD 为 0）、同身份文档 occurrence（0 起）与原始行 SHA-256。字段 JSON Pointer 针对逻辑 `{shell,payload}` 对象，例如 `/payload/text/y`；路径段遵循 RFC6901 的 `~0/~1` 转义。所有指针都指回具体输入行，不是归档 ZIP 里的物理文件偏移。

producer 另记当前比较工具与复用解析器的源码 SHA-256，便于在 Git 提交中定位可复算实现；代码摘要不认证执行环境或输入生产者。

## 字段与顺序

对象逐键、数组逐索引比较，缺失、null、bool、string、object、array、number 严格区分。数字保留原始 JSON 数值词法并以十进制精确值辅助分类；`1`、`1.0`、`-0` 与 `0` 的序列化差异不被隐去，不经过 JS Number 或二进制浮点舍入。数值输出用带 `json_type=number` 与 `lexeme` 的标签表示，避免报告自身损失精度。

shell（含 ticket）、payload 与 DOCHEAD 差异分别保留；原始行字节差异另外报告。仅格式/键顺序变化不会伪装成原始字节相等。唯一且可比较 id 的相对顺序单独报告，不把一处插入导致的整体位置移动当作多处字段修改；存在历史/未支持记录时顺序覆盖标为 partial。

`y/startY/endY/dotY1/dotY2` 等显式标量的精确反号可标为 `coordinate-sign-flip-candidate`，`yAxisDirection` 的添加/去除单列。`ELE_PLACEHOLDER` 另标 `placeholder-record-candidate`。这些仅用于导航：坐标标记与占位符格式文档提供解释线索，实际 4.1.128 实现/完整字段映射仍须独立核验。工具不会据此镜像、删除占位、跳过差异或返回工程通过。

当前宿主版本与较新格式资料的具体差异见 [4.1.128 格式观察](native-4128-format-observations.md)。特别是占位符的编号/排序状态不能因为名字或较新资料而被忽略。

## 有界结果与退出

结果固定 `schema_version=1`、`kind=jlceda-archive-record-comparison`、`engineering_verified=false`、`revision_authority=unknown`、`crdt_finalization=not-run`。`coverage=complete` 表示声明的设计文档范围及诊断项已全部枚举，不表示工程完整性。`state=blocked` 可与完整诊断并存，原因包括历史、缺失/歧义文档和不支持记录；无此类阻塞时也只有 `candidate-diagnostic`。

默认输出预算 8 MiB、字段差异预算 30000、递归深度 64；输入沿用每个 native 文件及归档 8 MiB，上限 512 个源文件、总输入 128 MiB。达到字段、递归或输出预算时，结果显式为 `coverage=partial/state=blocked`，包含 budget blocker，不静默丢弃后宣称比较完整。CLI 完整诊断返回 0（即使发现事实差异或 ambiguous），partial/读取/格式失败返回 2；调用者必须读取状态，不得把退出码 0 当成工程通过。

输出预算按所有最终字段和结尾 LF 的实际 UTF-8 字节计算，比较函数与 CLI 复用同一序列化入口。降级清空文档和范围明细后再次检查；若最小元数据仍超预算，返回 blocked/partial 错误且不创建输出文件，绝不写超限文件。

实际输入摘要在读取结束时再次核对，只覆盖可观察到的变化，不宣称原子快照或敌对并发防护。新输出采用 create-new，原始 EDA、EPRO2、ENET 和含私有身份的完整报告均留在 D: 私有运行目录。GitHub 只提交工具、合成测试、合同和经范围审查的统计。

本合同借鉴 DocEDA 的分层对象与证据定位；字段关联、预算和 CRDT 不最终化策略是项目工程决定。诊断结果不是论文复现、自动拓扑理解、pin-net/pin-pad、DRC 或工业验收。
