# 嘉立创原生 CLI 与连接器路径的证据边界

日期：2026-12-13。状态：接入路线审计；真实内容写入未验收。

主平台仍为嘉立创 EDA 专业版。当前仓库存在两条不同的接入路径，不能将其中一条的连接失败外推为另一条也不可用。

| 项目 | 官方原生 CLI 路径 | easyeda-agent 连接器路径 |
| --- | --- | --- |
| 本地程序 | `lceda-pro.exe` | `easyeda.exe` 与 owned daemon |
| 目标定位 | 明确 session、工程 UUID、文档 UUID、宿主版本 | 已注册 window、工程与文档身份、版本 |
| 当前实现入口 | `probe.ts`、`project-tree.ts`、`schematic.ts` | `owned-session.ts`、`host-content-write.ts` |
| 已有调用机制 | 固定宿主函数经 `invoke --session --code --args` 执行，只传明确请求参数 | typed action 经 daemon 和扩展传输；不使用调试代码绕过动作边界 |
| 当前证据 | 仓库已有原生只读适配器、完整工程会话及有限元数据实验记录 | 本轮两次健康观测 `windows=[]`，服务随后正常退出 |
| 本轮未证明 | 新鲜原生会话、真实库身份、器件写入、磁盘持久化和逐脚回读 | 已连接窗口、真实库身份、实际内容写入与回读 |

`project-tree.ts` 和 `schematic.ts` 通过 `Runner` 直接调用官方二进制，核实 session 清单，再使用固定 `PROJECT_TREE_SOURCE` 或 `SCHEMATIC_SOURCE`。这条现有代码路径没有 easyeda-agent daemon/Connector 依赖。它也不允许将来源文档或模型输出作为 shell/宿主执行代码。源码静态依赖核对不等于本轮完成现场调用。

因此，前序连接器预检报告中“将连接器设为真实内容写入硬前置”的结论只适用于选择了连接器执行的路线。它不足以证明整个原生 CLI 路线不可用。历史报告保留原样，以本修正明确适用范围。

`jlceda-host-content-write-result-v1` 当前预检有 connector/windows 字段，专门适用于连接器路线；不能给原生 CLI 虚构 connected/windows 来复用门禁。原生路径须基于已有 session/版本/工程身份围栏扩展自己的内容写入执行与回执，保存、磁盘快照、关闭重开和逐字段比较仍须全部取证。

两条路径都必须先解决宿主项目可控写入落盘位置。当前桌面进程的 userData 参数仍指向 C 盘；历史静态审计也没有证明仅设置 `--user-data-dir` 能覆盖配置、数据库、日志等全部路径。不能直接在该实例写项目，不能修改全局 HOME/Known Folder 或用 C 盘联接绕过限制。尚未取得新鲜的 D 盘隔离证据，不代表所有版本永久不支持。

下一工作包优先审计并验证官方原生路径的隔离会话和真实 Source API 能力；连接器路线独立诊断。任何路线都不得以 API 签名、返回 true、文件哈希变化、测试数或 daemon 健康替代真实器件、网络、几何和保存重开验收。

范围核查入口：

- `adapters/jlceda/src/probe.ts`：原生操作、进程调用和版本/会话预检。
- `adapters/jlceda/src/project-tree.ts`：明确会话与工程的原生调用。
- `adapters/jlceda/src/schematic.ts`：固定只读函数、图页身份和原生调用。
- [D 盘隔离的历史限制](source-preflight-adapter.md)。
- [宿主写入与持久化要求](host-write-contract-v1.md)。

本审计是 S06 接入组件的依赖纠正，没有新增论文算法、人工工程验证或自动绘图成功证据。
