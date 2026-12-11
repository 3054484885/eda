# 参考电路候选接入证据生成 worker

R135 复用既有 JSON 对象/记录、来源锁、三文件归档与回执回放机制。新增顶层请求 `jlceda-evidence-reference-source`，以 `candidate_record_id` 从权威库解析候选；请求不得内嵌另一份 `candidate`。符号、引脚绑定、位置和路线仍为显式输入。不是自动图像识别入口。

Python 检查候选角色、PDF 区域、祖先/显式依赖、当前有效性、评测资料排除与许可声明后，展开为已有 `jlceda-reference-schematic-plan`。TypeScript 正式生成入口消费展开计划；网络成员由候选拓扑唯一派生。外部 Schema URN 由本地 Registry 注册，不依赖联网解析。

生产 worker 持有现有库锁至生成结束并完成归档。单独 `resolve_request` 返回值不持续持锁；后续真实 EDA 打开、保存和重开也不在该锁范围内。回执保留 `caller-declared-generator-receipt-and-verified-artifact-bytes`：归档验证文件字节，不在 Python 内重跑 TS，更不证明电气正确或转录正确。

本次实际实验使用已有 PDF 和显式转录的三器件七逻辑脚候选，在独立 D 盘运行库经正式 evidence CLI 生成；真实专业版首次和保存销毁重开后的 ENET 声明均与计划匹配，`saved:true`、`pendingDocs:[]`。严格格式检查为零错误、零警告和一项跨文件引用无法单文件核验的 INFO；不代表 ERC。三个本轮会话均关闭。

生成归档备份恢复后回执重放一致。隔离库 doctor 检查七条记录通过，但没有 PDF 结构化检索单元，不是检索效果实验。宿主保存后 `.eprj3` 清单字节发生变化，两个原理图源文件字节未变；因此生成前归档与宿主后的工作目录分别报告，不能用前者冒充完整宿主持久化快照。

原生 PNG 人工目视仍发现长属性与导线/器件关系不佳、位号/脚号相近，图面未验收。来源转录 `not-established`，设计使用 `not-authorized`，物理脚/封装映射及工程验收未完成；不得用于 BOM/PCB 合格声明。请求/展开计划当前一 MiB 上限，参考来源仅顶层，组合模块内参考源尚不支持。

论文关系沿用 DocEDA 对关联文档、区域与拓扑表示的启发；本轮是工程来源接入，无新识别模型或论文效果复现。下一业务目标是从实际 PDF 自动产生可核对的参考候选及真实库绑定，并改善通用图面生成。完整四层 PCB、仿真、制造与保锁改版仍开放。

实际日志、来源 PDF、完整 EPRJ3 目录与 PNG 仅保留 `.runtime/r135/`，不随公共 Git 发布；汇总与指纹见阶段 evidence JSON。
