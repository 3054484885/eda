# 数值指标的不可变 JSON 归档与复验 v1

日期：2026-12-09。EDA-R18 消费 R17 的模型运行目录，从原始波形重算数值，再按显式 JSON 指标计划评测。目标是为后续改版复验建立可重放的数值证据；本轮没有证明模型适合精确芯片或成品电源。

## 权威数据与复算

```mermaid
flowchart LR
  A[R17 请求 / 网表 / raw / 日志 / 报告] --> B[来源包及实现身份核对]
  B --> C[重新编译网表与解析 raw]
  C --> D[显式 JSON 窗口 / 采样要求 / 数值阈值]
  D --> E[逐指标 pass / fail / unknown]
  E --> F[不可变运行包 / 计划 / 结果]
  F --> G[恢复后重新解析与重新评测]
```

原件对象仍不可改写。新增 [运行包 Schema](../../knowledge/schemas/spice-model-run-bundle-v1.schema.json) 保存逐文件记录 ID、哈希和长度；包及每个产物绑定同一个模型证据包。评测计划与结果采用 `evaluation-report` kind，原始运行产物和运行包采用非搜索 `pipeline-run`。不会改变公共资料索引的 active 规则。

评测结果具有版本化 JSON 计划。节点、统计量、时间窗口、最大采样间隔和闭区间上下限必须明确声明，具体合同见 [数值评测合同](spice-numerical-evaluation-v1.md)。计划绑定报告**原始字节**的 SHA-256。空阈值或空采样间隔要求保持 unknown；不会根据模型输出自动补出容易满足的阈值。

读回不信任保存报告里的数值摘要：重新解析模型证据包、重新编译输入网表和节点映射，核对原始请求、网表、启动配置、主要实现/Schema、流与文件哈希，再从 raw 解析并比较报告的数值。改变报告数字后重新计算内容哈希，仍不能绕过重建检查。包的模型祖先必须与请求实际绑定的来源包完全一致。

随后从原计划重新计算指标，并与保存结果比较。当前实现和 Schema 身份也属于结果；升级后重放历史记录需要原工具快照或对应 Git 版本。重建不重新启动 solver，不认证当时执行者，也不证明原始报告确由声称的 solver 产生。运行输入属于调用者提供的、未经身份认证的证据。

## CLI

在项目根目录使用 no-profile PowerShell，先加载项目环境，所有目录均在 D 盘：

```powershell
. .\scripts\project-env.ps1
python scripts/spice_evaluation_store.py --root D:/path/to/knowledge import --run-dir D:/path/to/model-run --plan D:/path/to/metric-plan.json
python scripts/spice_evaluation_store.py --root D:/path/to/knowledge resolve --record <evaluation_record_id>
python scripts/evidence_base.py --root D:/path/to/knowledge index
python scripts/evidence_base.py --root D:/path/to/knowledge doctor
```

报告必须来自支持的 R17 模型入口；本版未接入理想电路报告。新目录读入最多八个允许文件，每个不超过 16 MiB、累计不超过 32 MiB，拒绝额外文件和符号链接；评测计划最多 1 MiB。文件读取预算不是整个 Python 进程的峰值内存配额，也不是操作系统沙箱。

导入在原件/指标验证通过后才写权威记录；磁盘 I/O 中断可留下有效的父记录，最后结果记录存在且可重算才表示一次完整评测。相同内容重复导入复用记录。计划阈值改变产生新修订，保留旧记录；默认读取要求评测及来源仍有效，`--historical` 显式重放旧记录，同时返回当前 active=false。

资料 active 默认排除评测记录，因此评测接口在自身局部检查评测修订与父链，依旧让资料接口负责源包当前态。这个局部修订检查不会使评测文本进入搜索，也不会让评测记录改变资料来源的有效性。CLI 的退出 0 表示归档或重建成功；逐指标数值是否满足要求，应读取 JSON 的 state，fail/unknown 也可以成功归档。

## 验证范围

实际协议是 [verify_spice_evaluation.py](../../scripts/verify_spice_evaluation.py)，完整原件与日志仅位于 D 盘私有 `.runtime` 目录；公开范围限代码、合同、脱敏摘要及反馈。协议复用此前 R17 五组真实输出，没有新增 solver 调用。

开发比较检查标称电压的范围满足、改反馈电阻后超出原目标、启动尾段最后实际样点，以及负载变化前后样点均值与观察窗口内样点跨度；失败求解与缺采样间隔要求保持 unknown。启动尾段样点满足范围，不等于启动时间、过冲或稳定性验收。样点均值不是时间加权平均；没有插值或连续时间保证。

这些阈值设计时已见过 R17 数据，是开发验证，不能称作独立留出测试或原厂保证。所有模型问题原样随结果保留，状态持续为 `engineering=unverified`、`applicability=not-evaluated`、`threshold_origin=caller-declared-not-independent`。

P1/P5 用于参数、来源、结构与派生结果分层；P2 回原文用于模型关联重建；P3 的标签/评测隔离原则对应排除评测记录及后代。数值公式、窗口和局部修订机制属于工程决定，不是上述论文验证过的仿真准确性。独立检索标签、P4 上下文位置实验及真实硬件对照本轮未新增。S09/E12、真实宿主和用户四层电源闭环继续进行中。
