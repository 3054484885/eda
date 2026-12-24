# E5 生产协调器合同 v1

状态：candidate 实现，工程门禁始终 blocked。所有输入与产物留在 D 盘；原工程只读。提供者为 `owned-e5-coordinator.ts`，消费者为固定 JSON CLI 和后续候选生命周期评估。

请求仅允许 `schema_version=1`、`kind=owned-e5-coordinator-request`、`source_root`、`output_root`、`runtime_root`、`runner_path`、`executable_sha256`、`bootstrap_sha256`、`manifest_name`、`board_uuid`、`page_uuid`、`timeout_ms`。路径必须规范、非链接、位于 D；output_root 必须全新且位于 source/runtime 之外。runtime 是已准备的隔离 `lceda-pro.exe` 目录，engine 必须匹配现有固定 SHA-256，入口必须为既有 probe bootstrap。CLI 仅接收一个请求文件路径，严格 UTF-8、无重复 JSON 成员；不接受任意命令、环境、JS、成功状态或回调。

协调器直接消费 `runOwnedE5HostChild`、`sealCompleteE5Snapshot`、`verifyE5Snapshot` 与 `copyVerifiedE5Snapshot`，串行执行：完整 intake 字节快照 → writer 新副本 → typed writer 保存关闭 → native Job 退出候选 → 独立最终 inventory → 保存态完整 seal → reader 新副本 → 新 Job/新宿主进程只读 project-export（EPRO2/ENET） → reader 退出候选 → 输入副本字节不变及原件/保存态复核。writer/reader 各有独立 run ID、路径型 project ID、主 PID 与创建时间；不同路径型 ID 不做伪相等。

每次启动前写 `launch-request.json` 固定输入，Job 完成后写 `job-result.json`、`launch.json` 与 `lifecycle-observation.json`。host 自产 `probe-result.json` 的 PID 必须对应 native Job root，engine/mode/run/page/inventory 均须匹配。writer 的 save/persist/close 与独立 tab census 只产生 host candidate；不得转译为 trusted verified。

`writer/final-project-inventory.json` 格式：`schema_version=1`、`kind=e5-writer-final-inventory`、`state=post-exit-byte-observation-candidate`、`run_id`、`pid`、`project_root=input/project`、`input_inventory_sha256`（保存前 A）、`inventory`（保存后 B）、`inventory_sha256`（B）、`writer_exit_observed_at`、`observed_at`。B 由 Job 退出后独立枚举，必须与 probe.after、保存态 seal 及 reader 输入清单相同。A、B 允许不同，不覆盖原证据。

reader 工件为 `reader/project-archive.epro2` 与 `reader/project-netlist.enet`；按原始 API 返回 bytes/digest 复算落盘，保留 `revision_authority=unknown`、`enet_page_scope=unknown`、`atomic_snapshot=false`。完整字节目录与有界宿主导出是不同覆盖分母。

最终 `coordinator-result.json` 状态为 `candidate-chain-observed` 或 `blocked`，`engineering_verified=false`、`engineering_gate=blocked`。缺独立来源/修订认证、完整页面语义、pin-net/pin-pad 和 DRC 仍明列 blocker。native Job 查询是直接进程采集候选，不能冒充独立权威。失败不重试，不在退出未知时 seal/启动 reader；保留失败诊断与原始产物。测试使用合成数据/真实文件函数或失败预检，真实 EDA 实验另报。
