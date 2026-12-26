# 在线原理图上下文探针

在无 profile PowerShell 中从仓库根加载 `scripts/project-env.ps1`，执行 `node adapters/jlceda/eext-online-probe/build.mjs`。产物固定为 `.runtime/eext-online-probe/eda-online-context-probe.eext`；ZIP 使用现有打包器，编译中间文件在结束后清除。

在[专业版在线编辑器](https://pro.lceda.cn/editor)按[官方扩展指南](https://prodocs.lceda.cn/cn/api/user-guide/using-extension.html)导入[候选包 0.3.0](../../../distributions/eda-online-context-probe.eext)，打开有权读取的测试工程原理图。在「AI 在线上下文」中按需选择命令。分发包 4109 字节，SHA-256 为 `14b3570e11852e64937bfa82369c8f6f7ea644521562fb8edc1226533b270b5a`。

1. 「核对当前工程与图页」只读取两组身份并分别报告读取工程、保存文件两个接口的可见性。兼容字段 project_export 仍表示两个接口同时可见。
2. 「读取工程摘要（仅内存）」调用一次 getProjectFile 请求 EPRO2，可能需要下载工程权限。仅对 1 字节至 16 MiB 的 Blob 计算 SHA-256。无需 saveFile，不下载、不转发工程、不修改设计。原理图、项目、标签或浏览器身份变化时丢弃结果。30 秒截止只限制等待，不能取消已发出的宿主请求。对话框中的 digest-candidate 仅表示返回字节的摘要，没有解析文件内容。

3. 「核对选中器件引脚（只读）」只读一个普通元件。5 秒内依次读取上下文、选择和引脚、上下文、选择和引脚、上下文。保持选中同一器件并等待对话框。切页、换选、属性变化、缺接口、图元 ID 重复或脚数不在 1 至 256 范围时丢弃候选。不会读工程文件、更新图元或改选择。成功状态为 `pins-candidate`。原脚号和脚名不做数值转换或修剪，字段最长 128 个 UTF-16 码元。相同编号按图元 ID 独立保留。空脚名可见，未报告的子部件和非连接标志记为 null。false 仅表示未标记，不能推断导通。

三个菜单共用并发保护。摘要模式缺 Blob 或 Web Crypto、权限拒绝、超时、空文件和超限均返回 incomplete。扩展只接受 isClient() 严格返回 false。请勿在公开反馈中粘贴私有工程标识或完整回执。

## 离线复核引脚

以下命令从仓库根运行，要求已按锁文件安装适配器依赖。仅在能够完整复制对话框 JSON 时，把原文保存到 D 盘私有位置。如需对照网表，另备原始 ENET v2 文本。示例路径需换为实际文件。使用 PowerShell 7 无 profile 会话。

```powershell
. .\scripts\project-env.ps1
node adapters/jlceda/node_modules/typescript/bin/tsc -p adapters/jlceda/tsconfig.json
if ($LASTEXITCODE) { throw '编译失败' }
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$receipt = Get-Content -Raw -Encoding utf8 -LiteralPath 'D:\private\pins.json'
$receipt | node adapters/jlceda/build/browser-pins-cli.js
if ($LASTEXITCODE) { throw '回执不完整或格式不符' }
$enet = Get-Content -Raw -Encoding utf8 -LiteralPath 'D:\private\source.enet'
'{"receipt":' + $receipt + ',"enet":' + (ConvertTo-Json -InputObject $enet -Compress) + '}' |
  node adapters/jlceda/build/browser-pins-cli.js --compare-enet
```

单回执输入上限 1 MiB。对照模式只收 receipt 对象与 enet 原文字符串两个字段，外层上限 10 MiB，ENET 文本上限 4 MiB。输入只走标准输入。失败退出码 1，不回显私有值。成功输出规范化回执摘要、图元数、不同编号数和三种标记计数。对照时要求 ENET 组件键、Unique ID 和位号与回执相符。按原脚号比较，匹配、异名和找不到对侧按引脚实例计数，ENET 单侧项按编号计数。marked_with_named_net 仅标出有非连接标记同时对侧有网名的实例。source_sha256 针对传入的 UTF-8 文本，文件读取时可能已移除 BOM。CLI 不保存原件，不认证签名、同工程或共同修订。回执被改为仍然合法的内容时，只有独立保存的摘要可供比对。

`context-candidate` 只代表两次 API 样本匹配。无法排除中途切回；不认证站点、云项目修订、持久化、扩展权限或新会话。当前只有实际包加浏览器式 VM 的测试；官方在线编辑器安装、运行、证据导出与 CLI 归档尚待核验。桌面 M4.1 退出条件仍见原阶段规划。

API：[环境](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_environment.isclient.html) · [工程](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_project.getcurrentprojectinfo.html) · [文档](https://prodocs.lceda.cn/cn/api/reference/pro-api.dmt_selectcontrol.getcurrentdocumentinfo.html) · [工程导出](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filemanager.getprojectfile.html) · [浏览器保存](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filesystem.savefile.html)

引脚接口见[单选读取](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_selectcontrol.getallselectedprimitives.html)、[实例引脚](https://prodocs.lceda.cn/cn/api/reference/pro-api.isch_primitivecomponent.getallpins.html)和[可变属性](https://prodocs.lceda.cn/cn/api/reference/pro-api.isch_primitivecomponentpin.html)。
