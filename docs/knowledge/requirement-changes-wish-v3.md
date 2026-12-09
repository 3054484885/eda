# 派生许愿需求改版检查点 v3

EDA-R69 将 R68 的不可变 `wish-derived-requirements` 接到既有需求改版链。Python 负责证据重建与稳定 ID 映射，整项锁由既有 C++20 change 内核判断，数值预筛继续调用既有 range 内核与 component-screen v2。没有新增对象仓库，没有执行嘉立创宿主写入。

## 输入与入口

`scripts/requirement_changes.py` 的 `build_frozen`、`import_frozen`、`resolve_checkpoint` 和 CLI `build`、`import-frozen`、`resolve` 支持显式 v3。旧 `import-current --proposed FILE` 仍只支持 v1/v2，不把任意需求文件当作 R68 派生证据。

```json
{
  "schema_version": 3,
  "kind": "requirement-change-plan",
  "project_id": "power",
  "change_id": "revision-1",
  "previous_checkpoint_record_id": null,
  "root_requirements_record_id": "填写64位根派生记录ID",
  "proposed_requirements_record_id": "填写64位当前派生记录ID",
  "requirement_bindings": [
    {"requirement_id": "no-parallel", "claim_id": "corrected-negation"},
    {"requirement_id": "usb-position", "claim_id": "corrected-usb"}
  ],
  "locked_requirement_ids": ["no-parallel", "usb-position"],
  "packet_record_ids": []
}
```

示例 ID 为占位符，不能直接提交。bindings 必须覆盖当前 corrected response 的全部主张，claim ID 与 requirement ID 分别唯一；按 requirement ID 排序。锁与 packet ID 数组也必须排序。稳定 ID 由调用方明确声明，不由主张顺序、模型或相似度猜测。`model-semantic-review-required` 保留给系统，不能绑定给普通主张。

Genesis 的 root/proposed 必须是同一条 R68 派生记录；后续 root 保持不变，proposed 可以更换为新记录。v3 使用独立 genesis，禁止与旧 v1/v2 根声明链混用或降级。新记录应表达**变更后完整累计的产品需求**。把一句“改成 5V”自动合并到既有愿望的对话意图构建尚未实现，不能拿孤立增量输入当完整需求。

运行前在同一个无 profile PowerShell 进程加载 `scripts/project-env.ps1`，例如：

```powershell
. ./scripts/project-env.ps1
python scripts/requirement_changes.py --root D:/eda-data/knowledge --range-kernel D:/eda-tools/range.exe --change-kernel D:/eda-tools/change.exe build --plan D:/eda-data/change-plan.json
```

## 锁的实际语义

当前完整原话始终保留为 required、unimplemented 守卫，原话本身逐字保存。未锁守卫时完整愿望允许改变；守卫不能消失或降级。普通条目都使用 required，顺序规范为守卫在先、其余按稳定 requirement ID 排序；logical requirements ID 始终取 genesis。

每个主张生成以下规范 JSON footprint 的 SHA-256，并写入整项 origin：

```text
origin.kind = system-assumption
origin.text = wish-claim-lock-sha256:<sha256>
footprint = {quote, assertion, diagnostic_condition_assumption: conditions或null}
```

footprint 保留完整 typed assertion，包括否定极性、关系、峰值/持续模式、持续时间和单位。排除主张 ID、外层主张列表顺序、reviewer 身份，以及诊断假设的目标 claim ID 与说明 reason；这些仍单独保存在 provenance。typed assertion 内部的 conditions、备选 values 等数组仍按规范 JSON 原顺序参与摘要；内部顺序变化可能触发保守锁冲突。重新排列外层主张列表、更换主张 ID、修改说明文字不会凭自身改变工程锁，但修改实际诊断工况会改变锁。相同原文 quote 下把 forbid 改成 require、改变峰值持续时间，均会形成不同 footprint，由 C++ 整项锁判冲突。稳定 ID 重新绑定到不同主张同样不能绕过锁。

这是保守的字面及类型锁。它不求解自然语言等价；等价单位写法或 description 改写也可能冲突。没有证明某个锁就是用户真正想锁的工程语义。新增锁沿用旧行为：先对比继承的锁，再锁定当前版本的新条目；不能解除继承锁。

## 归档、重放和依赖

结果沿用既有 checkpoint 输出，并增加：

- `materialized_requirements`：当前规范化需求，供 C++ 内核与筛查器消费。
- `requirement_bindings`：稳定映射、typed footprint、摘要、诊断工况完整声明和投影状态。
- `derived_requirements`：根/当前派生记录描述及尚未接纳、尚未授权的状态。
- `source_dependencies`：根和当前派生记录及其全部显式来源依赖的合并描述。
- `implementation`：当前脚本和两个 v3 schema 的指纹。

复用现有不可变对象与记录、project URI、supersedes 和线性修订链。每次读取按序重建历史 predecessor，并与归档 JSON 精确比较。只重算一个新哈希不能让伪造 footprint、守卫、依赖、实现或结果成为有效检查点。Schema 检查结构，可信来源重建与精确比较提供跨字段和跨记录约束；二者不能替代对需求语义的独立审查。

当前目标默认要求其 root/proposed 的来源依赖处于 active；源 prompt、原始 stdout、schema 等间接输入也在范围内。历史读取可以观察失效来源，但 provenance 必须返回 inactive。历史读取、锁冲突和幂等重试都不能绕过 evaluation 隔离。旧祖先按历史条件重放，不把祖先失效冒充当前来源失效，也不把当前来源隐藏在唯一 derived_from 父引用之外。

冻结候选 packet 在冲突路径也解析依赖。冲突结果可 build 供诊断，但 import 在任何写入前拒绝。既有幂等、单 genesis、禁止分支、只增锁、时钟回拨拒写逻辑继续适用。模块 v1/v4 经 component-screen v2 处理；原生引脚未审项继续保留。

## 预算与边界

每个检查点最多 32 个条目（包含守卫），31 个显式绑定，32 个 packet；每次操作最多 32 个检查点、64 个候选组件、8192 次预留/直接 range 计算。嵌套 R68/R67 重放按每层 inspection 64 次、每个不同派生记录额外 96 次保守预留；实际调用通常少于预留。解析过的派生记录在单次操作内复用，随后按当前/历史模式重新检查依赖。change 调用每修订一次，最多 32 次；超出任何预算明确失败。

派生重放输入累计 32 MiB，来源/输入描述长度也计入，报告与计划保守重复计数；最多 512 条来源依赖。既有每项输入、输出及报告字节限额继续适用，输出过大拒绝，不截断主张。该限额是有界调用和字节预算，不是进程内存、磁盘容量或延迟服务等级保证。

完整原话守卫尚未解决，因此 `shortlist` 永远为空、`selection_decision=not-made`、`engineering_authorized=false`。数值工况是显式额外假设，不能当用户原话事实。峰值、备选电压、成本未知、层数、位置锁等不能降为已满足；R68 未实现投影继续保留。这里没有新增模型推理、人审、真实四层电源案例、自动选芯片、原理图/PCB 增量写回、ERC/DRC、仿真或制造验收。

## 验证范围

专项测试：`python -m unittest discover -s tests -p test_requirement_changes_derived.py -v`。覆盖稳定 ID 重排/改名、同 quote 极性/峰值变化、绑定冒名与缺失、完整守卫、来源失效及历史 evaluation 隔离、伪造重放、预算、增锁、分支和数值重筛。输入为合成修正声明，不能据此计算模型准确率或宣布工业认证。实际保留模型运行上的重放实验、全量回归和阶段发布证据由阶段报告记录。
