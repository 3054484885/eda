# 嘉立创 EDA 原生 CLI D 盘隔离实验结果 v1

日期：2026-12-13。实验对象为 D 盘安装的嘉立创 EDA 专业版 4.1.117.3627a1cf；未安装用户提供的 4.1.128 安装包，未打开或修改用户工程。

## 实验目的

验证静态分析提出的候选启动配置是否能让嘉立创 EDA 的运行数据、缓存、日志和数据库进入项目控制的 D 盘目录：

```text
DSH_LCEDA_EMBED=1
DSH_EDA_CLI_DATA_DIRECTORY=D:\eda agent\.runtime\native-isolation-20261213\data
DSH_EDA_CLI_CONFIG_FILE=D:\eda agent\.runtime\native-isolation-20261213\config\config.json
```

实验只运行 `lceda-pro.exe --help`，没有执行 `open`、`invoke`、工程写入、保存或导出。

## 观察结果

- 进程确实从 `D:\Program Files\lceda-pro\lceda-pro.exe` 启动。
- 主进程启动后派生 GPU 和 Network 子进程。
- 子进程命令行均显式包含：

  ```text
  --user-data-dir=C:\Users\30544\AppData\Roaming\JLCEDA_Pro
  ```

- 实验目录下的 `data`、`config` 和 `logs` 只保留预创建目录，没有应用生成的数据库、配置、日志或缓存文件。
- C 盘 Roaming 目录在实验时间窗口内出现 GPU/Shader 缓存变化。
- 进程未在 1.2 秒内自行退出，实验随后只终止本次启动的主进程；这不是 EDA 业务失败证据，但说明 `--help` 在该启动形态下没有成为一次短命 CLI 查询。

随后又在独立临时根中分别测试了：

1. `--userData="D:\..." --help`；
2. `--userData "D:\..." --help`；
3. `--user-data-dir="D:\..." --help`。

三种启动都能输出版本和帮助文本，但派生 Crashpad/运行子进程仍显示 C 盘 `user-data-dir`，D 盘临时根没有生成应用文件。实验启动脚本和原始 JSON 留在 `.runtime/native-isolation-20261213/`，未进入公开仓库。

对当前安装包 `app.js` 的限定静态复核还发现：`--userData` 在 CLI 内部被定义为参数剥离/转发标记；CLI 创建宿主副本时通过 `--userData=<userDataDir>` 传递其已计算的 `pn` 路径。已观测代码从 `DSH_LCEDA_EMBED` 与 `DSH_EDA_CLI_DATA_DIRECTORY` 构造 embed context，并以该 context 派生项目数据根；`--userData` 本身并不是普通启动参数的任意路径覆盖接口。因此前述试法属于边界排除，不足以否定 embed context 初始化设计。

当前受控桌面进程的进程树还显示 owner 本身通过 `--owner --userData=<已计算路径>` 启动，GPU/Crashpad/Network 子进程沿用 Electron 的 userData/cache 根。静态代码在 embed context 存在时跳过 `app.setPath('userData', pn)`，这说明 embed 初始化依赖宿主侧 Electron 路径治理；只靠传给普通 CLI 的目录字符串无法证明隔离。当前仓库没有可直接启动的 embed host wrapper，也没有已验证的 `DSH_EDA_CLI_PRELOAD` 适配器。该结论来自有限静态路径和进程命令行，尚非 embed host 动态运行证据。
在前述负结果之后，又执行了一次**组合隔离实验**，同时设置 embed 环境变量与 Electron `--user-data-dir`：

```text
DSH_LCEDA_EMBED=1
DSH_EDA_CLI_DATA_DIRECTORY=D:\eda agent\.runtime\native-isolation-20261213\embed-combined\app-data
DSH_EDA_CLI_CONFIG_FILE=D:\eda agent\.runtime\native-isolation-20261213\embed-combined\config\config.json
--user-data-dir="D:\eda agent\.runtime\native-isolation-20261213\embed-combined\electron-user-data"
```

该实验仍只执行 `--help`，没有打开工程、调用 Source API 或写入设计数据。与单独参数实验不同，本次运行的主进程及其 GPU、Network 子进程的命令行均明确使用 D 盘 `electron-user-data`。该目录实际生成了 `Local State`、`ShaderCache`、`GrShaderCache`、`GPUPersistentCache` 等 Electron 运行文件。因此，当前证据支持：**在这一组合启动形态下，Electron userData/cache 可以实际落到 D 盘**。

但该结果仍不足以证明完整应用数据隔离：预创建的 `app-data` 与 `config` 目录未观察到嘉立创应用数据库、业务日志或配置写入，也未验证工程目录、会话状态、CLI 数据库、宿主通信以及后续写入链。`--help` 进程仍未自行退出，最终只终止了本次实验创建的 PID 树；终止后再次核对，用户原有桌面 EDA owner 及其 GPU/Network 子进程仍保持运行，未被本实验清理动作影响。

原始诊断记录保存在本地：

```text
D:\eda agent\.runtime\native-isolation-20261213\isolation-report.json
```

该记录包含启动参数、进程命令行、环境变量、D 盘目录清单和 stdout/stderr；它是运行数据，不自动发布到 GitHub。

## 结论与边界

本实验**否定了当前版本几种普通 CLI 启动尝试作为全盘隔离方案的充分性**。单独的环境变量、隐藏 `--userData` 和单独 Electron 参数都不足以证明隔离；但后续组合实验已经取得新的正向证据：embed 环境变量配合 Electron `--user-data-dir` 时，主进程和 GPU/Network 子进程均实际使用 D 盘 userData，并在 D 盘生成 Electron 缓存与 `Local State`。因此“Electron userData/cache 可隔离”从架构猜测提升为当前版本的受控运行观察。

这仍**不是完整 D 盘隔离方案**。当前没有证据证明嘉立创业务数据库、日志、配置、工程会话、Source API 写入和项目持久化全部使用 D 盘，也未验证 4.1.128。组合实验只把下一步验证范围收窄到应用数据根、独立会话和工程持久化，不关闭写入门禁。

因此，在 D 盘隔离方案获得更强证据前：

1. 不使用当前普通启动形态执行真实工程写入；组合隔离只允许继续受控、非用户工程的隔离验证；
2. 不把 D 盘实验目录为空解释为“没有写文件”；
3. 不把静态代码中出现的内部变量当成受支持的公开接口；
4. 继续保留原生 CLI 只读探测与第三方 Connector 诊断为两条独立路线；在获得进程级隔离证据前不执行真实写入。

## 对研发计划的影响

单器件写入验收仍是下一目标。当前已经取得 Electron userData/cache 的 D 盘进程级证据，但仍需继续证明应用数据根、独立宿主/会话和完整工程持久化均受控落在 D 盘。只有这一步成立后，才进入非用户 `.eprj3` 完整副本的单器件写入、保存、关闭重开、新鲜回读和逐字段对账。项目状态保持 `in_progress`；本实验不构成原理图、PCB、四层板、DRC 或制造输出完成证明。

## 后续只读接入安全审计

本轮复核本机随附的 `easyeda-cli.md` 与 `cli-for-ai.md`：CLI 将正在运行的桌面编辑器作为后端，命令通过本地 bridge 访问编辑器；仓库现有只读探测序列会执行 `doctor` 与 `session list`，工程树观察还会在通过连接/版本预检后调用 `invoke`。因此，“只读”限定的是设计 API 操作，不表示不会连接现有宿主或读取其工程身份/会话信息。

当前可观察到的嘉立创 owner 为 PID 33588，启动参数中的 `--userData` 指向 `C:\Users\30544\AppData\Local\LCEDA-Pro\cache.x64.3`。进程监听清单中未观察到该 PID 拥有的 listener；没有足够证据确定其 bridge endpoint 或确认任意候选端口属于该进程。本轮不执行 `doctor`、`session list`、`open`、`invoke`，也不启动新的 EDA owner，所以没有触碰当前桌面实例或用户工程。

仓库的 `daemon serve-owned` 是独立连接服务，能将自身状态、审计和日志限制在 D 盘，并拒绝接管外来 listener；但它不会自行提供一个 `userData` 已隔离的嘉立创编辑器宿主。故它不能替代 D 盘 EDA embed host。当前尚未取得官方/受控的独立 EDA host endpoint 与应用数据根合同。

在该合同可用前，继续进行离线适配器、格式和证据链验证；不能把无连接状态解释成 API 不可用，也不运行会默认扫描/读取当前 owner 的本机探测器。此安全审计没有新增 EDA 内容读写、模型识别、四层板、ERC/DRC、制造或仿真证据。
## embed 宿主与数据路径静态追踪

审计对象为当前安装 `D:\Program Files\lceda-pro\resources\app\app.js`，SHA-256：`A80E434CA9C01B0C6986ACD6A82B6709247555A624194C5A3DE5388B795E7796`。这是对一个安装版本的限定静态观察；没有修改、安装或运行文件，也没有调用其导出函数。

本版本 bundle 内部定义了 `createClientHost`，接受 embed context 并返回编辑器 URL 解析、窗口偏好、probe/run 表达式和 dispose 等能力；embed context 可由 `DSH_LCEDA_EMBED=1` 与 `DSH_EDA_CLI_DATA_DIRECTORY` 构成，还可附 `DSH_EDA_CLI_CONFIG_FILE`、preload 字段及 flavor。但静态代码末尾的导出表达式是 `0&&(module.exports={createClientHost})`，实际被禁用；该定义也未被主启动路径调用。底部启动逻辑在 embed 标记下跳过常规 `OW()`，但当前 bundle 没有可见的替代调用衔接。因此它只是内部残留/候选实现，不能由 wrapper 直接 `require(app.js)` 使用，也不能据此声称存在可用的独立宿主入口。没有运行时证明 endpoint、生命周期或隔离范围。

路径推导显示，`DSH_EDA_CLI_DATA_DIRECTORY` 解析为 `hr`：日志、SQLite `database/web.db`、libraries、projects、example-projects、online-projects-backup 和 projects-recovery 等目录从该根派生；配置路径取显式 `configFile`，否则为 `hr/config.json`。Electron cache 路径也基于 embed 根下的 `.local`。这些是源码路径，不是文件系统写入追踪结果。embed 分支不调用 `app.setPath('userData', ...)`，所以独立宿主仍须在 Electron ready 前将 Electron `userData` 设到 D 盘，并核对其子进程继承路径。

发现两个必须纳入 D 盘守卫的隐患：第一，默认配置模板中的项目目录基于 `app.getPath('documents')/LCEDA-Pro`；仅在 embed 且配置文件不存在时，初始化分支才把 `APP_PROJECT_DIR` 改成 embed 根下的 projects/example-projects。若已有配置文件，内容会与默认值合并，旧 `APP_PROJECT_DIR` 可能仍指向 D 盘外。第二，bundle 内的 `initDataDirectory` 静态实现把 `config.json`、`database/web.db` 和若干目录写到 `hL=app.getPath('documents')/LCEDA-Pro`；没有看到它按 embed directory 重映射。它被附到内部函数对象上，但因 `createClientHost` 未导出，此属性也没有经该模块对外暴露。因此 D 盘隔离 host 不得直接依赖该初始化器。

当前安装目录只发现打包后的 `lceda-pro.exe`，没有独立 `electron.exe`；内部 `createClientHost` 既未导出，也未接入该 bundle 的 embed 启动分支。故现阶段没有从静态审计得到可用的 host wrapper 入口。下一步应转向已安装且可调用的官方 `lceda-pro` CLI/公开 `eda.*` 能力边界，或寻找官方支持的隔离宿主启动契约；在确认 CLI 如何绑定 owner 与数据路径前，不对现有桌面 owner 执行任何命令，也不尝试调用 bundle 内部私有函数。此轮没有完成动态 host、工程读写、保存重开、ERC/DRC、制造或仿真验证。

进一步核对随安装包提供的 `docs/easyeda-cli.md`、`docs/cli-for-ai.md` 与 `resources/app/package.json`：官方文档说明 CLI 命令通过本地 bridge 控制正在运行的编辑器，并以安装版本 `--help`/`doc` 为能力事实来源；没有文档化 embed-host 启动命令。静态 owner 启动链按 Electron `userData` 生成 endpoint，并在缺 owner 时派生同一可执行文件创建 owner；embed 标记则使包入口跳过 `OW()`，而 `createClientHost` 无运行时导出/调用。普通 owner 的 D 盘 `userData` 只覆盖 Electron 身份与缓存，不能据此把默认 Documents 派生的数据根纳入 D 盘。由此当前版本的公开 CLI 路径尚未证明可同时提供“独立可调用 bridge”和“完整 D 盘业务数据隔离”；这是一个未解决的接入合同，不把两种各自部分成功的配置拼成完整方案。
