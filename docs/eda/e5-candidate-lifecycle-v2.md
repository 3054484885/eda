# E5 候选生命周期 v2：输入库存与保存态库存

状态：实现合同，不是 E5/A1 工程验收。提供者为受控宿主启动器及生产协调器，消费者为 `scripts/build_e5_candidate_receipt.py`。机器合同为 [m41-e5-candidate-lifecycle-v2.schema.json](../../knowledge/schemas/m41-e5-candidate-lifecycle-v2.schema.json)。

旧 v1 把 writer 启动时库存 A 与保存后封存库存 B 强制相等，因而拒绝正常 A→B 保存。v2 保留 A 作为历史输入身份，另核验 writer 退出后的 B、封存 B 与 reader 输入副本 B；不删除旧门禁或把调用方提供的 `after_sha` 当作原件。

## 外部保存态生产者

`--writer-final-inventory` 指定 writer 运行目录内的 `final-project-inventory.json`；它必须与 `--writer` 候选回执位于同一目录。其字段严格由机器合同 `$defs.writerFinalInventory` 定义：

```json
{"schema_version":1,"kind":"e5-writer-final-inventory","state":"post-exit-byte-observation-candidate","run_id":"writer-run-1","pid":42,"project_root":"input/project","input_inventory_sha256":"64 lowercase hex A","inventory":[{"path":"design.eprj3","bytes":1,"sha256":"64 lowercase hex"}],"inventory_sha256":"64 lowercase hex B","writer_exit_observed_at":"2026-01-01T00:01:00Z","observed_at":"2026-01-01T00:01:01Z"}
```

生产者须在实际 writer 退出观察之后重新枚举整个隔离工程。`run_id/pid` 精确绑定 `launch.json` 与 `lifecycle-observation.json`，`input_inventory_sha256` 绑定 launch A，退出时间精确等于 lifecycle 的 `observed_utc`。库存行只含按顺序排列的 `path/bytes/sha256`，以 UTF-16 码元排序路径；摘要为 UTF-8 紧凑 JSON 数组的 SHA-256，与既有 TS 生产者编码一致。

该记录只说明外部收集程序的保存态观察，不认证进程树退出、宿主来源或修订权威。手工填写、同目录侧车、签名字样或 `verified=true` 均不升级它。历史输入 A 的原始字节可能已被保存覆盖，v2 保留其启动/宿主 before 观察，不伪称从当前 B 字节重建了 A。

## v2 消费关系

有 `--writer-final-inventory` 时输出 schema_version 2；没有该参数继续执行旧 v1 路径，旧结果只有历史一致性含义，不能以此绕过 v2。

v2 固定读取 writer/reader 各自目录内的 `launch.json`、`lifecycle-observation.json`、`probe-result.json`，以及调用者选定的候选回执。writer 与 reader 的 run/PID 必须合法且不同；侧车与候选回执须逐项绑定同一运行。reader 项目 ID 可以因目录变化而不同，不能强制等于 writer ID。

消费者实际重算以下目录的完整库存，而非只比较声明摘要：

- writer 目录下 `input/project`：须等于 final B 和 writer probe 的 `project_files.after`；probe before 的库存摘要须等于 launch A。
- seal 文件旁 `project`：须等于 seal 自身完整库存、final B，并只有一个精确的 EPRJ3 manifest；seal 的 source_run_id 必须等于 writer run。
- reader 目录下 `input/project`：须等于 seal B、reader launch 库存和 reader probe before/after，reader 必须声明且实际满足字节未变。

读取前后均拒绝路径穿越、链接/reparse、硬链接、非法 Windows 路径、重复大小写路径、不完整或超预算库存。JSON 拒绝重复成员、BOM、非法 UTF-8、非 JSON 数值；PID/字节数拒绝 bool 与不安全整数。时间必须有时区，顺序为 writer 启动 ≤ writer 退出 ≤ final 观察 ≤ seal 创建 ≤ reader 启动 ≤ reader 退出。原始文件在读取/核对期间改变则拒绝。

实现会在结束时重读所有已消费侧车的原始字节，并重新枚举三个项目目录；仅能拒绝在这些观测点发现的变化，不构成原子快照或敌对并发写入防护。任何来源/OS 权威仍需单独核验。

结构损坏或无法安全读取时退出 2，不创建候选成功文件；可解析但不匹配的证据生成 `blocked` 回执并退出 2。通过时只生成 `candidate`，退出 0；`engineering_verified=false`、`producer_authenticated=false`、`revision_authority=unknown`、`process_exit_authority=unverified` 固定不变。输出采用 create-new，不覆盖既有回执。

`--verify` 兼容 v1/v2 的 `receipt_sha256` 自校验；返回的 `valid` 仅代表这些回执字节的 checksum，不能说明输入证据仍存在、生产者可信、完整生命周期发生或工程正确。重放完整验证必须重新提供全部输入与实际项目目录。

本节点借鉴 DocEDA 的分层来源和 Hardware Descriptions 的身份/修订保留；库存编码、生命周期和候选门禁是项目工程决定，不是论文效果复现。没有模型、检索准确率、pin-net/pin-pad 或 DRC 结论。
