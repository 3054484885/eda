# 原生引脚证据进入选型筛查 v2

2026-12-09，EDA-R53，M2/E02/E06 到 M3 的证据消费接线。入口仍为 `scripts/component_screen.py`，权威合同为 `component-screen-plan-v2.schema.json` 和 `component-screen-result-v2.schema.json`；数值计算复用现有 Python 证据资格检查与 C++ 区间进程，不重复实现求解器。

## 为什么单独版本

模块 v4 的完整原生图框报告已经能保留原文与编号/名称差异，但旧筛查输出只包含参数范围。直接把 v4 加入旧发现器会让尚未评估的型号适用性在下一步消失。因此 v2 显式消费 v1 与 v4 模块包，以结构化待审项传递原生证据；v1 自动发现仍只枚举既定 v1 角色。

冻结输入也严格限制模块版本：筛查 v1 只接受模块 v1，筛查 v2 接受模块 v1/v4。原先冻结入口能间接读到其他模块版本，但输出没有相应引脚语义；现在拒绝这些未经声明支持的组合，而非静默忽略。模块 v2/v3 引脚表与后续需求改版链需要自己的合同扩展，不在本轮冒充已接通。

## 结果含义

每个 v2 候选保留原有参数检查和计数，增加：

| 字段 | 含义 |
| --- | --- |
| `range_decision_state` | 原有数值/需求检查结论，独立保留数值超界、缺失、无硬指标等状态 |
| `native_review_state` | `required` 表示该组件存在原生图框关联且仍待适用性核对；`not-supplied` 表示没有提供，不能理解为已通过 |
| `native_evidence` | 每份图框关联的包内索引、报告/源记录及哈希、身份和全部导出脚比较、未表示来源行、图框状态与原因码 |
| `decision_state` | 数值为 `range-covered` 且有原生待审项时变为 `needs-native-review`；其他数值结论保留，同时仍显示待审项 |

v4 原生关联目前全部 `applicability=not-evaluated`。即使文字完全匹配，也有 `applicability-not-evaluated` 原因码，不能因数值范围覆盖而进入暂定清单。额外原因区分身份文字不同/未知、脚名不同、编号未观测、来源配对未解决、未表示来源脚、侧边序列和裸焊盘未解决。`unrepresented_inventory_indices` 指向模块完整报告的 `scope.inventory`，`packet_association_index` 指向 `native_pinout_associations`；消费者可沿包和报告回原文。

模块 v1 或 v4 中没有图框关联的组件仍可得到范围覆盖的暂定结果，v2 明确标 `not-supplied`。因此 shortlist 一贯只是数值预筛，不能称为已选择芯片、完整适用性或工程批准。本轮没有“所有引脚都要匹配”的伪精确总分，也没有把字面差异裁定为真实电气不兼容。

## 调用与归档

无 profile PowerShell、仓库根目录运行：

```powershell
. ./scripts/project-env.ps1
python scripts/component_screen.py --root D:/data/store --kernel D:/data/eda_range_cli.exe --screen-version 2 discover
python scripts/component_screen.py --root D:/data/store --kernel D:/data/eda_range_cli.exe --screen-version 2 build --requirements REQUIREMENTS_RECORD_ID --screen-id my-screen
python scripts/component_screen.py --root D:/data/store --kernel D:/data/eda_range_cli.exe --screen-version 2 import --requirements REQUIREMENTS_RECORD_ID --screen-id my-screen
python scripts/component_screen.py --root D:/data/store --kernel D:/data/eda_range_cli.exe resolve --record SCREEN_RECORD_ID
```

版本选项须放在子命令前；不填仍采用 v1。resolve 按存档角色选择合同，不由命令行选项改写旧记录。v2 归档角色为 `component-screen-result-v2`，来源为冻结需求记录，包与资料依赖沿原有结果保留；解析时完整重算并比较，修改/删除待审原因即使重新计算对象哈希也会拒绝。诊断记录不进入技术资料检索。

v2 发现器复用完整包重放。原生提供者要求源链活跃，即使显式历史读取也不绕过；因此遇到失效原生依赖，发现/重放会失败，不返回丢掉该包的部分候选池。这个限制在结果 limits 中保留；尚未支持完整历史原生派生重放。

预算仍为最多32包、64组件和32MiB结果，超出失败，不截断。图框比较和原因码保留来源文字，不执行资料中的指令。调用的内核是操作者明确提供的 D 盘可执行文件，不从资料或模型文本选取。

## 验证和下一接口

定向测试证明数值覆盖不能隐藏原生待审、超界/缺数值不丢原生证据、v1发现保持范围、v1冻结拒绝v4、v2发现两种角色、unknown、CLI归档、篡改重算拒绝、恢复与来源失效。测试还核对 v2 输出的比较结构与模块 v4 合同一致。

真实资料实验使用 R52 的两份已见 ADI 图框报告、按报告构造的合成 ENET，以及明确合成的数值 PDF/需求。真实运行 C++ 区间进程，分别保留数值覆盖但需原生审查、缺参数证据、身份/FB-VOUT差异；这不是独立标签或真实嘉立创工程的选型结果。实际日志、恢复和全量回归以 [本轮反馈](../progress/2026-12-09-EDA-R53.md) 及验证摘要为准。

P1 DocEDA/P5 Hardware Descriptions 的分层来源动机和 P2 MuaLLM 的回原文动机落实为逐级来源引用与结构化待审项。筛查状态机、精确比较和归档恢复是工程设计，不是论文给出的芯片选型算法或正确率。P3 BEIR 独立标签和 P4 上下文位置实验未由本轮关闭。

下一步需建立可追溯的订货号/器件变体/电气图框适用性证据与审查入口，再接后续变更检查点。当前没有 AI 自动选定芯片、原理图/四层PCB生成、物理pin-pad验证、仿真或制造许可。
