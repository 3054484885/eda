# 专业版社区工程公开读取 v1

EDA-R63，2026-12-09。这是社区经验输入的真实读取入口，尚非原生工程导出或模块提取器。消费者为后续取得完整工程前的项目身份、票据及访问状态检查。实现与跨模块类型权威为 `adapters/jlceda/src/community-read.ts`，CLI消费者为同目录`community-read-cli.ts`；输出`schema_version=1`，operation为`jlceda-public-project-read`。

## 输入与实际请求

输入只有精确小写32位十六进制`project_uuid`、`document_uuid`，拒绝多余字段、URL或命令文本。CLI另需一个不存在的D盘输出目录。加载项目环境后运行：

```powershell
. ./scripts/project-env.ps1
npm --prefix adapters/jlceda run build
node adapters/jlceda/build/community-read-cli.js --project-uuid 401aa32ddfe64a9080826e7a7fc48397 --document-uuid 17576c56b27e4a908e847562fb223fba --output-dir D:/eda-public-read-new
```

该真实开发案例当前预期`authentication-required`、进程退出1，而不是成功导出。示例目录必须不存在；失败也保留报告，不自动删除、重试或覆盖。报告包含原始第三方响应，请保留在私有D盘，勿自动公开发布。运行目录、TEMP/TMP、输出父目录解析后的实际路径都必须在D盘。

依次调用固定官方GET路由，域名为`https://pro.lceda.cn`，每次附带公开项目`path`请求头：

这些是R62从公开客户端管理扩展`4.1.85.b8b1afef`观察到并实测的服务路由，不是官方SDK稳定性承诺；服务结构漂移时按当前合同失败，不宣称跨版本兼容。项目响应中的历史editorVersion与网页/本机安装版本分别理解。

1. `/api/v4/projects/<project_uuid>`；核对`uuid/public=true/origin=pro/g_ticket/ticket`。
2. `/api/projects/<project_uuid>/ticket?g_ticket=-1`；核对`project_uuid`和两个票据版本一致；核对schematics、schs、pcbs、panels、symbols、footprints、devices、blobs全部显式存在。缺失不能作为空集合。
3. 目标必须恰好出现在schs/pcbs/panels的一类中，然后读取`/api/v2/documents/<document_uuid>`。成功结果仍须有匹配uuid，显式project_uuid若存在也须匹配。

HTTP成功与应用成功分别核对。先检查响应自身为完整独立JSON，防止尾部成员混入校验外层；再沿用现有`parseEnvelope`检查重复键、非有限/不安全整数。success必须为布尔值，成功还须code=0和对象result。不引入第二种宽松解析器。

默认网络传输只允许上述只读路由、GET、无凭据、禁止重定向；没有登录、令牌读取、另存、克隆、更新或下载其他来源。每个请求30秒预算覆盖响应头和流，响应上限4 MiB，没有网络自动重试。对超出预算/限制且未完整保留的响应，不伪造哈希或空响应。

## 输出状态

| state | 含义 | CLI退出码 |
| --- | --- | --- |
| authentication-required | HTTP401或应用success=false/code401 | 1 |
| access-denied | HTTP403或应用success=false/code403 | 1 |
| error | 网络、解析、身份、缺类别、版本漂移、未知/多重文档归属等 | 1 |
| document-response-candidate | 获得身份匹配的成功文档响应，尚未验证原生内容 | 0 |

`success=true/code401`属于矛盾响应，标error，不能当成功或正常登录要求。失败保留所有已完成观测，禁止下游请求。服务端原文仅作为数据保存在base64中，不执行、不当作工具指令。

每个观测有role、固定url、开始/结束时间、http_status、body_bytes、body_sha256、body_base64和error。未取得的状态/字节数/内容/哈希为null；完整取得的原字节才计算哈希。`manifest_counts`缺完整已验证清单时为null；`document_kind`没有唯一匹配时为null。业务规则拒绝原因在顶层error，传输/解析失败也记录于对应观测。

所有状态均保留`native_content_verified=false`、`complete_project_verified=false`、`host_verification=not-run`、`electrical_verification=not-run`。退出0仅表示候选响应，不代表已取得可编辑源码。不会把票据清单或BOM封装成EPRJ3。没有写入权威知识库，后续归档须复用既有不可变入口；本轮不改既有语料或索引。

## 验证与研究边界

失败测试覆盖HTTP200应用401停止、HTTP403、矛盾/错型/重复JSON、非法UTF8、非有限数、缺身份/类别、版本漂移、目标归属歧义、网络失败/响应超限、非官方或写路由拒绝，以及C盘输出/覆盖拒绝。实际官方服务CLI实验单独记录于R63反馈，模拟测试不替代真实访问观测。

DocEDA与Hardware Descriptions启发表达、来源和版本分离；本实现是平台接入工程，不是论文算法或模型准确率复现。下一步仍需正常登录的官方宿主或完整原生导出，随后核对全部依赖、网络、封装、实际层叠和保存重开。
