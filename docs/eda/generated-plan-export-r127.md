# 生成计划与嘉立创导出网表逐脚核对（R127）

日期：2026-12-11。状态：in_progress。本轮把已有生成计划与 ENET 解析接通，提供可执行的导出核对入口；整体 P0、参考电路生成和比赛目标保持开放。

## 实现与消费

复用 `schematic-readback.ts`、`validateSchematicSourcePlan`、`generateSchematicSource` 和 `normalizeEnet`，不另建网表解释体系。核对器从生成原子提取 Unique ID，按该身份匹配实际导出；位号只是被比较属性，不用作唯一匹配依据。核对精确器件集合、Unique ID、Designator、Value、Symbol，以及完整脚号、脚名、网络名，缺失/多余逐项记录。

报告版本为1；匹配为 matching-candidate，差异为 different，不支持/非法/不可取得的导出为 not-comparable。工程、电气与持久化验证仍 not-run。非法计划直接失败。plan_sha256 是校验后计划的 JSON 序列化指纹，并非原文件指纹；CLI 另存原输入文本 UTF-8 字节指纹，二者用途不同。

CLI `schematic-export-check-cli.js` 有界读取 D 盘计划和网表，只创建新的 D 盘报告，保留 expected/actual 差异。它不运行宿主；后续实际生成/修改链需显式消费结果，不因手动重放匹配便自动批准工程。

## 实际开发重放

本轮读取 R126 五份官方宿主实验 envelope，从 value.netlist 重新序列化生成本轮输入，并保留父 envelope 和派生输入的 SHA-256。原 envelope 不修改。它们不是原始 getNetlist 字符串，也不是本轮新增宿主调用。

| R126 输入 | 与原生成计划比较 | 差异 |
| --- | --- | --- |
| control-first | matching-candidate | 无 |
| control-reopened | matching-candidate | 无 |
| edit-probe | matching-candidate | 无；Name不是该生成计划已声明属性 |
| reopened-probe | different | 两个 Designator 对调 |
| repeated-probe | different | 两个 Designator 仍与原计划不同 |

五份均为同一合成两器件四引脚计划，不代表五个独立硬件案例。重开后和重复采集后仍拒绝改号结果，避免仅凭导出稳定误判锁保持。没有重新标注“改号后计划”来规避差异。

## 验证与限制

测试覆盖计划/枚举变化正例、改号/错网/错名/错值/错符号/缺脚多脚/缺器件多器件、非法身份/重复JSON键/未知版本。CLI验证差异非零退出、已有输出保护及非法计划/路径不产生输出。完整回归结果以阶段反馈的结束日志为准。

仅支持现有生成器的单页明确计划及 ENET 2.0.0；不推断网络等效、隐藏脚、多单元、多页或通用开源工程身份，不检查 Name、所有属性、pin-pad、物理铜连接、几何可读性、模型适用、ERC/DRC、仿真及制造。宿主重新编号的预防/回滚和生产失败前后快照仍缺失。本轮是工程对账，不是论文算法复现、自动参考图理解或AI准确率验收。

## 有限接口检查

本机官方文档标记 SCH_Netlist.getNetlist 已弃用，建议使用 SCH_ManufactureData.getNetlistFile。只读检查当前已安装 pro-api/api.js 显示前者实际已委托后者的消息总线调用；因此仅换包装方法不能作为改号副作用已消失的证据。对 annotation、编号、位号的有限文档搜索未发现直接控制重新编号的方法，不证明平台不存在该能力。原文响应、安装源码指纹与位置保存在私有运行目录；未复制发布安装源码。
