# 隔离扩展 UI 合同 v1

状态：隔离可见窗口与官方扩展管理入口已观察；扩展安装、人工授权和导入结果不在本文验收范围。

本入口仅打开可见、持久到用户关闭的离线编辑器，用于检查官方扩展管理入口。不会执行原理图/PCB操作，不自动安装扩展、开启权限或导入工程。安全权限必须由用户在该隔离窗口手动设置。

## 普通 renderer 与 CLI 会话身份

这个 embedded UI 不注册官方 CLI bridge 会话。`getSessionId` 必须返回 `null`，本地随机观察编号仅写 `ui_observation_id`；不得把它传给 preload 作为官方 CLI session。回执保留 `session_id:null` 与 `cli_session_registered:false`，`getWinId` 继续严格匹配自身 renderer。

旧启动器返回自建 UUID，会让官方 app:// 文件接口附带一个未注册 session，触发 `SESSION_NOT_ACTIVE`，即使用户已开启外部交互且路径属于允许目录。修正只移除错误的身份声明，继续接受宿主原有 renderer 路径白名单和扩展权限检查；不修改厂商验证器、权限存储或扩展 UUID。历史回执中的旧 UUID 保留原样，不能回写为有效会话。

## 输入与启动边界

先在无 profile PowerShell 中加载 `scripts/project-env.ps1` 并构建适配器，再使用：

```powershell
node adapters/jlceda/build/owned-extension-ui-launcher.js --runtime-root '<已有固定D盘组合运行时app目录>' --run-root '<全新D盘隔离目录>' --open-isolated-extension-ui
```

仅接受这三个参数；不接受模块路径、任意 JS、RPC、项目路径或权限配置。运行目录必须全新且不与运行时、构建目录重叠。启动器固定当前构建目录下 `owned-extension-ui.cjs`，核对固定 executable/engine 和既有 bootstrap 的字节；不修改厂商代码、共享运行时或全局配置。其 `runOwnedHostProbe` 导出兼容既有 bootstrap 的模块加载约定。

若此前受控窗口的进程已确认不存在，可额外传 `--reopen-stopped-profile`，并令 `--run-root` 仍指向原资料目录。该模式先核对旧 `launch.json` 与 ready 的原字节、PID、运行时、环境和路径，要求 config、数据库、所有隔离目录与 Desktop 已存在且规范；缺失或进程状态不可读直接拒绝。旧模块摘要只要求两份旧记录互相一致，新模块身份另记。启动前再次确认旧 PID 不存在且同运行时无人使用；这是非原子的进程普查，不是全局互斥锁。

重开不复制 profile 或改权限表；新 `launch/ready/result/supervisor`、stdout/stderr 和 Chromium 日志只写 `原目录/ui-reopens/<新UUID>`。旧缺失的退出回执保持缺失，`previous_exit=unknown`，不会补写成功。原配置可被宿主正常更新，不能称整个 profile 字节不变；安装和授权是否恢复必须另外实测。新进程启动也不能升级来源工程的 `fresh_process_verified`。

bootstrap 本身按环境变量加载模块，**不是**强制代码白名单。这里的限定由可信启动器固定模块规范路径、计算并传递摘要，入口再核对自身摘要实现；不接受调用方替换模块路径。它能检测正常执行中的身份漂移，不认证代码发布者，也不防恶意本机操作者替换整个启动链。

进程启动前后盘点同一 runtime 的进程。此盘点不是原子锁，两个恶意或同时启动的控制器仍可能竞争；不得据此声称系统级互斥。发现其他同 runtime 进程即停止，不停止用户普通实例或其他运行。

## 路径、窗口与生命周期

Windows 原生文件选择器可能独立解析隔离 `USERPROFILE\Desktop`，不采用 Electron 的 `desktop` 路径。可见 UI 启动器在启动子进程前额外准备这一目录：只接受本次规范 D 盘运行根内的 `home`，要求 `USERPROFILE` 精确指向该目录，独占创建 `Desktop`；已有路径或重定向直接拒绝。它不修改注册表、系统 Known Folders 或调用者环境。普通 Node 子进程测试只证明目录可用和环境不外溢，不能证明原生文件选择器或所有 Windows 位置解析已通过。

子进程环境复用 `createOwnedChildEnvironment`；Electron 路径逐项复用当前 `PATH_NAMES`，不另维护遗漏字段的副本。所有目录预建后，必须在 Electron ready 和厂商初始化前配置路径，回读 OS home/temp、Electron 路径、数据目录/配置/数据库和宿主业务路径，并确认新宿主处于 OFFLINE。以上仅是配置与回读观察，不证明所有第三方/系统写入均受限于 D:。

窗口仅在这些检查通过后以 `show:true` 创建。只为该窗口绑定 `getWinId/getSessionId`，维护其 window registry；不建立命令执行后门。加载入口只允许固定离线 client origin。页面加载有期限，加载成功后没有自动关闭计时器，等待用户主动关闭。

关闭或失败后移除本入口的 IPC、窗口和注册项，等待 `dispose` 并确认宿主 inactive，最后才退出应用。初始化/关闭失败保留 `failed` 和具体错误；没有自动重试。

窗口和 renderer 的 ID、contents 在创建后立即缓存，正常 `closed` 后不再读取可能已销毁的原生 getter。每项清理分别捕获错误并保留 `cleanup_errors`，任何前序清理失败也必须继续尝试 `host.dispose()`；原始操作、清理及 dispose 失败不被互相覆盖。此处修复来自一次真实关闭后退出 95 的反例，不能将该历史失败重新标为成功。

启动器在 spawn 前独占预留 `launch.json` 文件，spawn 后先绑定子进程 error/close 监听，再写入并 fsync。即使记录写入失败，也持续监督已启动窗口直到用户关闭；只在 close 后记录最终失败及退出观察，不自动重启或终止窗口。空/部分 launch 文件不是成功回执。

## 输出与判断

运行目录保存 `launch.json`、`extension-ui-ready.json`（仅成功加载后出现）、`extension-ui-result.json` 和 `extension-ui-supervisor.json`，以及标准输出/错误。记录 pid、窗口/renderer/session、固定运行时与模块摘要、D盘路径回读和退出结果。

`ui-awaiting-manual-interaction` 只说明窗口已加载；菜单可用性、扩展已安装、权限状态均保持 unknown。用户关闭后的 `closed-and-disposed` 只说明生命周期观测结束。两者均为 candidate，`engineering_verified=false`；不证明模块迁移、来源修订权威、逐脚逐网、pin-pad 或 DRC。

原始运行证据留在 D: 私有目录。模拟测试不启动 Electron 或真实宿主，不能作为实际 UI、权限或全盘隔离验收。

## 2026-12-24 首次真实观察

本节点主代理在私有 `.runtime/extension-ui-20261224-a` 运行中观察到 PID 38888 的可见全离线 V4.1.128 窗口；`extension-ui-ready.json` 已产生，配置目录回读指向本次 D: 运行目录。主代理通过真实 UI 打开“高级 → 扩展管理器”，看到“导入”“已安装”等入口，当时尚无插件。过程中取消了 4.1.140 版本下载提示，没有选择“不再提示”。

该次观察只支持可见宿主及官方扩展管理入口已打开；当时窗口仍保持运行，尚不能报告本次关闭/dispose/进程退出。它不证明扩展安装、外部交互授权、源工程导入、所有磁盘写入隔离或 M4.1 验收通过。外部交互权限仍须用户手动设置，后续结果另记。
