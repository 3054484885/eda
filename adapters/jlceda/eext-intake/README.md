# EDA 来源摄取扩展（候选）

这是自有 `.eext` 源码，仅执行一次来源 EPRO2 → 空隔离目录的官方离线 EPRJ3 导入。它不迁移模块、不执行输入代码、不启动 daemon、不修改宿主权限或 UUID、不连接现有私有桥接。未完成真实扩展安装/API 动作验证前不能称已接通。

## 请求和实际动作

菜单 `AI 来源摄取 → 选择请求并摄取` 对应无参数导出 `intakeSource()`。用户先在隔离客户端手动安装扩展，并按官方设置授权外部交互。菜单立即通过官方 `openReadFilePathDialog('.json',false)` 选择请求路径；仅接受规范词法 D 盘路径。请求必须是 `<run_root>\intake-request.json`，严格 UTF-8、无 BOM/重复成员，最多 8192 字节，只允许以下字段：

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
