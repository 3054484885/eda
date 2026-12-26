# M4.1 N1/N2 来源闭包输入合同 v1

日期：2026-12-15。状态：`planned`。

## 目的

本合同定义 N1/N2 使用的 machine-readable source-closure input。它把完整 EPRJ3 sibling snapshot、原理图 primitive locator、Device/Symbol/Footprint 依赖、PCB 跨源佐证、ENET 导出范围和未决阻塞统一绑定起来。它是候选派生和后续依赖解析的输入，不是工程验证结果，也不授权 EDA 写入。

现有 `M4.1-A1.4-FOOTPRINT-AUDIT` 与 `M4.1-A1.4-COVERAGE-AUDIT` 只能作为 `evidence_refs` 指向的审查记录。它们没有被拼接或复制成闭包事实；闭包输入必须由原始快照和导出证据重新构造。

## 顶层合同

```json
{
  "schema_version": 1,
  "kind": "m41-source-closure-input",
  "closure_id": "sha256:...",
  "source_project": {
    "snapshot_id": "...",
    "root_sha256": "...",
    "revision": "...",
    "project_uuid": "...",
    "manifest_locator": "..."
  },
  "scope": {
    "inventory_state": "complete|partial|unknown",
    "electrical_state": "emitted-only|design-wide|unknown",
    "pages": [],
    "boards": [],
    "pcbs": [],
    "simulations": [],
    "exports": []
  },
  "primitives": [],
  "logical_components": [],
  "dependencies": [],
  "relations": [],
  "coverage": {},
  "blockers": [],
  "evidence_refs": [],
  "status": "candidate|blocked"
}
```

所有 ID、SHA-256、修订和 locator 都必须来自同一声明的 source snapshot 或被明确绑定的同修订导出。`closure_id` 是该输入的派生身份，不能替代任何来源哈希。

A1.2 独立修订校验器对单页见证至少要求四类工件：`manifest`、`schematic-page`、`pcb-page`、`enet`。缺少任一类，返回 `required-artifact:<kind>` 为 `unknown`，并阻断校验，即使现有工件的修订权威已通过。这个最低门槛只检查必需工件种类和提交行，不能证明页板绑定或全工程覆盖；闭包仍须核对范围内的每一页、每个 PCB 及其导出。

## 关键对象

### `source_project`

`root_sha256` 必须绑定完整工程目录清单，不能只绑定 `.eprj3` manifest。`manifest_locator` 只能定位清单证据，不能证明电气覆盖。完整工程包含 sibling source directories；复制或验证时必须保留原理图、PCB、仿真、panel 和配置文件。

### `scope`

`inventory_state=complete` 只表示 sibling 文件清单覆盖边界完整，不表示电气内容完整。`electrical_state=emitted-only` 表示只对列出的 page/export 负责；`design-wide` 只有在同一 project/revision 下有全页、层次和隐藏网络覆盖见证时才允许；缺证据必须为 `unknown`。空数组不是“没有页面/网络”，而是未提供该范围。

`pages`、`boards`、`pcbs`、`simulations` 和 `exports` 每项至少包含 `uuid` 或明确的 source locator、`state`、`source_hash`/`export_hash`（适用时）和 `evidence_refs`。导出项必须声明 `page_uuid`、导出范围、生成修订和内容摘要。一个 emitted ENET 不能代表整个 EPRJ3。

### `primitives`

每个纳入 primitive 必须包含：

- `primitive_id`、`logical_component_id`、`designator`、`part_id`；
- `source_locator`：工程相对路径、页 UUID、atom/block/record 定位、字段路径和 source hash；
- `identity`：Unique ID、parent ID、Device、Symbol、Footprint 的原始值；
- `pins`：每个脚的原始 pin ID、名称、端点/几何 locator 和状态；
- `state`：`observed|unresolved|conflict|unsupported`。

缺少 Footprint locator、缺少脚、同一逻辑多单元半选、无法绑定 page/revision 或只有 ENET 属性而没有 source locator 时，该 primitive 不能为 `observed` 闭合，必须产生 blocker。

同一板卡和图页上的多单元器件可额外记录 `pin_basis=device-symbol-part`。此时 `device_symbol` 指向 DEVICE META 的 `/attributes/Symbol`，`source_part` 指向该 SYMBOL 内的 PART。每条 PIN、脚号与脚名都保存自己的原子定位。程序按完整单元集合核对同页 Unique ID、Designator、Device、PART 和物理脚号。缺单元、重复编号、跨 PART 属性或歧义声明均不能补出模板脚。模板脚的 `net=null`，`intentional_nc=unknown`。

逻辑分组成立只允许该组为 `candidate`。实例缺少直接 Symbol 时，`identity.symbol` 仍为 `missing`，单元仍为 `unresolved`。模板不证明实际几何位置、封装继承、PCB 对应关系或同修订。N2 对新分组逐项核对投影和 device-symbol 关系，旧版冲突记录仍可只读回放。边界端点若只有一条身份未决记录，`boundary-locator.unresolved_identity` 可保留该原理图记录及其冲突原因，不能替代端点映射。

N2 对直接脚和模板脚采用同一项检查。每个实例的 Device、Unique ID、位号和 Symbol 状态须与独立投影相符。按 PIN 原子 ID 一一核对定位、脚号、脚名及各属性出处，来源脚保持 `net=null` 和 `intentional_nc=unknown`，网名由导出证据单独提供。即使输入已标为 `blocked`，删脚、重复脚、改写定位或伪造 NC 也会停止观察。旧版缺脚记录仅在多单元冲突、实例缺 Symbol 且同时记录该实例的缺脚阻断和该组的身份歧义时保留只读兼容。

### `logical_components`

逻辑器件必须显式列出完整 primitive 集合和选择依据。不能只列 U1 的一个单元来代表四单元器件。`primitive_ids` 不完整、重复或与 source candidate 不一致时，状态为 `conflict`，候选派生拒绝。

### `dependencies`

每条依赖必须声明 `kind`（`device|symbol|footprint|model3d|pin|pad|pin-pad|revision|namespace`）、source identity、locator、resolution、目标 namespace 和证据。允许状态为 `observed|resolved|ambiguous|absent|unsupported|unknown|conflict`。`absent` 只有在对应 namespace inventory 完整且查询边界正确时才可使用；未返回、无权限和覆盖不足均为 `unknown`。

### `relations`

关系至少覆盖：`primitive-device`、`device-symbol`、`device-footprint`、`pin-net`、`pin-pad`、`schematic-pcb`、`source-export`。每条关系带 `from_id`、`to_id`、`state`、`evidence_refs` 和必要的 `source_locator`。PCB 派生 footprint ID 只能标为跨源佐证，不能未经关系证明替代源库 Footprint UUID。

## 闭包门禁

以下任一项成立，输入必须为 `blocked`，不得交给迁移写入：

1. 完整工程 snapshot、project UUID 或 revision 缺失/不一致；
2. 任一纳入 primitive 没有可回到原始 source 文件的 locator；
3. Device/Symbol/Footprint/3D-model/pin/pad/pin-pad 的必要关系为 `unknown`、`ambiguous`、`conflict` 或覆盖未证明；
4. ENET page/export 与 source page/project/revision 无同源绑定；
5. `electrical_state` 只有 emitted-only，却声称 design-wide；
6. 空 net 被解释为人工 NC，或缺失脚被隐式补全；
7. PCB 佐证与原理图身份冲突，或板内派生 footprint ID 未保留其派生性质；
8. 任何清单截断、未加载页、隐藏层次块和未解析成员没有显式列入 `coverage`/`blockers`。

`status=candidate` 只允许在所有必需输入存在且没有 blocker 时使用；它仍不等于 `reviewed`、`engineering_verified` 或 `validated`。本合同不包含 DRC/ERC、保存关闭重开、制造能力或电气功能验收。

## 与论文及既有合同的边界

- DocEDA 对本合同的落点是把文本/版面/器件/脚/网/拓扑/locator 分开表示并回链来源；不表示复现其抽取模型。
- Hardware Descriptions 对本合同的落点是厂商/格式适配器与公共依赖字段分离，并保留版本、结构和冲突；不表示完成跨格式解析。
- MuaLLM、BEIR、Lost in the Middle 属于后续候选检索、qrels 和证据编排评测；本合同不产生检索准确率或长上下文效果结论。
- 既有 `module-evidence-packet-v1` 继续作为 candidate-only 包合同；本合同是其上游 source-closure input，不新建第二份模块包。

## N1/N2 当前落点

RA6E2 当前已经有完整 sibling inventory、U1/H2 的部分 source locator 和 PCB 跨源观察，但 ENET 只覆盖 Schematic1/P1 emitted 范围，Footprint/pin-pad 闭包与全工程覆盖仍未证明。因此可构造的输入必须是 `status=blocked`、`scope.electrical_state=emitted-only`，并保留这些 blocker；不能由现有报告摘要直接生成 `candidate` 或 `validated` 输入。
