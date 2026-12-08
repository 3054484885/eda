# 需求修订、整项锁定与候选复验 v1

日期：2026-12-09。EDA-R10 在 R9 的 JSON 需求与本地器件初筛上增加不可变 checkpoint。用户改变需求后，以显式前驱计算差异、保留旧锁，再对冻结本地候选集合重新检查参数。当前支持结构化需求，不自动解释自然语言；这也是 S01/S10、K02 的先决组件，尚未完成原工程增量改版。

## 权威合同与计算边界

四份机器合同位于 `knowledge/schemas/`：`requirement-change-request-v1`、`requirement-change-result-v1`、`requirement-change-plan-v1`、`requirement-checkpoint-v1`。前两份是 Python 与 C++20 的接口，后两份是提交计划和单记录归档。嵌入的 R9 product-requirements 合同有漂移测试；没有新增另一套存储。

- C++ `core/change` 比较两份完整需求、检查整项锁、产生需求差异与保守复验集合；数值范围预检直接复用 `core/range` 库。Python 不重写设计计算器。
- Python `scripts/requirement_changes.py` 读取不可变证据、核对版本链和前驱，分别调用两个显式指定的本地可信 executable，复用 R9/R8 进行实际候选筛查，并归档或重算。
- 原始 PDF、原生 EDA 工程及快照仍是原始证据。JSON 结构便于模型交换，但不会自动产生检索准确率、工况适用性或工程正确性。

调用者仍须声明 `requirements_id`、完整 `items`、参数名、条件及来源类型；`user-declaration` 的 quote 必须在 intent 中，不能用它认证真实用户身份。没有在线社区发现、自动最终选型或人审签名。

## 整项锁和变更状态

锁通过 requirement ID 绑定整个 item，包括 `id/priority/origin/criterion`。已锁项改变优先级、条件、范围、单位表示、来源或被删除均为冲突；改名表现为删除加新增。即使两个单位表示数值等价，也没有绕过锁的豁免。新增锁可以绑定本次新增项，锁只增不减；本轮没有解锁操作。

`product_intent` 和 item 顺序是单独报告的全局变化，不属于整项锁。更改 intent 仍必须满足原有 user-declaration 引文约束。该边界不是板框、坐标、封装、网络或模块锁的实现。

| C++ status | 含义与归档行为 |
| --- | --- |
| unchanged | 需求内容无变化；新增锁或新冻结证据仍可形成下一修订 |
| changes-allowed | 需求变化未违反既有锁，允许进行候选复验并归档 |
| lock-conflict | 输出锁检查，screening_state=not-run-lock-conflict；导入拒绝，不新增对象/记录 |
| invalid | 协议或需求非法；拒绝，不作为成功改版 |

合法请求的冲突进程也退出 0；业务消费者必须检查 status。任意需求或全局变化时，C++ 给出全部 proposed requirement IDs；Python 对每个接受的 checkpoint 都重跑全部冻结候选，包括 unchanged 情况。这是保守全量参数复验，没有声称精确的物理影响传播。

## 不可变链、分支和幂等

每个 checkpoint 为 `pipeline-run`，metadata role 为 `requirement-checkpoint-v1`，source URI 为 `requirement-checkpoint://<project_id>`，license 为既有复合证据声明。header `derived_from` 总是最初 root requirements，header `supersedes` 恰为前驱或 genesis 的空列表。前驱另存在计划内，不能把新版派生于已 superseded 的旧 checkpoint，否则基座活动规则会连带隐藏新版。

读取时扫描整个非评测项目图，要求唯一 genesis、唯一 change ID、同一 root、连续修订和单一链。即使通用 latest 规则只显示一个头，也不能隐藏兄弟分支、孤点、环或第二个 genesis。保留 URI 的错误 role 同样拒绝；重算验证规范载荷，重哈希篡改 shortlist、锁、差异或内核身份也不能通过。

同一 store 写锁覆盖完整的读头、核对前驱、重算和单记录写入。两个不同请求竞争同一前驱，只有先提交者成功；相同请求重发得到同一 record ID。`change_id` 是调用者稳定请求标识：相同 ID、不同逻辑或冻结计划拒绝。

`import-current` 仅对全新请求枚举当前有效本地 R7 包；重试先匹配原意图，复用原冻结池，再进行历史重算，先于旧前驱拒绝。旧成功请求在后续修订之后重试仍返回旧 ID 和实际 active=false，不会被重新提升。新提案则必须基于当前头。冻结集合不认证全库或开放世界完备性。

## 当前与历史策略

默认 resolve 必须是当前活动头，root 和本次冻结包的完整依赖也必须活动。祖先以历史方式重放，保留字节、合同、评测隔离和锁继承验证，但不要求其古老手册仍是当前修订。因此旧资料过期后可以用新的当前输入继续改版。

显式 `--historical` 能重放旧记录，不绕过评测隔离；返回 provenance.active 和 historical_access。root/前驱/候选及其派生后代不能从评测排除域逃逸。旧记录和原始证据不可手改，新增资料或修订均通过既有 CLI 导入。

通用 store 用 `ingested_at` 参与活动版本选择。导入在写前检测相对前驱的时钟倒退，拒绝且不写；返回新增记录的实际 active。系统时钟若在预检与落盘间跳变，可能留下非活动新记录，本轮不自动重写时间或修复不可变链。部署需稳定时钟，不能将这种有限检测描述成分布式时序保证。

## 精确 JSON 与运行预算

对象键顺序不影响规范 JSON，字符串和类型保留；整型 `1`、浮点 `1.0`、布尔 `true` 是不同锁值。C++ 从原始 token 解析精确 Decimal，`1.0/1.00` 是相同浮点值，`1.00000000000000001/1.0` 不同。Python 原始入口拒绝会在序列化时失去精度的 JSON number，`1.00000000000000001` 和下溢均拒绝；关键精确量应使用 decimal string。此前上游已舍入的数值无法恢复。

分别固定 range/change executable 的 SHA256，校验每个子计算和操作前后身份；重放要求同一 caller-trusted executable。路径只来自命令参数，证据中的路径不会授权运行程序。哈希只是出处，不是二进制签名或授权认证。

每项目最多 32 checkpoint，每需求最多 32 项、每池最多 32 包/64 组件；每操作最多 8192 个 range 调用，预检和祖先重放也计入；JSON 计划/结果最多 32 MiB，单内核请求/响应最多 4 MiB、10 秒超时。超限明确拒绝，不截掉候选或历史。链长与证据规模共同决定可用预算，不能把各上限相乘后宣称全部同时可用。没有大规模/总延迟 SLA 或工业认证。

## 使用

在 D: checkout 中运行，所有项目可控输出也写 D:：

```powershell
. .\scripts\project-env.ps1
.\core\range\build.ps1
.\core\change\build.ps1

# requirements-root 为通过 R9 import-requirements 已归档的 root ID。
# proposed.json 是完整 product-requirements-v1，genesis 必须与 root 一致。
.\.venv\Scripts\python.exe scripts/requirement_changes.py `
  --root D:/eda-store --range-kernel .runtime/range-k1-kernel/build/eda_range_cli.exe `
  --change-kernel .runtime/change-k1-kernel/build/eda_change_cli.exe `
  import-current --project-id power-case --change-id initial `
  --requirements <requirements-root> --proposed D:/work/proposed.json --lock vin
```

后续 import-current 传 `--previous <current-checkpoint>`、新 change-id、完整 proposed，以及全部继承锁和新增锁。`build --plan <frozen-plan.json>` 只计算，不归档；`import-frozen` 归档冻结计划；`resolve --record <id>` 重算，历史读取加 `--historical`。语料改变后按既有接口 rebuild index 并运行 doctor；pipeline-run 不进入检索文本。

可复现合成恢复链：

```powershell
. .\scripts\project-env.ps1
.\.venv\Scripts\python.exe -O scripts/verify_requirement_change_chain.py `
  --range-kernel .runtime/range-k1-kernel/build/eda_range_cli.exe `
  --change-kernel .runtime/change-k1-kernel/build/eda_change_cli.exe `
  --run-dir .runtime/jlceda-r10-chain/my-fresh-run
```

运行目录必须新建。该链验证需求、锁、候选和备份恢复；模型调用及真实 EDA 设计写入均为 0。论文的参数/出处分离与原证据回链支撑证据组织方向，整项锁、版本链、幂等和 C++ 差异算法是工程设计，五篇论文没有证明这套改版机制。E09 原工程保锁、E10 制造交付及真实四层电源案例仍待验。
