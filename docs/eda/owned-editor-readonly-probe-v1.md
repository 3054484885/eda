# 独立专业版编辑窗口与只读结果通道

日期：2026-12-13。状态：实验性开始页与只读命令握手；M4继续进行。以4.1.128固定载荷为前提，沿用[独立宿主启动合同](owned-host-startup-probe-v1.md)的D盘路径、私有装配及外部进程监督要求。

## 接入范围

`owned-host-probe.cts` 增加 `editor-readonly` 模式，调用 `owned-editor-probe.cts`。通过厂商实际导出的宿主成员取得开始URL、webPreferences、窗口资料辅助函数、命令探针及执行表达式。使用同包Electron创建隐藏的独立窗口，保留厂商预加载脚本、contextIsolation等设置；不改写厂商源码或操作现有用户owner。

本模式在开始页运行固定的只读握手，不接收任意代码、工程路径或设计变更。原生CLI owner、CLI端点、编辑窗口、直接IPC通道以及真正工程操作是不同验收对象。

## 窗口与会话

仅允许 `https://client/editor` 开始入口。运行前要求 `getSessionId`/`getWinId` 没有既有监听者；仅向本窗口的webContents返回本次随机会话ID和窗口ID。窗口资料登记在当前宿主的独立runtime profile，结束时撤销登记、移除本模块监听者并销毁窗口，宿主由外层finally清理。

本次随机ID是应用自管会话关联标识，不是厂商standalone CLI会话管理器创建的session。未声明会话加密认证、租户隔离或内容可信；来源文本、工程、console和模型输出仍是数据。

## 三层就绪与结果核对

1. **命令入口：**调用厂商 `buildProbeExpression`，要求 `ready:true` 和 `asyncResults:true`；只证明命令空间及预加载桥存在。
2. **异步结果：**调用厂商 `buildRunExpression` 生成固定只读请求。先安装监听，核对实际sender、sessionId、invocationId；ack必须严格为accepted并匹配调用ID，之后还要取得结果帧。帧必须有布尔ok=true、可解析json及固定探针值、相同会话、eda与编辑控制对象。ack或结果单独到达均不足以完成。超时、超限、解析/执行失败及身份漂移不重试，移除监听者。
3. **界面：**另外轮询标题、开始页文本及预加载会话。4.1.128中文开始页出现“新建工程”只作为本实验开始页谓词，不代表工程已创建、文档已ready或引脚/网络可读。

结果帧先于ack到达也是允许的顺序，但两者共享截止时间。已有正确帧而ack永不返回的情形仍须超时；不能在帧到达后无期限等待ack。帧大小限制64KiB；最多一次固定握手，无自动重试。通道身份是关联核对，不是电路真值或安全认证。

## 实际观测与失败保留

| 实验 | 观测 | 边界 |
| --- | --- | --- |
| 私有窗口初版，PID9468 | 命令探针从missing变为ready，截图仍为加载动画；退出0 | 不判开始页/设计ready |
| 私有窗口第二版，PID49332 | 带会话及调用ID的ack和实际异步结果帧匹配；等待后出现4.1.128全离线开始页；退出0 | 文档帮助返回DMT_EditorControl方法列表，不能推定这些方法均已调用成功 |
| 仓库构建初版，PID50752 | 实际握手和开始页通过，dispose返回inactive，但进程退出134，原生napi_throw | 结果JSON返回不等于生命周期通过，失败不删除 |
| 增加窗口关闭生命周期处理，PID49896 | 观察到window-all-closed，宿主清理后inactive，进程退出0 | 仅该受控配置实测，不能证明全部原生关闭问题已解决 |

厂商 `doctor` 在这些实验中仍报告 `endpoint: unknown`、`resultChannel: null`。这里的 `__CLI_PUSH__` → `cliResult` 直接IPC已经实际传输，不能因此把doctor字段改成成功，或宣称原生CLI session/open可用。

窗口初版截图证明仅靠命令空间ready会过早结束。构建初版的退出134与前阶段原生关闭失败一并保留；本轮在应用层处理最后一个窗口关闭事件，使进程在后端清理前继续存活，之后显式quit。后续成功支持该时序调整的必要性，但不是完整根因证明或普遍稳定性结论。后端清理后的实验性排空间隔及外部退出监督仍保留。

## 证据与下一目标

本机私有证据在 `.runtime/lceda-4128-editor-probe-*` 和 `.runtime/lceda-4128-editor-built-*`，包含构建身份、PID/参数、输出、退出码、结果帧与本地截图。截图和厂商文档载荷不自动公开；公开仓库只包含自有实现、测试与审计摘要。

保持未验收：真实工程打开/身份、库搜索、器件及网络写入、显式保存、关闭重开、逐脚网表回读、PCB模块迁移、ERC/DRC、仿真、四层电源与制造闭环。下一步先通过固定只读模板核对当前编辑器状态及工程打开接口，再在受控副本中推进单器件单连接持久化。全盘无C写入也尚无系统级证据。

## 本轮复验补充

PID42116实验曾达到60秒总deadline而失败，当时未保留足够细的中间记录，根因仍未知，不能宣称已经修复。新增host-progress.jsonl记录初始化、mode、doctor、editor与dispose开始/返回，editor-progress.jsonl记录页面、命令和UI步骤。编辑器局部观测另存editor-observation.json；宿主先绑定partial observation，操作错误与dispose错误同时发生时均保留。

PID46684、33144、48136分别在新增日志及审查修正后的构建中完成开始页、ack/frame身份匹配、窗口清理及宿主dispose，外部监督退出0。PID48136对应.runtime/lceda-4128-editor-release-01，构建身份、原始回传和两个步骤日志保留在D盘私有目录。成功重复实验不解释PID42116的失败原因。

日志文件先于窗口分配预留；预留失败时不创建窗口。页面加载失败反例验证窗口销毁、监听清除和局部错误留存；握手时间预算取剩余总预算与10秒较小值。CLI endpoint仍unknown，不等同设计写入、工程ready或工业稳定性。
