# EDA 来源摄取扩展（候选）

2026-12-24 实测：0.3.1 对原 OpenBattery 归档成功调用官方离线导入，5文件完整EPRJ3已快照并绑定严格来源观察；三次来源字节/摘要一致，旧0.3.0失败回执保留。见[真实摄取节点](../../../docs/progress/2026-12-24-M4.1-A-OFFICIAL-INTAKE-SUCCESS.md)。历史“尚未执行”描述其当时状态；当前仍不宣称A1、独立重开或工程正确性。

这是自有 `.eext` 源码，仅执行一次来源 EPRO2 → 空隔离目录的官方离线 EPRJ3 导入。它不迁移模块、不执行输入代码、不启动 daemon、不修改宿主权限或 UUID、不连接现有私有桥接。未完成真实扩展安装/API 动作验证前不能称已接通。

## 0.4.2 固定来源回读与保存关闭

已安装0.4.1完成真实capture。0.4.2离线候选补充close返回后的只读完整分屏树settle：从close返回后最多5秒、26次取样、200ms等待；仍仅调用一次close，不自动重试save/close/open。畸形树、超时或停用停止后续动作，持续present保留unknown和采样次数。真实0.4.1的8ece2bdb保存关闭记录继续unknown，不由新版覆盖。

0.4.1 修正入口：在原理图页的“AI 来源回读”菜单中提供“来源回读与保存（固定请求）”菜单，复用现有项目根槽，消费 `<slot>\readback-request.json`。它不重新摄取工程。请求的唯一权威类型见 `src/source-readback.ts` 的 `SourceReadbackRequest`；仅允许 `capture` 或 `save-close`。调用方准备新的空 `<slot>\readbacks\<readback_id>`，绑定原成功摄取 `run_id`、清单中的唯一 EPRJ3 路径、返回的工程 UUID、目标页 UUID 和当前 manifest SHA-256。原摄取回执不改写；0.3.1 目录嵌套与平铺重复表示只在全部对应元数据一致时兼容，真正重复/缺项/冲突仍拒绝。

0.4.0 曾只把回读注册于首页；该配置不能提供激活原理图中的入口。0.4.1 使用公开推荐键 `headerMenus.schematic`，不双注册弃用别名 `sch`，首页仅保留摄取入口。构建检查菜单环境/导出与全局唯一 ID；实际包菜单路由测试不代表现场菜单可见性已验证。

先通过官方界面激活确切来源页。模块不会以未经验证的离线 `openProject(uuid)` 猜测目录或依赖私有路径接口。初始工程/页/标签不符时在 intent 前阻止；通过后写入并读回 intent，在每个关键导出前后重查身份。`capture` 只捕获当前源码、JLCEDA ENET 和 EPRO2；`save-close` 先要求 save 明确 true、persist barrier 排空、文件夹持久化状态无 pendingManifest/pendingDocs，再捕获并用完整分屏树证明该标签关闭。关闭最后页后不再要求 currentProject 存在。

原始三份工件分别写入并逐字节读回摘要；源码预算8MiB，ENET/EPRO2各4MiB，回执64KiB，每调用15秒/总180秒。超时、写入不明、停用期间晚返回都停止后续动作，禁止自动重试；已发出的宿主调用不能撤销。现有目录/intent不清除复用。单槽与哈希不是提交者认证、原子独占或修订权威。源码是原始不透明字节，身份依赖前后官方上下文采样；ENET page_scope 与 revision 保留 unknown，全部结果仅 candidate。构建及替身测试不代表本机0.4.1已安装或实际执行。

## 0.3 后台入口

0.3.1 保留原手动菜单与由官方 `onStartupFinished` / `activate`、`sys_Timer` 启动的固定单槽消费者，另提供“启动后台摄取”菜单。后台路线及这个启动菜单不调用文件选择器或信息对话框，不接入模型或网络。官方导入 API 自身是否始终无弹窗、最小化宿主中的实际激活与运行，仍需真实安装后的实验；不能从替身测试推断。

真实 4.1.128 扩展沙箱的 `crypto` 只有随机数接口，没有 `subtle`。0.2.0 依赖 Web Crypto 的摘要实现因此不可用，旧 VM 注入完整 Web Crypto 掩盖了这一差异；0.2.1 改用固定 `js-sha256` 0.11.1，来源、原字节、MIT 与 registry 完整性见 [清单](third_party/js-sha256/provenance.json)。构建只去掉上游可选环境/Node/模块适配，算法主体保留原文，并将完整 MIT 许可嵌入分发 JS。默认测试只暴露真实随机数接口，并以 Node 摘要对照标准向量和二进制边界；这是功能一致性检查，不是密码安全认证。源码和许可哈希不符会拒绝构建。

0.3.1 使用公开 `sys_FileSystem.getProjectsPaths()` 查询宿主当前允许的项目根，从返回顺序选择首个规范词法 D 盘根，派生 `<project-root>\.ai-intake-v2`。首个根过长则停止，不偷偷换项目。根在当前模块上下文只查询一次；显式启动菜单不会切换项目根。配置变更须先确认无未决动作，再通过官方机制加载新的上下文，不能复位未知任务。CLI 显式 `--project-root` 使用相同构建导出的 resolver；投递时必须与真实 ready 的 `slot_root` 完全相同。不同机器使用各自已有项目根，不把本机私有路径编进包，也不修改宿主目录权限。`getEdaPath()` 返回的整体应用目录不能替代项目根。

原 `D:\eda-agent-source-intake` 不再消费或回退。`job.json` 仍只接受五个字段：`schema_version:1`、`kind:"eda-source-intake-job-v2"`、`job_id`、`request_path`、`exact_request_sha256`。UUID 必须是小写 v4；请求路径必须精确等于 `<slot-root>\jobs\<job_id>\intake-request.json`，原始请求字节摘要、`run_id` 与 `run_root` 都必须匹配。旧 kind、BOM、重复键、未知字段与越界路径均拒绝。来源请求本身保留 v1。旧准备目录保留原状，不能搬动未决任务或改 ID 绕过未知。

宿主读取选择框只选择文件，并不授予该文件或父目录的读取范围；外部交互权限也不能把任意 D 盘目录变成允许根。错误选到 `build-receipt.json` 会在读取前指出正确文件名；官方读取返回 undefined、文件形状错误、空/超限分别报告。未尝试 intent 的失败不再声称已有 intent。

已知派生文件的最长 intent 路径必须不超过 250 个 UTF-16 字符，等价当前后台项目根至多 129、run_root 至多 185；校验直接使用完整派生路径。此约束不能保证宿主导入生成的任意内部文件名也不超限。

`result.json` 已存在时不消费，任何原始 job 被观察后在该扩展会话内只处理一次。同一实例先取得忙锁，重读 job 字节后复用原 intent/源摘要/空输出/写后回读流程；结果未知停止整个消费者，不通过新 ID 或修改 job 触发自动重试。`result-saved` 只说明结果文件保存，须检查 `core_result.receipt.state`；`blocked` 或 `unknown` 不能当摄取成功。`worker-status.json` 是可更新的非权威控制状态，ready 每 30 秒最多刷新一次；不是身份、唯一消费者或工程验证证明。状态写入本身失败时，连失败诊断落盘也不能保证。

构建后，在仓库根的无 profile PowerShell 加载环境，再准备源副本：

```powershell
. ./scripts/project-env.ps1
npm run build --prefix adapters/jlceda
node adapters/jlceda/eext-intake/build.mjs
node adapters/jlceda/build/source-intake-background-cli.js prepare --project-root '<EDA现有D盘项目根>' --request '<原已准备请求的完整D盘路径>'
```

prepare 只生成固定 jobs 子目录的来源副本、重写 `run_root` 的请求及 `prepared-job.json`，保留原 `run_id` 和输入摘要；它不创建 `job.json`，不调用 EDA，也不会清除既有/部分准备。准备成功不是旧 0.1 摄取已终止的证据。

**首次更新与加载仍是明确前置步骤。** 通过官方扩展机制实际加载 0.3.1，核对用户真实授予的外部交互权限；EDA 更新可能自动禁用该权限，必须由用户在官方界面重新开启。确认此前文件选择动作已结束、没有未决摄取，而且只有一个消费者，再用“启动后台摄取”取得真实 ready。禁止靠修改权限存储、UUID 或强杀未知写入完成此步骤。菜单执行可能重新载入模块，不能在任务观察后、未知或失败时用它重置内存锁。当前已安装的旧版不会因代码构建自动升级。

确认上述条件后，读取新鲜 `worker-status.json` 的 `worker_session_id`，才可显式投递：

```powershell
node adapters/jlceda/build/source-intake-background-cli.js submit --project-root '<同一EDA项目根>' --prepared '<项目根>\.ai-intake-v2\jobs\<job_id>\prepared-job.json' --worker-session '<实际新鲜session>' --confirm-single-consumer-and-no-pending-legacy
```

该声明来自 CLI 调用方，不代表独立人工签核。CLI 重新验证输入、空目录和 worker 状态，通过 staging + fsync + 原子硬链接不覆盖发布完整 job；不支持硬链接则拒绝，不退回可覆盖 rename。硬链接发布后的 staging 清理失败会保留 `published:true` 与诊断，不能重投。提交仅表示字节已投递，是否执行与工程结果必须另外回读。

同权限本地进程可投递或替换整个槽，摘要不认证提交者。浏览器文件 API 没有原子消费锁，两个 worker 可能竞争；单实例内存锁和状态文件不能证明唯一消费者。故此入口是固定来源摄取候选，不是可信授权队列、通用 RPC、任意 JS 入口或目标迁移许可。原始 intent、请求、归档及结果属于私有证据，不能随扩展包公开。

## 导入后的现有证据消费链

以下是给接续 agent 的未执行模板，不表示当前已有工程或 A1 已通过。先从扩展 `output_inventory` 确认唯一 `.eprj3`，以其父目录作为 `<P>`，包含全部兄弟来源目录；`import-output` 若只是外层容器，不能直接当完整工程根。`<K>` 必须指向现有 D 盘权威 knowledge，`<R>` 是位于工程和 knowledge 之外的新 D 盘报告目录。

```powershell
. ./scripts/project-env.ps1
python scripts/project_intake.py '<P>' --knowledge-root '<K>' --uri '<派生来源URI>' --license '<已核对许可或unknown>' --retrieval local-copy --output '<R>\project-intake.json'
python scripts/bind_project_observation.py --knowledge-root '<K>' --intake '<R>\project-intake.json' --observation '<严格来源观察报告>' --output '<R>\observation.binding.json'
python scripts/bind_project_observation.py --knowledge-root '<K>' --intake '<R>\project-intake.json' --binding '<R>\observation.binding.json' --project '<P>'
```

`project_intake.py` 已调用唯一权威 `snapshot_project`，不另造第二套存储。其 `jlceda-project-intake` 才是绑定入口的 intake；扩展的 `eda-source-intake-receipt` 不能替代。来源观察报告必须由既有严格来源观察入口产生。入库后仍按证据基座文档重建索引并运行 doctor。

最后一条仅核对当前工程字节、快照和观察绑定，不证明 EDA 新进程保存重开。宿主转换产物须保留请求、原归档摘要和扩展回执的派生关系，不能仅凭上游 commit 名称填写已验证修订。独立 revision→字节绑定、fresh EDA 进程、ENET、pin-pad 与 DRC 仍须分别取得真实证据，A1 未通过前不进入目标迁移。

## 官方 File 名称兼容

0.3.0 已实测后台 ready 和一次任务消费，但在 intent/导入之前因 `File.name` 检查阻止。4.1.128 读取接口可把完整 D 盘路径作为返回 File 的名称，不保证 basename；来源路径固定也不等于名称元数据只含文件名。0.3.1 只按固定派生读取路径、实际长度和 SHA-256 校验身份，再以相同已核对字节构造名为 `source.epro2` 的浏览器 File 交给官方导入。文件名不再冒充字节身份，长度和摘要错误分别保留。

旧后台 `result.json` 保持终态，不覆盖、不改 run_id 或删除 intent 来重投。只有可独立确认前次未尝试 intent/导入、目录仍空并且旧消费者已停的已知前置失败，才可制定显式恢复；unknown 不具备该条件。构建 0.3.1 本身不表示已恢复或已导入。

## 请求和实际动作

菜单 `AI 来源摄取 → 手动摄取（仅 intake-request.json）` 对应无参数导出 `intakeSource()`。用户先在隔离客户端手动安装扩展，并按官方设置授权外部交互。菜单立即通过官方 `openReadFilePathDialog('.json',false)` 选择请求路径；仅接受规范词法 D 盘路径。请求必须是 `<run_root>\intake-request.json`，严格 UTF-8、无 BOM/重复成员，最多 8192 字节，只允许以下字段：

```json
{"schema_version":1,"kind":"eda-source-intake-request","operation":"offline-source-intake","run_id":"00000000-0000-4000-8000-000000000001","run_root":"D:\\example-isolated-run","archive_sha256":"填入实际64位小写SHA256","archive_bytes":12345}
```

示例不是有效导入许可。操作者须预先准备该独立根中的 `input/source.epro2`、已存在的空 `import-output` 和已存在的空 `receipts`。输入 22 B–1 MiB，读取两次并复算 SHA-256 后才调用固定 API：`importProjectByProjectFile(file,'EasyEDA Pro',undefined,{operation:'Offline Client Local Path',folderPath:output,fileFormat:'eprj3'})`。输入身份仅表示与请求一致，不认证来源、许可或修订，也不声称完整 ZIP 验证。

导入前，检查旧 `receipts/intake-<run_id>.intent.json` 和目录中任何已有 intent/回执，一律阻止复用。先写 intent、读回字节一致后，重新检查空目标与输入身份，才发起一次 API 调用。intent 保留且不主动覆盖；更换请求 run_id 不能绕过同 run root 的已有记录。扩展会话有 active 锁，超时后保留 unknown 锁直到人工确认；不自动重试。导入结果还需核对公开的 project 属性和实际输出清单，最多为 `api-returned-files-observed-candidate`。

本机公开类型 `0.3.101.420b48f4` 的离线导入专用注释（49321–49324 行、49326 行方法声明）说明：`uuid` 是本地工程绝对路径 SHA-256，`teamUuid` 是本地用户标识，`folderUuid` 恒为 `undefined`。本固定离线路线据此检查 64 位小写十六进制 UUID、字符串归属者和无 folder；这不推广为其他工程 API 的通用约束。字段原样记录，不据此认证实际路径、用户、来源修订或工程正确性。

## D 盘与不覆盖的实际范围

已核对的官方文件 API 没有 canonical/reparse 信息、原子 CreateNew 或可独立认证的文件身份。本包仅作词法 D 盘限制、路径集合/空目录/存在性预检、写后读回，不能声称 OS 隔离、原子不覆盖或防恶意并发。OS 路径与隔离环境由独立 UI launcher/操作者准备。外部并发、链接和路径替换仍未验证；这是能力限制，不由请求中自报 verified 消除。

`saveFile` 只返回 `Promise<void>`，无法验证最终保存路径与取消，因此本包不用它保存证据。intent 与回执仅用官方 `saveFileToFileSystem` 写到派生的 D 盘路径，存在时拒绝；返回 true 后再次通过官方读取核对字节。保存失败保留 unknown intent，不重新导入。receipt 为 `receipts/intake-<run_id>.json`，保存/导入的晚返回或取消都不能升级工程状态。

## 构建、来源与验证

在仓库根无 profile PowerShell 加载 `scripts/project-env.ps1`，运行 `node adapters/jlceda/eext-intake/build.mjs`。使用已有 TypeScript 5.9.3；不安装 SDK/esbuild。CommonJS 编译结果在构建时包成浏览器 IIFE，唯一全局名称遵循官方 `edaEsbuildExportName`，返回菜单方法。std Python zipfile 打包，包内仅 `extension.json` 与 `dist/index.js`；不包含请求、原工程或私有路径。构建固定覆盖可重建 `.runtime/eext-intake` 三个产物，临时编译目录 finally 清除，不产生带日期多版本包。

官方合同来源：[SDK IIFE 配置](https://github.com/easyeda/easyeda-api-sdk/blob/6dd790c92482968f6431709fad80da6cc01b0b07/config/esbuild.common.ts)、[SDK 包装说明](https://github.com/easyeda/easyeda-api-sdk/blob/6dd790c92482968f6431709fad80da6cc01b0b07/build/utils.ts)、[扩展配置](https://prodocs.lceda.cn/cn/api/guide/extension-json.html)。已直接读取固定 commit `6dd790c92482968f6431709fad80da6cc01b0b07` 的两份构建文件和 manifest 模板；本包不是官方 SDK 的完整构建或认证。模板 `engines.eda` 为 `^3.2.0`，本包收窄为 `~3.2.0`，该字段是线上引擎兼容线，不能填桌面产品版本 `4.1.128`。`Project` 属于文档允许的分类；未提供图标时省略 `images`。这些静态合同不保证实际安装或 API 动作成功。适配的本机公开类型为 `0.3.101.420b48f4`，摘要及具体方法见 `provenance.json`；只声明窄接口检查，不宣称全 SDK 类型验证。

测试使用官方形状 API 替身及浏览器式 VM，覆盖权限/环境、身份、空目标、intent、并发、超时、回执拒绝覆盖与真实生成包的全局/文件列表。通过不等于已安装、已授权或真实 EDA 导入成功。A1、独立重开、pin-net/pin-pad、DRC 及来源修订仍未通过。
