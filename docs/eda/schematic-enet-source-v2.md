# 原生与 ENET v2 的显式模块原理图候选

日期：2026-12-10。R84 将真实原生静态归档 v2 与 ENET v2 接入现有专业版原理图生成器。输入仍由调用者明确选择器件、绘图几何和模块边界；不是自动模块发现、自动选型或完整电源设计。

实现：[schematic-enet-source-v2.ts](../../adapters/jlceda/src/schematic-enet-source-v2.ts)。经现有 `schematic-project-cli` 使用，版本路由保持 v1 行为。完整输入 UTF8 预算为 16 MiB，原生与 ENET 解释器继续执行各自预算；超过预算、混用版本或错误在创建输出前拒绝，既有输出不覆盖。

## 版本化输入

顶层精确字段为 `schema_version=2`、`kind=jlceda-native-enet-schematic-plan`、`native_source_text`、`native_source_sha256`、`enet`、`components`、`boundary_ports`。

`enet` 精确字段为 `schema_version=2`、`kind=jlceda-enet-schematic-plan`、`source_text`、`source_sha256`、`drawing`、`components`。`drawing` 继续采用既有 v1 几何合同。其组件映射为 `source_component`、`target_component`、`designator_property`、`value_property`；顶层原生映射为 `page_uuid`、`native_component`、`target_component`。

每个边界声明包含 `net`、`target_component`、`target_pin`、`external_peers`，最后一项为完整 `{component_id,pin_id}` 集合。边界端口必须为单脚 `Terminator` 符号；它是新图纸中调用者声明的接口，不能解释为原工程存在该器件或外部电路已被复制。

## 来源与拒绝规则

重新解释原始文本并核对双哈希。每个选中源器件唯一绑定目标；位号/值逐字核对，原生 Unique ID 对应 ENET component ID，原生 Designator 一致，ENET 必须明确报告与原生符号 UUID 相同的 Symbol。所有脚号、原生名称与电气标签必须与绘图一致。ENET 空名称保持 `unreported`，绘图可以使用已对照原生标签，不回填原导出。

未解实例属性、选中脚的默认/实例 `NO_CONNECT`、未解释 Pin Number/Name/Type 覆盖、空导出网络均拒绝。没有推断最终有效 NC。边界网络必须列全所有外部 peers；遗漏、虚构、重复和端口复用拒绝。每条目标网络严格对应所选源脚及显式端口，所有目标组件均须有来源或边界声明。继续使用既有几何检查、工程生成及落盘引脚/网络对账。

来源哈希仅绑定字节。跨源工程身份仍 `not-authenticated`、拓扑同步仍 `not-verified`，宿主与电气状态保持 `not-run`。生成符号几何来自调用者，没有复制原始外形，没有确认精确库、封装或 pin-pad 资格；既有 emitter 的 Add into BOM/Convert to PCB 仍为 no。

## 真实实验与未过关口

OpenBattery 固定 revision 的 U10 研发输入生成了 4 目标组件、7 脚、3 网络的候选；外部 peers 分别为 +5V 2、GND 65、+3V3 22。落盘一致性与 pin-net 对账均为候选匹配。对应 PCB ENET 缺 Symbol，明确拒绝且未创建输出。这个工程不是用户尚未确定的正式四层电源案例。

75/75 图元 schema 检查通过，4 条 DOCHEAD 有裸名 schema 回退警告。整页通过技能与安装版校验；父配置安装版通过，技能严格检查缺 `folder` 而失败，跨文件引用仍 `REF_UNVERIFIABLE`。没有添加猜测字段、修改校验器或使用 lenient 将失败变成功。项目内 easyeda-format 技能要求整份源码 `ok: true` 才可交付，因此此处仅记录候选实验，不能称完整工程通过格式验收。实际技能路径为 `D:/eda agent/.agents/skills/easyeda-format/SKILL.md`。

本 v2 入口尚未接 Python 持锁基座生成/归档 worker，真实生成产物留在私有 `.runtime/r84`。不建立另一套对象库，不宣称已核验活跃记录/许可/评测隔离或入库。下一步为显式接入现有权威消费者、精确库资格及严格配置与官方普通宿主回读。

DocEDA/Hardware Descriptions 仅提供结构、身份与来源分层的启发；本轮没有论文算法复现、模型准确率、检索收益或独立盲测结论。完整状态见 [R84反馈](../progress/2026-12-10-EDA-R84.md)。
