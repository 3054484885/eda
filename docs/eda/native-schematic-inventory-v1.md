# 专业版原生原理图库存与来源绑定 v1

EDA-R73，2026-12-10，进行中。当前消费者是已有的原理图工程生成与模块装配入口。它在 R72 的原始 ENET 约束之外增加原生符号、实例属性和引脚标签核对；不将原生记录观察解释为网络拓扑或宿主验收。

## 读取真实保存文件

`.eprj3` manifest 是工程入口，原理图设计数据还在同级目录的 `.esch2` 等文件中。本入口读取一份 `.esch2` 内的文档记录；完整工程归档继续使用已有 `snapshot-project`，不能仅复制 manifest。

在 D 盘检出中，用无 profile PowerShell 执行：

```powershell
. .\scripts\project-env.ps1
npm --prefix adapters/jlceda run build
node adapters/jlceda/build/native-schematic-cli.js --input "D:\eda agent\incoming\project\sch\Schematic1\P1.esch2" > .runtime/native-inventory.json
```

输入应替换为实际原理图源文件路径。CLI 只读文件并向 stdout 输出 JSON，不启动 EDA、不解析资料中的路径或命令、不修改原工程。输入、实际解析后的路径、工作目录和 TEMP/TMP 必须在 D 盘；非法 UTF8 拒绝，BOM 字节保留在来源哈希中。

输出 `kind=jlceda-native-schematic-inventory`、`profile_id=jlceda-native-static-inventory-v1`。`documents` 保存文档头、全部原始记录与活跃静态记录；`components` 保存页面 UUID、实例 ID、所选 PART、属性、嵌入符号及其引脚。记录位置包含从 1 开始的行号、从 0 开始且右端不含的 UTF8 字节范围、精确行引文。范围不含 CR/LF；原行存在结束 pipe 时引文保留该 pipe。源 SHA-256 计算覆盖完整输入，包括 BOM、CRLF 及末尾状态。

属性用数组表达。无该键、键存在但 value 字段缺失、null、空字符串和其他值不混淆；`value_state` 与引脚字段的 `state` 明确保留差异。不会用 Name 补 Value。Symbol 或 PART 无法匹配时 `symbol_resolution=unknown`，不编造引脚。图框仍保留原始 `symbol_doc_type=20`，库存观察不会将其认定为采购器件。

## 支持范围与失败行为

| 情况 | 当前行为 |
| --- | --- |
| LF、CRLF、BOM、末行完整 JSON 无记录终止符 | 支持，原始字节保持 |
| DOCHEAD 不带 ticket；非连续或倒序 ticket | 支持，不补票号、不按行顺序猜版本 |
| 原子空载荷 | 保存为 `payload_state=empty` 删除记录，独立于 JSON null |
| 同文档同 ID 再次出现，包括改变 type | 拒绝为 unsupported；尚未实现协作重放，type 不充当额外身份 |
| 重复文档、协作外壳、EDIT_HEAD、DELETE_DOC | 拒绝为 unsupported，不部分成功 |
| NET/RULE_SELECTOR/X_NET_GROUP 等指定特殊归一化情形 | 拒绝，避免遗漏协议别名规则 |
| 裸换行容错恢复、坏 JSON、重复键、包装后缀注入、非法数值/孤立 surrogate | 拒绝 |
| 不解释的普通原子类型与非原理图文档 | 保留原始记录，不能据此声称理解其业务语义 |
| 网络成员、导线连接、实例旋转/镜像坐标、封装焊盘 | 不推断；`network_membership=unknown` |

预算为源文件 4 MiB、20,000 记录、256 文档、JSON 深度 48、单载荷 200,000 个 JSON 节点、4,096 个源引脚、4,096 个实例。实例展开前再检查累计 16,384 个引脚和 16 MiB 序列化引脚数据，防止重复引用放大内存。预算只是运行边界，不是容量验收结论。

本机安装的协议源码与项目内格式 skill 用于核对分隔、EOF 和 ticket 语义。安装源码字节指纹与定位保存在私有运行证据；未执行、修改或重新分发厂商代码。旧 `schematic-readback.ts` 继续使用生成子集的严格规则，没有为通过历史文件而放宽。

## 接入已有网表模板与模块装配

新输入 `jlceda-native-enet-schematic-plan` 是明确的两来源包装，字段必须精确：

```json
{
  "schema_version": 1,
  "kind": "jlceda-native-enet-schematic-plan",
  "native_source_text": "原始完整 .esch2 文本",
  "native_source_sha256": "原始 UTF8 字节的 SHA-256",
  "enet": {},
  "components": [
    {
      "page_uuid": "来源页面 UUID",
      "native_component": "来源实例 ID",
      "target_component": "绘图模板组件 ID"
    }
  ]
}
```

以上只展示合同形状，`enet` 必须填完整的 [R72 来源约束模板](schematic-enet-source-v1.md)，不是空对象。`components` 必须覆盖全部绘图组件，各原生实例与目标组件在单个模块内一一对应。已有工程 CLI 的 `--input` 及 composition 的 `modules[].source` 都消费该包装；不另建工程生成器或几何求解器。

写输出目录前依次检查：原生字节哈希；既有 ENET/绘图完整约束；原生 Symbol/PART 可解析且 META.docType 为普通符号 2；原生 Designator/Value 是显式字符串并逐字匹配；所选 PART 全部引脚数量、脚号、名称和电气类型标签逐字匹配。漏 EP、`01` 改成 `1`、缺 Value、用 Name 代替 Value、图框充作电路器件等均拒绝。精确匹配是当前支持范围；没有做字段默认值继承和语言规范化。

输出仍由旧入口生成候选工程，`enet_source.native_schematic` 保留选中原生实例、属性、引脚及 locator。`pin_electrical_types=native-symbol-label-matched-not-electrically-verified` 只说明标签相等。两次模块实例化分别保留原始来源身份和最终位号，不重写原始来源。

必须同时理解以下状态：

- ENET 与绘图网络匹配，不表示原生 `.esch2` 的网络已被重建。
- `native_schematic.network_membership=unknown`，`cross_source_topology=not-verified`。
- `cross_source_project_identity=not-authenticated`：两个输入文本不是来自同一工程的认证证据。
- `source_authentication=not-performed`，`engineering_verification=not-run`。

旧 ENET 输入的输出字节和原有证据行为保留；新包装是可选路径。整个工程 CLI 输入仍限 1 MiB，嵌入文本的 JSON 转义及多模块重复会占用该预算。原生 CLI 单文件 4 MiB 不意味着整个装配入口也支持 4 MiB。

## 本轮实际证据及剩余工作

历史宿主保存的双层 SHTC3 开发夹具实际读取出 13 个文档、5 个实例、11 个实例引脚，5 条空载荷删除记录保留。U1 的 Value 缺失、Name 为 null，均没有补猜。该夹具不是用户选定的社区四层电源；许可 unknown，原件和完整 JSON 不公开。

合成两端器件模块经过现有 CLI 生成 4 脚候选与双实例 8 脚候选。另将历史 U1 缺 Value 输入用作负例，在创建工程目录前拒绝；负例里的 ENET 明确是合成数据，没有伪装成历史工程导出。完整历史工程快照、原生页、观察 JSON 与合成输入/回执通过现有不可变库归档、恢复并重算观察；这项实验不是生产适配器已接入记录解析的证据。

DocEDA 的文档/拓扑分层和 Hardware Descriptions 的精确身份组织方向用于来源分离；本轮协议读取和匹配规则来自安装源码、格式资料与工程决定。没有新增论文模型复现、BEIR 独立盲标、MuaLLM 检索收益或 Lost in the Middle 位置实验。

后续仍需把既有活跃不可变来源解析、许可和评测隔离接入生产入口，取得同一真实工程的原生源码与真实导出网表对照，再完成库/封装适用性、官方宿主打开保存重开、用户四层电源和完整赛题闭环。当前生成器继续排除 BOM/转 PCB；格式校验、宿主验证与电气验收必须分报。具体运行结果见 [R73 反馈](../progress/2026-12-10-EDA-R73.md)。
