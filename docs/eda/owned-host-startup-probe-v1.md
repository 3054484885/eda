# 4.1.128 独立宿主启动实验

日期：2026-12-13。状态：实验性宿主启动及清理已实测；编辑窗口、通信通道和工程操作仍未验证。对应代码为 `adapters/jlceda/src/owned-host-probe.cts`，构建产物为 `build/owned-host-probe.cjs`。

## 与完整目标的关系

此入口是嘉立创专业版宿主接入的实验基础，不是产品 Agent。它不选芯片、不生成设计、不修改用户工程，不创建已验收的 CLI owner。芯片与硬件类型无关；版本绑定是对当前厂商载荷的可复现限制。

## 实验组成

使用用户提供安装包在 D 盘提取完整 `app` 载荷，不运行安装程序。在该独立实验副本中，将原 `resources/app` 完整目录移至同一 resources 下的 `jlceda-host-engine`，保持目录内部结构、厂商源码、原生绑定、资源和许可原样。新建自己的 `resources/app` 启动清单及入口，使用同包 Electron 可执行文件运行。这里改变的是私有实验应用的装配方式，不是修改用户安装或厂商 `app.js`。

实验清单的 `main` 指向自有启动器，启动器只调用已构建模块的 `runOwnedHostProbe()`。清单版本应明确记录；`doctor.bridgeVersion` 来自宿主 app 版本，不能作为独立的厂商载荷身份验证。真实载荷另以固定 SHA-256 核对。

厂商载荷、提取工具、临时清单和完整运行结果均位于 D 盘私有 `.runtime`，不随 Git 分发；本仓库不自动下载或安装这些文件。

## 运行前提与合同

1. 在加载厂商模块及 Electron ready 之前调用入口。构建方式是加载 `scripts/project-env.ps1` 后执行 `npm.cmd --prefix adapters/jlceda run build`。
2. `EDA_OWNED_PROBE_ROOT` 必须是已存在、规范化的 D 盘独立目录。预创建 `PATH_NAMES` 指定的14个目录。目录及现存祖先不能经 junction/symlink 重定向。
3. `EDA_OWNED_ENGINE` 指向 D 盘未修改的厂商 `app.js`。当前只接受静态审计对应哈希 `65b073139c6deddaf531a0d755f756dc3fe205df4abde7a069fa15ec99aaaa57`，不自动接受新版本。
4. `EDA_OWNED_PROBE_MODE` 只接受 `init-only` 或 `host-offline`。要求全新业务目录和输出报告；发现已有 `documents/LCEDA-Pro` 或 `probe-result.json` 即拒绝，不覆盖或自动重试。
5. 启动前把进程 TEMP/TMP/TMPDIR 设为独立根下的 temp，并通过命令行把 Chromium user-data-dir、crash-dumps-dir、log-file 指向相应 D 盘目录。全局 HOME、用户配置和注册表不变。仅在入口内部设置 app 路径不足以证明 Chromium 最早期写入受控；这些启动参数是独立前提。
6. 本机运行使用隐藏的实验进程与 D 盘 stdout/stderr。外部监督器记录 PID、命令行、是否退出、实际退出码及剩余子进程；启动器结果不是进程退出证据。

入口对14个 app 路径做设置与回读，对配置中声明的工程/库/备份/导出路径做包含检查。随后调用厂商数据初始化，核对实际配置与数据库文件。host-offline 模式额外等待 ready，调用 `initApp({flavor:'lceda',mode:'OFFLINE'})`，检查7个业务根字段、模式与 doctor 返回，并在 finally 内 dispose。即使路径核对或 doctor 失败也尝试清理；清理失败不会记成功。

## 本机观测

| 实验 | 实际结果 | 判定 |
| --- | --- | --- |
| 私有初版数据初始化，PID 15340 | D 盘配置871字节、数据库389120字节；退出134，stderr为原生 napi_throw | 初始化完成、生命周期失败，保留失败记录 |
| 调整关闭时序后的数据初始化，PID 50920 | 同类D盘输出，退出0 | 此配置单次生命周期通过 |
| 私有初版离线宿主，PID 11376 | active=true，7个业务路径在D盘，OFFLINE；dispose后active=false，退出0 | 宿主生命周期单次通过；无编辑窗口 |
| 仓库TypeScript构建产物，PID 5164 | 厂商入口调用、数据创建、离线宿主启动、doctor、dispose和退出0均取得记录 | 已将实验流程落实为可构建代码；仍无工程读写 |
| 构建入口错误临时目录反例，PID 46560 | TEMP仍在D盘，但不是本实验指定的temp；返回failed并退出95，无业务目录、无宿主启动 | 在加载厂商模块前拒绝环境偏差；没有把错误配置当成功 |
| 最终构建严格OFFLINE核对，PID 48340 | 模式、7个业务路径、doctor与dispose返回，外部观测退出0 | 最终代码再次真实运行，保留构建哈希和进程采样 |

五次生成数据库均经 Python sqlite 只读 `pragma integrity_check` 返回 `ok`。初始化数据库36表，离线宿主启动后数据库37表；不将表数或完整性检查作为 EDA 电气/设计验收。

三次离线宿主均返回 `endpoint: unknown`、`resultChannel: null`。这说明当前模块运行实验尚未建立可供原生 CLI 使用的已识别端点或编辑器结果通道。`bridgeVersion` 的初版与构建版差异来自实验启动清单版本，不是厂商被升级。

本轮外部退出观测确认上述六个实验 PID 均退出；进程清单复核原有用户 owner PID 33588 及其原有子进程继续运行。没有向其发送 doctor/session/open/invoke。C 盘选定 LCEDA 目录的前后元数据比较未发现新增文件，但发现原有 warn 日志变化。既有 owner 一直运行，元数据快照无法归因，也不覆盖全盘；不能声称已经证明“整个运行期绝无 C 盘写入”。

私有首批证据汇总为 `.runtime/lceda-4128-owned-startup-summary.json`，补充最终构建和反例的汇总为 `.runtime/lceda-4128-owned-startup-summary-v2.json`。各实验目录保留启动、结果、退出、stdout/stderr、配置及数据库。首次失败不被后续成功覆盖。源码未变的身份与实际运行、业务路径、生命周期分别保留。

阶段整理时清理三份宿主实验自动生成的重复示例工程，共214929408字节；先保存逐文件哈希和尺寸清单到私有 `.runtime/lceda-4128-demo-cleanup-manifest.json`，保留原始厂商示例ZIP、配置、数据库及启动/失败记录。未清理用户工程或知识基座权威数据。

## 关闭时序与边界

初版在初始化返回后立即 `app.exit`，退出发生原生异常。调整版等待 Electron ready、在已等待的清理之后保留1秒事件循环排空间隔，再正常 quit。它消除了本次后续实验中的异常；尚不能证明所有异步原生清理都完成，也不能声称普遍根因已经解决。外部实际退出观测仍是必需项，超时保留失败，禁止自动重试。

当前代码不是系统级文件写入拦截器；路径检查覆盖显式 app 目录、声明的配置及宿主返回路径，不能覆盖全部依赖的隐式写入。没有连接既有 owner，没有新建编辑器窗口，没有真实器件库匹配、Source API内容写入、保存重开、网表核对、ERC/DRC、制造输出或仿真。

下一工作包在同一受控装配基础上建立编辑窗口及其归属，观察 renderer/结果通道与新鲜API能力，再推进单器件单连接的真实持久化。此启动实验不替代四层电源案例和通用许愿开发目标。
