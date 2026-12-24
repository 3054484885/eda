# 4.1.128 格式与接口观察边界

日期：2026-12-24。用途为解释本轮独立回读的原始差异，不是批准归一化、工程等价或 A1 放行。原始厂商包与工程数据留在 D: 私有目录；公开本文仅给出方法、版本和限制。

本轮参考了已有 D: 格式技能。该技能自称 1.5.0，内容与本机安装材料的版本不能自动等同。最终以本轮实际 4.1.128 包内组件和已冻结工程字节作分开核对，不重新下载或复制一套技能。

| 项目 | 实际观察 | 对比较器的约束 |
| --- | --- | --- |
| 原理图 Y 轴表示 | `pro-mgr/4.1.85.b8b1afef/js/project-worker.js` 存在原理图族、按图元分派的 Y 字段翻转表；读取显式 `yAxisDirection=up` 时翻转列出的字段并移除此标记 | 精确反号和标记差异可列为表示变化候选。不能据此翻 PCB、忽略任意数值、rotation 或 isMirror，不能在比较前覆盖原件 |
| 占位记录 | `pro-pcb/4.1.103.72219a9e/js/pcb-main.js` 的一致性变更处理会读取 `ELE_PLACEHOLDER.dataType/max` 并更新编号状态 | 与技能中“没有读取语义”的泛化描述存在版本/范围差异。不得无条件过滤占位记录；缺失、ticket、dataType、max 变化均保留 |
| 行顺序与历史 | 既有来源 parser 不负责 CRDT ticket/pend/revoke 最终化 | 逐 ID 字段相同的相对顺序差异只列候选；重复 ID、tombstone、DELETE_DOC 或其它历史状态不得靠排序、最大 ticket 或删除行变成通过 |
| 持久化等待 | 本机 worker 的等待循环检查文档及 manifest 队列，成功响应只保留 `waitedMs/pendingDocs` 等有限字段 | 不能强制要求响应含它没有返回的 `pendingManifest=false`。成功等待也不是不可变修订见证 |
| 修订候选 | SDK 的 `lastModifiedAt` 在离线场景可表示最后打开时间；`lastPersistAt` 是落盘时间。静态找到的 `getSnapShot()` 返回不完整占位结构 | 时间戳、函数名字、全新进程和自建 snapshot ID 均不能认证完整工程修订。未调用内部写入/历史恢复接口来伪造见证 |

两份直接静态核对材料的 SHA-256：

- `project-worker.js`：`cbf1980b6c0399e4d61180c295170d7ef39456f2a45109167bb4e09cd33afdce`。
- `pcb-main.js`：`30ba7e44a107ef3f5688af0ec0a7a57fd3c202c1cc80320ff0f21cd78fe2b3ef`。

这些摘要标识本次读取的组件字节，不证明来源认证、所有代码分支实际执行、供应商行为稳定或设计正确。未穷尽产品的全部内部/云端能力。后续若找到真实可独立复读的 revision→artifact 接口，仍需版本化输入、准确工件/摘要/范围绑定和替换工件负例，不能只去掉现有 blocker。

本轮格式观察服务于 [M4.1 规划](../architecture/m4.1-cross-project-module-readback.md) 与 [E5 生命周期](../architecture/m4.1-e5-two-process-lineage.md)。DocEDA/Hardware Descriptions 提供分层出处的结构启发，不能证明上述宿主实现、电气语义或工业能力。
