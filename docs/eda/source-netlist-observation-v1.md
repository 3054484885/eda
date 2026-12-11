# 工程源与导出网表逐项对账 v1

日期：2026-12-12。M2/M4 进行中；交付离线来源对账，不关闭模块理解、设计生成或真实宿主验收。

## 用途与输入

将完整 `.eprj3` 文件夹工程中的器件、符号引脚、封装焊盘及 PAD_NET 声明，与显式提供的 `.enet 2.0.0` 导出逐项比较，为后续模块提取保留两侧证据。复用 [工程绑定](source-project-observation-v1.md)、[源对应关系](source-correspondence-v1.md) 和 [网表规范化](enet-normalization-v1.md)，不重新实现对象库或几何求解器。

从检出根目录的无 profile PowerShell 运行，输入输出均在 D 盘：

```powershell
. ./scripts/project-env.ps1
npm.cmd --prefix adapters/jlceda run build
node adapters/jlceda/build/source-project-cli.js --manifest D:/project/design.eprj3 --output D:/reports/new.json --analysis netlist --enet D:/exports/source.enet --board exact-board-uuid
```

`--board` 必须是该工程中精确存在的 board UUID。调用者声明网表属于这个 board；程序尚不能认证导出来源、工程修订、导出时间或图页覆盖。输出成功仅表示对账已运行；报告中的冲突不构成设计通过。

CLI 复用完整工程双次库存/字节比较、D 盘路径限制及独占输出。额外导出要求严格 UTF-8、1..4 MiB；保留 BOM 和原换行参与 SHA256，64 KiB 分块读取，对读前后文件状态及分析前后导出字节再检查。拒绝导出路径自身的符号链接。输入与输出路径之间的并发替换并非原子安全证明。

## 身份与连接规则

1. 仅以所选 board 内显式、唯一的 `Unique ID` 组织待比较对象；其他 board 不参与，同位号、型号或名称不充当替代身份。
2. **相同 Unique ID 不足以确认器件身份。** 在两个真实但无关的工程资料间观察到 `gge1` 等四个 ID 碰撞。候选还须逐侧满足：SCH 的 Device、Symbol 声明均与导出显式相同；PCB 的 Device、Footprint 声明均与导出显式相同。每个实际存在的侧都必须满足条件。
3. Device、Symbol、Footprint、Designator 任一可比较声明不同，状态为 `conflicting-component-claims`，停止整组引脚/焊盘连接。存在侧缺少上述交叉支持时为 `identity-unconfirmed`。空值、缺失和重复属性不继承库默认值。
4. 同 UID 多个 SCH 或多个 PCB 实例为 `ambiguous-source-identity`，不选第一项；多部件的合法合并尚未实现。
5. 只有 `identity-candidate` 产生引脚/焊盘号码候选。保持 `01` 与 `1` 不同；重复号码保持歧义，缺号引脚/焊盘另列。SCH 引脚仍须属于实例显式 PART；引脚名另作对比，不改写原值。
6. PAD_NET 先按实际局部 pad ID 收集全部声明，再核对模板号码，避免把同 pad 的矛盾号码声明过滤掉。没有声明、多声明、模板引用错误、号码重复分别保留。单一精确引用才比较导出 net 和 PAD_NET 的原字符串；大小写、空格和空串均不归一化。
7. 两侧空网名相等只表示两份声明相等，NC 意图仍 unknown。同名网络不证明铜连续、实体导线连接或正确器件 pin-map；pinSwap、实例覆盖与导线几何尚未消费。

这些检查是来源交叉支持，仍不能认证两个文件属于同一工程。即便全部相等，mapping/electrical/host verification 仍为 `not-run`，不得直接提升为可用于生产的模块。

## JSON 报告与覆盖

`kind=jlceda-source-netlist-observation`，包含完整源对应关系与原网表规范化报告。源侧引用为相对路径、文件哈希、文档 UUID、原行号及图元 ID；导出侧引用为原导出哈希与 JSON Pointer。嵌入报告保留原导出文本及解析后的工程源结构；工程文件的原始字节仍须通过完整工程快照保存，不能从解析报告重建。汇总数字不替代来源。

`bindings` 明确 source-only、export-only、ambiguous-source-identity、conflicting-component-claims、identity-unconfirmed、identity-candidate。缺 UID 的源实例与其他 board 排除数量单列。被阻止的组不输出引脚/焊盘连接候选，其完整实例、库和网表信息仍可在嵌入输入中查看。输出可能包含完整私有设计资料，只写本地 `.runtime`，不自动公开。

目前报告未作为新的基座记录类型或通用索引单元接入。后续归档须使用现有 CLI，保留完整工程快照与网表父链、许可和修订，而不是手写 records 或把此 JSON 当权威源文件。

## 实验、问题与范围

- 开发合成测试覆盖正例、空网名、前导零、错误/缺失 UID、跨板、重复实例/号码/属性、局部 pad 缺失/号码矛盾、原始导出 BOM/哈希、解析拒绝和实际 D 盘 CLI。它们是解析器夹具，不是可交付 EDA 工程或独立标签集。
- 真实反例：历史 SHTC3 文件夹工程与已归档的另一开源项目网表交叉输入。初版只比较 UID，错误产生四组身份候选、四组引脚号码候选和四组焊盘号码候选；器件/符号/封装/位号声明实际冲突。修正后输出四组 component conflict、零 identity/pin/pad candidate。初版与修正版输出均保留，禁止覆盖历史失败。
- 该反例是研发中发现并用于修正的开发回归，不能称盲测、独立准确率或跨域泛化验证；也没有同一真实工程的正向网表对账结果。
- 六份原始 SHTC3 文件哈希在该次原始反例观察前后相同。新适配入口不写源工程、不启动嘉立创、不执行模型。

私有证据目录：`.runtime/source-netlist-20261212/`。其中 `cross-project-negative.json` 是初版错误候选记录，`cross-project-negative-final.json` 是首次修正结果，`cross-project-negative-release.json` 是最终代码结果；`source-integrity.json` 和 `source-integrity-final.json` 为原件比较。实现和测试见 `adapters/jlceda/src/source-netlist.ts`、`adapters/jlceda/test/source-netlist.test.mjs`。

## 论文与下一验收

DocEDA 的文档/拓扑关联方向及 Hardware Descriptions 的跨源结构比较，为保留身份与两侧来源提供设计参考。本包实现的是确定性适配与声明对账，没有复现论文图像识别、自动拓扑提取或效果实验。MuaLLM、BEIR、Lost in the Middle 的检索/独立标签/证据使用实验不因本包而完成。

下一步需要同一工程、明确修订及页覆盖的真实导出见证，消费官方器件 pin-map 与实例覆盖，再建立模块的功能、边界、适用工况及实体连接。最终仍须通过 typed 宿主接口生成可编辑模块、保存、重载、新回读、连接/几何对账、ERC/DRC 和真实四层电源案例。
