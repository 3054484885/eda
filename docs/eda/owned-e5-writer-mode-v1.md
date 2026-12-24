# E5 writer 宿主入口合同 v1

状态：实现子节点，非真实宿主验收。消费者为后续 supervisor-owned coordinator，提供者为 `owned-host-probe`；集成负责人维护此合同。

## 固定请求与兼容性

新增 `EDA_OWNED_PROBE_MODE=e5-writer`，仅执行既有原理图的 identity → save → persistence barrier → close → 独立 tab census。复用 editor 的固定模板，不接受 JavaScript、caller verified、任意操作或执行参数。

writer 必须提供 `EDA_OWNED_E5_WRITER_REQUEST`（隔离运行根下、input 工程外的全新请求文件）与 `EDA_OWNED_E5_WRITER_REQUEST_SHA256`，并提供既有 scoped supervisor、manifest、project/page/board、inventory 环境绑定。请求文件为严格 UTF-8、无 BOM、无重复 JSON 成员的 JSON，最多 8192 字节，仅允许以下字段，全部必填：

```json
{"schema_version":1,"kind":"owned-e5-writer-request","operation":"save-close-schematic","run_id":"supervisor-generated-run-id","project_uuid":"64 lowercase hex","board_uuid":"16-64 lowercase hex","page_uuid":"16-64 lowercase hex","inventory_sha256":"64 lowercase hex"}
```

run ID 限 1–128 个小写字母/数字/连字符且必须以字母或数字结尾。所有身份必须与此次 launch 的环境身份精确相等；request 摘要与 launch pin 相等。读取时拒绝链接、非文件、硬链接及越界路径。验证结果仅含上述标量的冻结副本，调用方修改原输入不能改变实际请求。文件与摘要 pin 仅约束本次输入，不认证请求生产者或工程来源。

`e5-tab-readonly` 原有只读行为不变；历史 `EDA_OWNED_E5_SAVE_CLOSE=1` 仍按原独立授权条件执行其既有诊断路径，不隐式转入新 writer 模式。writer 请求或摘要不得出现在 reader/其它模式；新 writer 模式拒绝旧 save-close 开关及其它 action 请求。新入口不使用 caller 结果升级任何状态。

## 可观察结果与失败

writer 保留完整工程 `project_files.before/after`、字节是否变化、added/removed/changed 精确路径。保存产生字节变化是可观察事实，不按只读输入不变规则直接拒绝；reader 与历史模式继续要求字节不变。输入清单仍在宿主启动前按 pin 校验。

report 记录实际请求及其摘要，writer 生命周期状态最多为 `tab-closed-process-exit-pending`，`engineering_verified=false`、`fresh_process_verified=false`、`process_tree_exit=external-observation-required`、`snapshot_seal=not-run`。失败保留原错误与已执行操作，不重试保存，不封存快照，不启动 reader。host dispose 和标签页消失不证明 OS 进程树退出。此入口尚未接通 coordinator/OS authority，也不建立 revision authority、pin-net、pin-pad 或 DRC 通过。

## 当前启动器接线

既有 `scripts/run-scoped-host-export.ps1 -E5TabBaseline -E5SaveClose` 现在生成新的 run ID、`e5-writer-request.json` 与 SHA-256 pin，并以 `e5-writer` 启动固定 host 模板；`launch.json` 记录原始请求、相对路径、大小和摘要。此启动器仍非 native Job coordinator，不认证进程树退出。

宿主结束后，启动器独立枚举原工程及 writer 副本：原工程必须保持逐文件字节不变；副本允许保存差异，但 probe 的 before/after、unchanged 布尔值及 added/removed/changed 精确路径必须与外部清单一致。`e5-writer-external-file-comparison.json` 保存外部对照，候选回执使用真实变化标志，禁止假填 true。请求、launch、probe 之间任一绑定不一致或生命周期状态升级都会失败。未指定 `-E5SaveClose` 的原有只读采集继续拒绝副本变化。
