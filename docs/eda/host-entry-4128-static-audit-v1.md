# 嘉立创专业版 4.1.128 宿主入口限定静态审计

日期：2026-12-13。状态：`source-only`，M4 继续进行。本文记录本机官方安装包的限定静态观察，尚未运行安装程序、加载其模块或启动新宿主；没有进行设计写入。

## 输入身份与公开范围

- 用户提供安装包 `lceda-pro-windows-x64-4.1.128.exe`，238240936 字节，SHA-256 `3976389f78bcae0379d1094f87e4f745ddb66820a13d757209ce0e58be5587fc`；本轮只读检查 Authenticode 状态为 `Valid`。签名状态不证明隔离或业务功能。
- 在 D 盘使用 innoextract 1.9 列出安装载荷，并以提取和校验模式仅提取六个文件。未运行安装包。包内 `package.json` 版本为 `4.1.128.eafc08c8`，主入口为 `app.js`。
- `app.js` SHA-256 为 `65b073139c6deddaf531a0d755f756dc3fe205df4abde7a069fa15ec99aaaa57`。
- 六文件为 `resources/app/{app.js,preload.js,package.json}` 和 `docs/{cli-for-ai.md,easyeda-cli.md,easyeda-format.md}`，不足以启动完整软件。
- 原始载荷、工具、完整片段和运行记录留在工作树 D 盘私有 `.runtime`，不随公开 Git 发布。私有来源记录为 `.runtime/lceda-4128-static-entry-audit.json`，包含六文件哈希、16 个唯一定位标记、零起始字符及 UTF-8 字节偏移。下列位置为解码后的字符偏移，不能当作字节偏移。

## 接口观察

| 位置 | 观察 | 实现影响 |
| --- | --- | --- |
| 3358101 | 存在实际 `module.exports` 赋值，导出 `initApp` 与 `initDataDirectory` | 不能把末尾的死代码提示当成唯一导出；这与已审计的 4.1.117 不同 |
| 3358390 | `initApp` 设置 flavor 后调用内部 `startHost` | 是待验证的模块入口，不等于已经成功外部调用，也不等于官方承诺的稳定接口 |
| 3358353、983800 | flavor 设置函数调用上下文 setter，setter 用新对象替换全局上下文 | 不能假设 caller 的 `directory`、`configFile` 或 preload 透传；入口只在该对象中设置 flavor |
| 3289028 | `startHost` 校验模式并按 Electron session 管理宿主 | 可研究独立宿主生命周期；尚无独立 endpoint 或窗口创建证据 |
| 3290696 | 返回路径、配置、版本、模式、文档接口、窗口辅助与 dispose 等成员 | 这些只是静态对象成员，不能据此宣称 Source API、CLI bridge 或保存已可用 |
| 3292616 | 初始化数据目录按内部 ED 建立配置和 web.db | 参数没有直接提供目录覆盖能力；必须先治理其派生根目录 |

本轮没有改写厂商代码、激活死导出或用任意脚本代替设计接口。随包 CLI 文档仍以运行编辑器和桥接为前提，未从这三份文档中取得完整、自定义宿主的公开稳定合同。

## 路径与初始化次序

配置模块在位置 1479067 读取嵌入上下文。此版本所见表达式按 Electron `documents` 派生业务根 `LCEDA-Pro`，按 Electron `home` 派生 Windows `AppData/Local/LCEDA-Pro`，没有沿用此前版本所见的 embed `directory` 数据根设计。

| 路径类别 | 此载荷的派生关系 | 待验证事项 |
| --- | --- | --- |
| 数据库、配置、库、工程、恢复、图片、日志 | documents / LCEDA-Pro 及其子目录 | 在配置模块首次初始化前确定 D 盘根；加载后的改写可能过迟 |
| Electron 应用缓存、模型缓存、更新、窗口状态 | home / AppData / Local / LCEDA-Pro | 需要独立约束 home 派生缓存与 Electron 自身的 userData/sessionData/crashDumps |
| Electron userData | embed 分支跳过应用自己的 setPath 覆盖 | 跳过覆盖不等于已落 D 盘，宿主必须负责并动态证明 |
| 临时上传、API 开发工具缓存、非 Windows socket | 存在 os.tmpdir 调用 | 项目环境中的 TEMP/TMP 仅是输入，需验证实际运行输出 |
| 既有配置中的项目、库、备份、导出路径 | 配置读入、规范化后保留 | 禁止复用含 C 盘输出路径的配置；读取修复可能回写配置 |

位置 1477489 的配置读取函数既能创建缺失配置，也可能在修复或规范化时回写。配置模块初始化尾部直接调用它。因此不能等 `initApp` 返回后才检查路径。

`hi` 在位置 1433916 优先取 Electron app 路径，失败则退回 OS home。静态搜索还发现另外两处直接 OS home 使用，位于敏感路径根列表构造/缓存逻辑；这一限定观察不能证明其他依赖没有写入。需要保持 OS home 与全局配置原值，研究仅在新进程中设置 Electron app 路径的可行性；当前尚未调用这些 setter 或证明可行。

## 下一实验的进入条件与验收

1. 准备独立 D 盘实验根及完整、同版本运行依赖。安装清单还包含 `version.txt`、原生 sqlite 绑定、资源及 Electron 运行文件；不得用六文件提取目录冒充可运行软件。
2. 审核宿主启动最早期的路径设置及失败行为。证明路径读取异常时不会回退 C 盘，不修改全局 HOME、注册表或用户桌面 EDA 配置。
3. 使用全新配置，检查所有项目、库、备份、导出路径；在可能触发配置模块之前完成守卫。只传环境变量或 `directory` 参数不足以满足条件。
4. 首次运行只验证模块入口、数据初始化和 dispose，记录 PID 树、实际输出、配置与数据库路径，明确实验创建的进程和退出情况。该步不自动建立 CLI owner/endpoint 验收。
5. 再单独证明编辑窗口、bridge/endpoint 归属及其与既有 owner 的隔离，最后进行受控工程的一器件一连接写入、显式保存、重开及新鲜网表回读。

全目录隔离、真实写入与回读、ERC/DRC、增量保锁、四层电源及制造输出均未因此通过。该工作属于平台接入工程，不是论文算法复现；论文不能证明厂商接口、路径或运行行为。
